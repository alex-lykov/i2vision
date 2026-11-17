---
id: T13
title: "Free-deepseek web_search returns fake success (no data) and loops"
type: bug
status: pending
priority: P1
progress: 45
docs:
  - README.md#tool-calling
  - web-search-card.md
  - architecture/tool-system.md#search-tools
  - changelog.md#unreleased
tags:
  - "@task:T13"
related:
  - T12
created: 2026-11-16
commits: []
---

## Goal

On the `free-deepseek` (proxy / web-chat) provider, asking "what is the
weather in Brussels?" never returns real data. The model calls the
`web_search` tool, the tool reports **SUCCESS**, the history receives a 63–79
char string like `Web search performed server-side for: weather in Brussels`,
and the model — correctly — concludes "the web search tool is returning no
actual data". It then writes a prose workaround, trips the DeepSeek misbehavior
detector, the proxy session is reset (`Rebuilt messages: 3 items`), and the
answer is lost.

This task is the **free-deepseek / proxy-sources defect** counterpart to the
umbrella design in `T12` (declarative backend descriptor, official DeepSeek
server tools). T12 assumes the proxy path emits `sources`; this evidence shows
it does not. Cross-reference T12 when implementing.

**Requirement (from product owner):** web search must work for **all**
providers. That means two shapes under one capability:
- `free-deepseek` (web-chat solution) → proxy performs search server-side and
  must surface `sources` to the client;
- `deepseek` (official API) → server tools `deepseek_web_search` /
  `deepseek_read_url` (design covered by T12 Phase 2–3).

## Observed symptom (from runtime log, 2026-11-16)

Two identical iterations, both reporting success with no data:

```
Executing tool: web_search
[TOOL_MONITOR] SUCCESS | web_search | 63B | Iteration 1
Tool result added to history: web_search → 63 chars

Executing tool: web_search
[TOOL_MONITOR] SUCCESS | web_search | 79B | Iteration 1
Tool result added to history: web_search → 79 chars
```

Every streamed frame carries an **empty** `sources` slot, so the synthetic
search-card path never fires either:

```
[STREAM-DIAG] chunk#1 keys=text,reasoning,done,toolCalls,sources,tokenUsage ... toolCalls=0
[STREAM-DIAG] chunk#2 keys=text,reasoning,done,toolCalls,sources,tokenUsage ... toolCalls=1
```

The request **is** remapped to the search-capable model, so the intent is
reached:

```
Calling free-deepseek at http://localhost:9655/v1/chat/completions with model deepseek-reasoner-search
```

Then the model's reasoning (`reasoning_content`) states the exact failure:

> "The web search tool is returning no actual data — just `Web search performed
> server-side.` ... search returned no usable data ... No more tools."

After which:

```
DeepSeek misbehavior detected (1/3): text response contains plan/tool-like patterns
Misbehavior detected — resetting proxy session and rebuilding clean context
Rebuilt messages: 3 items (system + original user task)
```

## PROBE EVIDENCE — root cause CONFIRMED (2026-11-16)

Two direct probes against `http://localhost:9655/v1/chat/completions` with
`model: deepseek-reasoner-search` + `search_enabled: true`:

**Non-streaming** (`stream: false`, HTTP 200, 5197 bytes):
```
HAS_sources: false
HAS_search_results: false
HAS_annotations: false
```
The response body contained **real search-derived data** ("cloudy and about
8.7°C, 80% humidity, west wind 4 m/s…") — so server-side search genuinely works.

**Streaming** (`stream: true`, the mode the extension always uses):
```
frames: 103
delta/root keys seen: content, reasoning_content
```
No `sources`, `search_results`, `annotations` or `citation` key appears in any
of the 103 frames. The only "source" matches were the literal word *sources*
inside the model's `reasoning_content` prose.

### Conclusion

The proxy **never returns structured citations** — not in streaming, not in
non-streaming. The data is baked into the answer text only. Therefore:

- Hypothesis **(b) is refuted**: the search *is* performed; `search_enabled`
  reaches the proxy (the answer proves it).
- Hypothesis **(c) is refuted** as a client bug: there is nothing to parse —
  the field does not exist on the wire. No `normalizeSearchSources()` change
  can conjure citations that the proxy never sends.
- Hypothesis **(a) is CONFIRMED and is the sole cause of the failure loop**:
  the no-op `web_search` stub is reachable, returns success-shaped text with no
  data, and the model then burns 2 iterations + trips the misbehavior reset.

### Consequence for the "search card with results" goal

A search card fed by proxy `sources` is **not achievable client-side** with the
current proxy build. Either the proxy must be changed to emit citations, or the
`proxy-sources` backend must not claim a citation card at all and instead render
the answer text. This decision is needed before Phase D of T13 can be closed.

## Root-cause hypotheses (original — see probe evidence above)

1. **Stub handler is reachable through the normal tool loop.**
   `src/agent/tools/builtin/WebSearchTool.ts` claims "Never runs via the tool
   loop", but the log proves it does. Its handler returns a success-shaped
   string with no data:
   ```ts
   handler: async (args) => ({
     result: `Web search performed server-side${args?.query ? ` for: ${args.query}` : ''}`,
   })
   ```
   A `SUCCESS` result with zero data is worse than a failure — the model treats
   it as authoritative and cannot recover.

2. **Proxy does not (or is not asked to) return `sources`.**
   Either `search_enabled: true` is not being injected into the outgoing body
   (no log line confirms it; only the model-name remap is logged), or the proxy
   at `http://localhost:9655` does not return references for
   `deepseek-reasoner-search`. Verify with a direct `curl` to the proxy and
   inspect the raw SSE stream for a `sources` / `search_results` array.

3. **Client drops `sources` from SSE.**
   `src/cliIntegration.ts` `normalizeSearchSources()` (~L944) and the SSE
   `sources` forwarding (~L707) may not parse the proxy's field name. Confirm
   the exact wire shape from the proxy, then map it in `normalizeSearchSources`.

4. **Misbehavior reset destroys legitimate progress.**
   A model that correctly reports "the tool returned no data" is being punished
   as "plan/tool-like patterns", causing an unnecessary session reset that
   discards the search context and the user's answer.

## Scope

- **In scope:** `free-deepseek` and `3dllm` (both `supportsSearch: true` /
  proxy-sources). Fix the stub, the request flag, the SSE `sources` parsing, and
  the misbehavior false-positive.
- **Out of scope:** the official `deepseek` server-tools integration — that is
  T12 Phase 2–3. Keep the two shapes behind the same capability seam (T12
  Phase 1/4).
- **Do not** remove the `web_search` tool from the registry — the capability
  model in T12 Phase 1 still needs a declared tool entry; just make it
  non-offered where search is server-side.

## Fix directions

- [x] A. **Never let the stub run as a real tool.** When the resolved backend is
      `proxy-sources` or `server-tools`, exclude `web_search` from the tool list
      passed to the LLM (extend `AgentBridge.isToolUsable()` / the tool filter
      that already gates on `searchEnabled && profile.supportsSearch`).
      Done for every backend: `isToolUsable()` hides `web_search` regardless of
      the toggle, because no supported backend searches client-side.
- [x] B. **If the stub must stay callable** (e.g. future client-side backend),
      change its return to an explicit marker, e.g.
      `{ result: 'NO_RESULTS: server-side search unavailable; do not present this as data' }`,
      so the model stops and does not fabricate an answer around it.
      Done in `WebSearchTool.ts`; the search card now renders that marker as an
      explicit "Web search is not available for this provider" state instead of
      "No sources returned" (`SearchCardResult.ts`, T12 item 5.5).
- [ ] C. **Confirm and fix the request flag.** Assert that the outgoing body to
      `free-deepseek` contains `search_enabled: true` (or the proxy's actual
      flag name) whenever the user enabled Search. Add a one-line debug log
      showing the flag so future runs are diagnosable.
- [ ] D. **Parse `sources` end-to-end.** Capture the raw proxy SSE in a fixture,
      map its reference field into `LLMSearchSource` in `normalizeSearchSources()`,
      and assert `done.sources` reaches the webview so the search card renders.
      Blocked on the proxy emitting `sources` at all (AC4). The consumer half is
      now covered: `done.sources` → card is pinned by
      `parseSearchCardResult` tests and the synthetic-chunk pin in
      `serverSideSearch.test.ts`.
- [ ] E. **Don't punish honest failure.** Narrow the misbehavior detector so a
      model response that merely explains "the tool returned no data" does not
      trigger a session reset. Only actual plan/tool-call text in a *text*
      channel (while tools were still offered) should count.
- [x] F. **Cross-link T12.** When implementing T12 Phase 1, the backend
      descriptor must include `{ backend: 'proxy-sources' }` for `free-deepseek`
      and `3dllm`, and the tool filter must honor it (A above).
      Done: `searchRequestComposition.test.ts` pins the backend per profile and
      the request composition.

## Acceptance criteria

- [ ] AC1 — `provider=free-deepseek`, Search **on**, "what is the weather in
      Brussels?" → the final answer contains an actual temperature / condition,
      sourced from a live search. Evidence: pasted assistant output with a real
      figure.
- [ ] AC2 — No `Executing tool: web_search` line appears for `proxy-sources`
      providers in the logs; the tool is not offered. Evidence: runtime log
      shows `Tool filter: read_only (N/N tools)` with `web_search` absent.
- [ ] AC3 — The outgoing request to the proxy carries the search flag
      (`search_enabled: true` or the confirmed equivalent). Evidence: log line
      from direction C.
- [ ] AC4 — A live SSE capture from the proxy contains a non-empty `sources`
      array, and after `normalizeSearchSources()` it produces ≥1
      `LLMSearchSource` on the `done` chunk. Evidence: unit test on a fixture +
      runtime search card with ≥1 source.
- [ ] AC5 — A model turn that says "the tool returned no data" does **not**
      trigger `Misbehavior detected`. Evidence: unit test for the misbehavior
      detector + runtime log shows no reset on that turn.
- [ ] AC6 — `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      exits 0; `npm run sync:check` exits 0. Evidence: pasted output in `## Log`.
- [ ] AC7 — `README.md` tool-calling section and `web-search-card.md` describe
      the two backends (`proxy-sources`, `server-tools`); `changelog.md`
      `## [Unreleased]` has a bullet under `### Fixed`.

## Log

### [2026-11-16] — Started
- created task file (T13)
- evidence captured from runtime log (free-deepseek, search on, weather query)
- related: T12 (umbrella capability model)
- probes executed (non-streaming + streaming) — see **PROBE EVIDENCE** above.
- RESULT: proxy returns real search data in answer text but **zero** structured
  citations in either mode. `proxy-sources` has nothing to surface.
- hypothesis (a) confirmed as the failure cause; (b) and (c) refuted.
- blocked on product decision: (i) fix the proxy to emit `sources`, or
  (ii) drop the citation-card requirement for `proxy-sources` and render the
  answer text only. Official `deepseek` server tools (T12) are unaffected and
  remain the path that can produce real citations.
- temp probe files `vscode-app/tmp-search-probe*.mjs` to be deleted.

### [2026-11-16] — Implemented (partial): honest handler
- `WebSearchTool.ts` handler no longer returns the success-shaped
  `Web search performed server-side for: …` string. It now returns
  `NO_RESULTS: …answer from the conversation; do not call web_search again`,
  and the tool description tells the model not to call it.
- Rationale: this is the minimum change that stops the loop + misbehavior reset
  and lets the model answer from the proxy's search-backed text (the proxy does
  search; it just never returns citations).
- Removed `isError` from the return object — `ToolResult` has no such field
  (`result`, `error?`, `durationMs?`, `requiresConfirmation?`,
  `confirmationMessage?`), so excess-property checking failed the build.
- Build: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` → green.
- changelog.md: added a T13 bullet under `## [Unreleased]` → `### Fixed`.

### [2026-11-16] — Implemented directions A, B, E

- **A (tool not offered).** `AgentBridge.isToolUsable()` now returns `false` for
  `web_search` unconditionally. The registry entry stays (`registerAll` at
  `AgentBridge.ts:450`) because T12's capability model needs a declared tool,
  but `getTools()` filters it out (`AgentBridge.ts:756`) for every backend,
  because no supported backend performs search client-side. The earlier claim
  that `isToolUsable()` "was never wired" was wrong — it is called from
  `getTools()`; what was wrong was its condition, which still offered the tool
  when `searchEnabled && backend === 'proxy-sources'`.
- **B (honest handler).** The handler returns
  `NO_RESULTS: …answer from the conversation; do not call web_search again`,
  and the description/detector no longer read as a success.
- **E (no punishment for honest failure).** `detectProxyMisbehavior()`
  (`AgentBridge.LLMAdapter.ts`) now fires only on real serialized call syntax
  (JSON carrying both `name` and `arguments`, DSML / `<invoke name=…>`,
  `Calling: name({…})`), and `AgentBridge` exempts a substantive answer
  (≥150 chars after at least one successful tool call). The reset rebuild keeps
  user task messages, a `FILES CHANGED THIS SESSION` list and the last 12
  tool-result summaries instead of `system + last input`.
- Temp probe files (`vscode-app/tmp-search-probe*.mjs`) deleted.
- Checks: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` → exit 0
  (no output); `serverSideSearch`, `FreeDeepSeekProvider`, `ProviderFactory`
  suites → 3 passed / 33 tests passed.

### [2026-11-16] — Aligned with the generic capability (T12)

- Requirement from the product owner: `free-deepseek` (proxy) and `deepseek`
  (official) must both handle web search; the generic solution and the
  per-provider capabilities must be aligned. This pass wires that seam.
- `CLI.callLLM` now composes the request from the profile once:
  `search: true` for any search turn, plus the profile's `serverTools` for
  `server-tools`; a `none` backend gets `search_enabled: false` and a log line.
  `DeepSeekProvider` turns the marker into server-tool declarations (the
  profile's `serverTools` previously had no consumer, so the official-API search
  path could never run).
- `AgentBridge.isToolUsable()` returns `false` for `web_search` for every
  backend — the tool was previously offered to `proxy-sources` with search on.
  Combined with the honest `NO_RESULTS:` handler, the model can no longer call
  a dead-end search and loop.
- A `server-tools` turn with zero citations renders **no** search card (the
  search is API-decided); `proxy-sources` keeps the truthful fallback card.
- Agent-tab Search toggle is enabled for both backends; the disabled tooltip no
  longer says the provider has no server-side search (it now says there is no
  search backend at all).
- Tests: `searchRequestComposition.test.ts` (new), the toggle-flag test in
  `providerList.test.ts`, three server-tools cases in
  `DeepSeekProvider.test.ts` replacing the unfailable `supportsSearch` mirror
  removed from `serverSideSearch.test.ts`.
- Checks: `tsc --noEmit -p ./` exit 0; 6 affected suites 62/62; `sync-check.js`
  ok; `npm run compile` exit 0.
- Still open: AC1/AC3/AC5 runtime evidence needs a re-authenticated proxy and a
  recompiled extension host; AC4 stays blocked on the proxy emitting `sources`.

### [2026-11-16] — Live run of the aligned capability (deepseek official)

Not a proxy run, but it exercises the other side of the same seam and exposes a
capability-level problem that affects this task's `proxy-sources` path too:

- The server-tool request shape was wrong (`{"type":"server_tool"}` → HTTP 422
  `unknown variant`); the documented shape is `{"type":"deepseek_web_search"}`.
  Fixed in `DeepSeekProvider`, tests corrected. Details in
  `T12-generic-web-search-capability-with-provider-server-tools.md`
  → *Live run 1*.
- After the fix the request is accepted, but on "what is the weather in
  Brussels?" the model **never searches** and answers "none of the tools
  available to me can fetch it (they're limited to file, git, terminal, and
  build operations)". It reasons from the workspace tool catalog, which does not
  mention web access at all, and the `deepseek` profile ships no `toolRules`.
- Relevance here: the same silence applies to `proxy-sources`. With
  `web_search` no longer offered (direction A) and no prompt statement that the
  provider performs the search when Search is enabled, the model has no reason
  to prefer the provider's search over "I cannot know this". AC1 of this task
  ("the final answer contains an actual temperature") therefore depends on a
  prompt-side fix, not only on the tool gate.
- Open decision (tracked in T12): add a profile-level search rule injected on
  search turns, and stop presenting the function-tool catalog as the complete
  tool set on such turns.
- **D (parse `sources`) / AC4 remain blocked**: a citation card for
  `proxy-sources` is impossible until the proxy emits `sources`. Options:
  (i) proxy change, (ii) accept text-only answers for `proxy-sources`.
- **AC1/AC2/AC3/AC5 runtime evidence** requires a live re-run against the
  proxy. The last live run used the pre-fix build and ended with an independent
  proxy failure (`HTTP 500 … no data.biz_data.challenge … Run npm run doctor,
  then npm run auth`), so the proxy must be re-authenticated and the extension
  recompiled (`npm run compile`) before the acceptance log can be captured.
- **AC6 `npm run sync:check`** and **AC7 doc updates** are not yet verified in
  this pass.
