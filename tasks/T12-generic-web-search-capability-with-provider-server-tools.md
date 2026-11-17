---
id: T12
title: "Generic web-search capability with provider server tools"
type: feat
status: pending
priority: P1
progress: 90
docs:
  - README.md#configuration
  - architecture/tool-system.md#search-tools
  - web-search-card.md
  - changelog.md#unreleased
tags:
  - "@task:T12"
created: 2026-11-16
commits: []
---

## Goal

Web search must become one capability with several interchangeable backends,
instead of the single proxy-only path that exists today. After T11's commit,
enabling Search on the official DeepSeek provider silently removed `web_search`
from the tool list (`Tool registry returned 21 tools`) because
`supportsSearch: false` — the user asked for weather and got "I have no weather
tools". The reason is that we modelled search as *"the proxy emits `sources`"*
and nothing else.

DeepSeek's official API does provide web search, but as a **server tool**
(`deepseek_web_search`), with a fundamentally different shape from a client
tool: it is declared in `tools`, the *model* decides when to run it, the service
executes it, and the client only renders the returned blocks and passes them
back unchanged on the next round. The same request cannot carry
`deepseek_web_search` together with ordinary function tools — the API answers
`400 tools: other tools cannot be used together with 'deepseek_web_search'...`.
So the integration is not "add one more tool"; the agent loop has to run search
rounds separately from tool rounds.

Outcome: `web_search` is a generic capability resolved through a backend
registry, every backend is described by provider profile data (not by provider
name), and the agent can search on both the proxy (server-side `sources`) and
the official DeepSeek API (server tools), with the citations rendered in the
existing search card.

## Facts verified before planning (do not re-derive)

- Official contract: <https://api-docs.deepseek.com/guides/web_tools> and
  <https://api-docs.deepseek.com/guides/build_a_chatbot>. Chat Completions
  variant used by this repo.
- Declaration: `"tools": [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]`.
  Also available: `safety_check`, `title`, `latest_reminder`.
- Hard constraint: server tools cannot be combined with other tools
  (`400 tools: other tools cannot be used together with ...`), cannot be named
  by `tool_choice` (`400 tool_choice: 'deepseek_web_search' cannot be forced`),
  and cannot be declared twice.
- Ignored when declared: `temperature`, `top_p`, `frequency_penalty`,
  `presence_penalty`, `stop`, `seed`, `n`, `preserve_thinking`,
  `parallel_tool_calls`. `max_tokens` still applies per inference step.
- `web_search_options` returns `400` when the server tools are declared.
- Search mode is chosen by thinking: thinking **disabled** = classic web search;
  thinking **enabled** = deep thinking search (search → open_page →
  find_in_page, up to ~20 calls).
- Non-streaming output: `message.server_tool_calls[]` — per step
  `{index, reasoning_content, calls[]}`; each call
  `{index, id, type, kind, action, status, sources?|page?, signature?, error?}`.
  `kind` ∈ `search`, `deep_search`, `read_link`, `image_search`,
  `deep_image_search`. Each result is a search result block; the answer cites
  sources in `message.annotations[]` as
  `{type: "url_citation", url_citation: {url, title, start_index, end_index}}`.
- Streaming output: progress arrives in `choices[0].server_tool_event`
  (`step_reasoning_done`, `call_started`, `call_completed`); the complete
  `server_tool_calls` and `annotations` arrive once in the `delta` of the final
  chunk that carries `finish_reason`.
- Multi-turn: pass the assistant message back with `server_tool_calls`
  unchanged, including `kind` and `signature`. Dropping it still succeeds, but
  previously read pages leave the context.
- A reply that used a server tool cannot be continued (`prefix: true`).
- Billing: `usage.server_tool_use.tool_search` / `tool_fetch` /
  `tool_image_search`.
- Existing code anchors:
  - `src/providers/deepseek/DeepSeekProvider.ts` — `callAPI` builds documented
    request fields at ~L194–230 (`model`, `messages`, `stream`, `max_tokens`,
    `thinking`, `reasoning_effort`, sampling, `tools`, `tool_choice`);
    `streamResponse` (~L307) parses `delta.tool_calls`/`content`/
    `reasoning_content` and yields the terminal `toResponse(...)`; `toResponse`
    (~L431) builds `tool_calls` from native calls only.
  - `src/providers/ProviderProfile.ts` — `supportsSearch?: boolean`
    (mistral `false`, deepseek `false`, free-deepseek / 3dllm `true`);
    `transport` block feeds `getProviderCapabilities()`.
  - `src/agent/AgentBridge.ts` — `isToolUsable()` (~L748) hides `web_search`
    unless `searchEnabled && profile.supportsSearch`; synthetic search card on
    `chunk.done` (~L1697, itself gated on `supportsSearch`); `searchSources`
    per turn (~L1113) attached to success `done` chunks.
  - `src/cliIntegration.ts` — `normalizeSearchSources()` (~L944),
    SSE `sources` forwarding (~L707), `LLMSearchSource` on `LLMChunk` /
    `LLMResponse`.
  - `src/agent/tools/builtin/WebSearchTool.ts` — no-op handler stub.
  - `resources/agent-tab.html` — `.search-card` renderer
    (`appendToolCard` ~L1391, `updateToolCard` ~L1426) consuming
    `tool_start` / `tool_complete` webview messages.

## Plan

### Phase 1 — capability model (no behaviour change)

- [x] 1.1 Replace the `supportsSearch?: boolean` flag on `ProviderProfile` with a
      declarative backend descriptor, e.g.
      `search?: { backend: 'proxy-sources' | 'server-tools' | 'none'; serverTools?: Array<'deepseek_web_search' | 'deepseek_read_url'> }`.
      Keep it data on the profile; no provider-name branch anywhere downstream.
      (`supportsSearch` is kept only as a deprecated fallback for old configs.)
- [ ] 1.2 Expose the descriptor through `getProviderCapabilities()` so
      `AgentBridge`/`AgentTabManager` read one source of truth.
      Done differently: readers call `getSearchBackend(profile)` directly
      (`AgentBridge`, `AgentTabManager.buildToggleSupport`, `CLI.callLLM`); the
      descriptor is not copied into the transport capabilities object.
- [x] 1.3 `deepseek` profile → `{ backend: 'server-tools', serverTools: ['deepseek_web_search', 'deepseek_read_url'] }`;
      `free-deepseek` / `3dllm` → `{ backend: 'proxy-sources' }`; others → none.
- [x] 1.4 Update `AgentBridge.isToolUsable()` and the synthetic-card gate to
      switch on `backend` (`'none'` hides the tool, as today).
      Amended by T13: the client `web_search` tool is hidden for **every**
      backend (no client-side backend exists), and a `server-tools` provider
      with zero citations renders no card.
- [x] 1.5 Tests: profile-derived capability matrix, and that `web_search` is
      offered for `deepseek` + `free-deepseek` when enabled and hidden when not.
      Replaced by `src/agent/__tests__/searchRequestComposition.test.ts`
      (backend matrix + composed request per backend) and the toggle-flag test in
      `src/agent/settings/__tests__/providerList.test.ts`; `web_search` is never
      offered (T13), so there is no "offered" case to pin.

### Phase 2 — official DeepSeek server tools (request + response)

- [x] 2.1 `DeepSeekProvider.callAPI`: when the request carries the server-tool
      descriptor, declare the server tools in `body.tools`, **drop all function
      tools** for that request, never set `tool_choice`, and log which mode was
      chosen (search vs deep-thinking-search from `thinking`).
      Input is now composed by `CLI.callLLM` from the profile
      (`search: true` + `serverTools`), not by the provider guessing.
- [x] 2.2 Parse the non-streaming response: read `message.server_tool_calls`
      and flatten every call's `sources[]` into `{title, url, snippet}` plus a
      plain-text `result` summary; expose the raw blocks for round-tripping.
      Done in `DeepSeekProvider.toResponse` + `flattenSources`: one record per
      step (`{index, reasoning_content, calls[]}`) kept verbatim, each call
      normalized (`name`/`kind`/`action`/`page`/`signature`), citations folded
      into `response.sources` (de-duplicated by URL, annotations included).
- [x] 2.3 Parse the streaming response: consume `choices[0].server_tool_event`
      for progress (optional card updates) and read the final `delta.server_tool_calls`
      / `delta.annotations` when `finish_reason` arrives.
      Done via `consumeServerToolEvent` (progress text from `call_completed`
      sources, e.g. `Searched: title1 · title2`) plus the final-chunk
      `delta.server_tool_calls`/`annotations` collection; the flush path
      handles a terminal line without a trailing newline.
- [x] 2.4 Return the citations in the provider's existing `sources` channel so
      no downstream code needs a new concept; keep the raw
      `message.server_tool_calls` on the response for 2.5.
      Done in `toResponse`, so the non-stream and terminal-stream responses
      both carry `sources`; the stream path no longer derives them separately.
- [x] 2.5 History round-trip: store the assistant turn's `server_tool_calls`
      (unchanged, incl. `kind` / `signature`) and send it back on the next
      request. Must survive `AgentBridge.LLMAdapter.prepareMessages()` and
      `repairToolMessageOrder()` untouched — server-tool blocks are NOT
      `tool_calls` and must not be treated as such.
      Done: `AgentBridge` records the per-iteration blocks from both the plain
      and streamed responses and attaches them to the assistant history message
      (tool-call and text-only branches); `DeepSeekProvider` echoes them at
      `@anchor:reasoning-round-trip`; `repairToolMessageOrder` treats them as
      opaque.
- [x] 2.6 Guard: `repairToolMessageOrder()` must leave assistant messages that
      carry `server_tool_calls` alone (add a regression test).
      Three cases added to `toolMessageOrder.test.ts`: untouched turn,
      no grafting of an orphaned `tool` result onto a search turn, blocks
      preserved byte-for-byte when a note lands.
- [x] 2.7 **Stream terminal contract (Live run 3).** A reasoning-only search
      turn yields no answer text and no terminal signal: the final
      `toResponse(...)` has `text=''`, no `reasoning`, and no `done` flag, so
      `AgentBridge` never sees text for that turn and never enters its
      search-card/`done` branch. Decide the shape (text from `content` only;
      reasoning stays on the reasoning channel; terminal chunk must be
      distinguishable as terminal) and add a regression test on the
      reasoning-only fixture.
      Done: the terminal chunk is marked `done = true`, keeps reasoning on the
      reasoning channel only (repeating it doubled the trace for callers that
      concatenate), and falls back to the reasoning text as the answer when
      `content` is empty. Covered by two new cases in `DeepSeekProvider.test.ts`.
- [ ] 2.8 Verify the documented `thinking` request field. We send
      `thinking: { type: 'enabled' | 'disabled' }` unconditionally
      (`@anchor:thinking-flag`); the contract recorded here is a marker plus
      `reasoning_effort`. Capture one outgoing body or re-read the docs before
      changing anything — AC4 depends on it.

### Phase 3 — agent loop routing

- [x] 3.1 When the capability is `server-tools`, do not offer `web_search` as a
      model-selectable tool at all: search is decided by the API. Keep the
      synthetic `web_search` card driven by the returned citations.
      Stronger than planned: the tool is hidden for every backend (T13), so
      nobody is offered a tool with no client backend.
- [x] 3.2 Ensure the turn that declares server tools sends **no** function
      tools, and that a following tool turn (if the model still asks for one)
      does not carry server tools. Decide and document where the switch happens
      (per-request, driven by `config.model.searchEnabled` and the profile).
      Switch lives in `CLI.callLLM`: profile backend → `search: true` +
      `serverTools`; `DeepSeekProvider` then declares only server tools and drops
      `tool_choice`. Any non-search turn carries function tools and no search
      marker.
- [x] 3.3 Citations from server tools feed the same `searchSources` →
      `done.sources` → search-card path; one card per turn, no duplicates.
- [ ] 3.4 Confirm `thinking` on/off maps to deep-thinking-search / web-search
      and that the UI toggle text reflects it.
      The search-turn rule now states both modes to the model (thinking on =
      deep thinking search, thinking off = plain web search); the runtime half
      is still open.
      Live run 3: thinking on and off behaved identically (no search either
      way) and the toggle did reproject on the wire
      (`callAPI START thinking=false` after `change_thinking`). Suspect the
      `thinking: {type}` object we send; not proven yet.
- [ ] 3.5 The model must be told the capability exists before it will use it:
      capability block injected on every search turn and stripped on Search-off
      turns (see Log 2026-11-16 "Live run 2"). Runtime confirmation still open.
      Live run 3: injection confirmed in the request on every call and the
      model now repeats the rule back — but still emits `server_tool_calls=0`.

### Phase 4 — generic backend registry

- [ ] 4.1 Introduce a small `SearchBackend` abstraction
      (`resolve(query)` → `{sources, resultText, raw?}`) with two
      implementations: `proxy-sources` (already server-side; no client work) and
      `server-tools` (delegates to the provider). Keep it a thin seam — no
      speculative third backend.
- [x] 4.2 Make `web_search`'s handler meaningful only where a client-side
      backend exists; otherwise keep it a declared-but-not-offered tool.
      It is declared (registry) and never offered; the handler returns an
      explicit `NO_RESULTS:` marker rather than a fake success (T13).
- [ ] 4.3 Document that a future client-side backend (Tavily/DDG/etc.) plugs in
      as one more `SearchBackend` plus profile data — no changes in the agent
      loop.
      Partially done: `docs/web-search-card.md` §9 and the README describe the
      backend table and the single composition point; a concrete
      `SearchBackend` interface has not been introduced (no second client-side
      backend exists yet, so it would be speculative).

### Phase 5 — docs and verification

- [x] 5.1 Rewrite `vscode-app/docs/web-search-card.md` §9 into the final model:
      capability → backend → card, with the two provider shapes side by side.
- [x] 5.2 Update `docs/architecture/tool-system.md#search-tools` and
      `docs/architecture/free-deepseek-contract-progress.md` (P2 still external
      for the proxy; official API is now covered client-side).
      `tool-system.md#search-tools` rewritten; the free-deepseek contract-progress
      doc is unchanged this pass.
- [x] 5.3 Changelog under `## [Unreleased]`.
- [x] 5.5 Card renderer + emission tests (see Log "Search-card lifecycle
      audit"): server-tools with sources → exactly one synthetic pair;
      server-tools without → none; proxy → fallback text; a real `web_search`
      result (`NO_RESULTS: …`) must render an explicit "search unavailable"
      state instead of "No sources returned".
      Done: the parse rules moved to `src/agent/SearchCardResult.ts`
      (`sources` / `empty` / `unavailable`) with 5 cases in
      `serverSideSearch.test.ts`; `agent-tab.html` mirrors them inline and
      shows "Web search is not available for this provider" with a dash
      instead of a tick. The synthetic chunks are pinned as JSON-safe in the
      same suite. "Server-tools without sources → none" is enforced by the
      bridge branch (`backend === 'server-tools' && sources.length === 0`
      renders nothing) and is asserted at the shape level, not end-to-end.
- [ ] 5.4 Runtime smoke: `provider=deepseek`, Search on, "what is the weather in
      Brussels?" → one search card with real citations; Search off → no card and
      no `deepseek_web_search` in the request.

## Acceptance criteria

- [x] AC1 — `ProviderProfile` carries a declarative search backend and
      `getProviderCapabilities()` exposes it; no provider-name branch decides
      search behaviour (evidence: unit test over all profiles + `search_files`
      shows no `provider ===` in the search path).
      Done with one deviation: the descriptor is read via `getSearchBackend()`
      instead of being copied into `getProviderCapabilities()`. Evidence:
      `searchRequestComposition.test.ts` ("declares a backend for every
      search-capable provider").
- [ ] AC2 — ~~`web_search` is offered for `deepseek` and for `free-deepseek` when
      Search is on, and hidden for both when Search is off~~ **superseded by T13
      AC2**: the client tool is declared but never offered for any backend, so
      the Search switch and the request shape carry the capability instead
      (evidence: `providerList.test.ts` toggle-flag test; request composition
      test). Runtime evidence still pending.
- [ ] AC3 — With `provider=deepseek` and Search on, a request declares
      `deepseek_web_search` and contains **no** function tools, and returns
      citations (evidence: request log + search card with ≥1 source).
      Request half pinned by `DeepSeekProvider.test.ts` ("declares only the
      server tools and drops function tools + tool_choice") and
      `searchRequestComposition.test.ts`; **now also live** (Live run 3:
      `[LLM SUCCESS] Streaming generator received in 452ms`, no 422).
      Citation half still pending: the API executed no search
      (`server_tool_calls=0`) and the DeepSeek stream never reaches a `done`
      chunk, so a card cannot render yet.
- [ ] AC4 — Search on `provider=deepseek` with thinking on/off selects
      deep-thinking-search / web-search respectively (evidence: unit test on the
      request builder + runtime log line).
      Live run 3: both modes produced an identical no-search turn; the builder
      log line (`callAPI START … thinking=`) exists but the API effect is
      unproven — suspect the `thinking: {type}` request shape.
- [x] AC5 — Citations reach the tab through the single `searchSources` →
      `done.sources` path and render exactly one card per turn (evidence:
      `serverSideSearch.test.ts` extended; runtime screenshot/log).
      Code half closed: the DeepSeek terminal chunk now carries `done: true`
      and `sources`, so the card path is reachable on the official provider
      (item 2.7); the in-loop `searchCardsEmitted` flag and the per-iteration
      reset make the synthetic pair at most one per turn; `parseSearchCardResult`
      renders `sources` / `empty` / `unavailable` distinctly. Runtime
      screenshot with real citations still pending.
- [x] AC6 — A follow-up turn passes `server_tool_calls` back unchanged and
      `repairToolMessageOrder()` does not rewrite such messages (evidence:
      `toolMessageOrder.test.ts` new case).
      Done: three regression cases; the assistant history write-back keeps the
      blocks and `DeepSeekProvider` echoes them on the next request.
- [ ] AC7 — `tsc --noEmit` exit 0, full jest green, `npm run sync:check` exit 0,
      `npm run compile` succeeds (evidence: pasted output in `## Log`).

## Log

### [2026-11-16] — Started
- created task file (T12)
- planned: capability descriptor → DeepSeek server tools → agent-loop routing →
  backend registry → docs
- context: T11's capability gate hid `web_search` for `provider=deepseek`
  because the profile said `supportsSearch: false`; the official API does
  support search, as a server tool with a different contract
- verified the official contract (tools, 400 constraints, response shapes,
  streaming events, multi-turn rules) before writing the plan

### [2026-11-16] — Cross-reference: free-deepseek defect found (T13)
- runtime log with `provider=free-deepseek`, Search on, "weather in Brussels?"
  shows the proxy path does **not** emit `sources`; the `web_search` stub is
  reachable through the normal tool loop and returns a success-shaped string
  with no data, then the misbehavior detector resets the proxy session.
- filed as `T13-free-deepseek-web-search-returns-fake-success.md` (P1 bug).
  T13 owns the `proxy-sources` fix (stub non-offered, `search_enabled` flag,
  SSE `sources` parsing, misbehavior false-positive); T12 Phase 1/4 must
  honour `{ backend: 'proxy-sources' }` for `free-deepseek` / `3dllm`, and
  Phase 2–3 owns the official `deepseek` server-tools path.
- AC2 of T12 ("`web_search` is offered for `deepseek` and for `free-deepseek`")
  is refined by T13 AC2: the tool must be **declared** but **not offered** to
  the model where search runs server-side.

### [2026-11-16] — Aligned both providers on one composed capability
- Requirement from the product owner: free-deepseek (proxy) and deepseek
  (official) must both handle web search through one generic capability with
  per-provider capabilities aligned behind it.
- Found: the profile descriptor existed and `DeepSeekProvider` already knew how
  to declare server tools, but **nobody composed the request for it** — the
  profile's `serverTools` list had zero consumers and the `search: true` marker
  was never sent by the host, because `AgentBridge.LLMAdapter` only forwarded the
  boolean `search_enabled`. So the official-API search path was dead in
  production even though the provider supported it.
- Fix: `CLI.callLLM` now resolves `getSearchBackend(profile)` once and attaches
  `search: true` for any search turn, plus `search.serverTools` for
  `server-tools` only; a `none` backend gets `search_enabled: false` and a log
  line instead of a flag the API does not document.
- `AgentBridge` synthetic card: for `server-tools` with no citations, no card is
  rendered (the search is API-decided; an empty card claimed a search that never
  happened). `proxy-sources` keeps the truthful "no structured citations" card.
- `web_search` is hidden for every backend (`isToolUsable` → `false`), matching
  T13; the registry entry stays for the capability model and card metadata.
- Agent-tab Search toggle: enabled for both backends via
  `buildToggleSupport()`; the disabled tooltip now says "no web search backend"
  instead of claiming there is no server-side search (which read as if the
  official API lost the feature).
- Tests added: `src/agent/__tests__/searchRequestComposition.test.ts`
  (backend matrix + composed request per backend), three server-tools request
  cases in `DeepSeekProvider.test.ts`, and a toggle-flag test in
  `providerList.test.ts` (replacing the unfailable `supportsSearch` mirror that
  was removed from `serverSideSearch.test.ts`).
- Docs: `docs/web-search-card.md` §9.2, `docs/architecture/tool-system.md`
  `#search-tools`, README search paragraph, CHANGELOG `(T12/T13)` bullet.
- Checks this pass: `tsc --noEmit -p ./` exit 0; 6 affected suites → 62/62
  tests passed; `sync-check.js` → ok (12 tasks); `npm run compile` → exit 0.
- Still open: live runtime smoke (5.4, AC3 citations half, AC4) needs a
  reachable proxy / API key; AC4 relies on provider-side thinking mapping.

### [2026-11-16] — Live run 1: 422 `server_tool`, then a search that never happens

Two defects, both from real runs against `api.deepseek.com`
(`provider=deepseek`, `model=deepseek-flash`, thinking on, Search on).

1. **FIXED — the server-tool wire shape was invented, not documented.**
   The provider declared `tools: [{"type":"server_tool","name":"deepseek_web_search"}]`
   and the API answered, on every retry:
   ```
   422 Unprocessable Entity — Failed to deserialize the JSON body into the target type:
   tools[0].type: unknown variant `server_tool`, expected `function`
   ```
   The documented shape (api-docs/guides/web_tools → *Chat Completions API*) is
   that **the tool name is the type**: `{"type":"deepseek_web_search"}` and
   `{"type":"deepseek_read_url"}`, with no `name` field and no wrapper type.
   Fixed in `DeepSeekProvider.callAPI`; the two unit tests that pinned the
   invented shape were corrected to the real one. The same page also documents
   that a mixed request (server tools + function tools) is rejected
   (`other tools cannot be used together with deepseek_web_search…`) and that
   `tool_choice` cannot force a web tool — both behaviours we already had.
   The reply's `server_tool_calls` / `annotations` must be passed back
   **unchanged** on the next turn (the `signature` of a read page restores the
   page into context); the provider's message mapping dropped them and now
   echoes them.

2. **OPEN — the model refuses to use the capability it was given.**
   With the request accepted, the same question ("what is the weather in
   Brussels?") produced a text-only answer and **zero** `server_tool_calls`:
   ```
   [DeepSeek] search turn: declaring server tools [deepseek_web_search,deepseek_read_url] (function tools dropped)
   ...
   reasoning: "…no weather tool available… I should not fabricate tool calls"
   text: "I don't have access to real-time weather data, and none of the tools available to me
          in this VSLCF workspace can fetch it (they're limited to file, git, terminal, and build
          operations for the `vscode-app/` extension project)."
   Turn ended: awaiting user input (question detected) (0 explorations, 0 actions)
   ```
   Root cause candidates (all inside the prompt side, not the provider side):
   - **a. No tool rules for this profile.** `deepseek` has `prompt: {}` → no
     `toolRules`, while `core-rules` / the tool catalog enumerate only
     file / git / terminal / build tools and never mention that a web-search
     turn carries provider-side tools the model does not "see" as functions.
     The model reasons exactly from that catalog. (`ProviderProfile:214`)
   - **b. Thinking + search prompt conflict.** The docs state that with
     thinking **enabled** `deepseek_web_search` becomes *deep thinking search*
     (many steps, page opens). The state-machine guidance says "answer
     directly", "don't loop", and the strong "use tools" nudge is aimed at
     file tools. The model chose the cheapest consistent story: "no tool".
   - **c. The capability is invisible to the model.** A declared `server_tool`
     is not in the function list, so nothing in the request tells the model
     "you can search the web"; only the API's own decision to search would,
     and that decision needs the model to *want* to search. Contrast:
     `proxy-sources` shows a search card because the proxy decides on its own.
   - **d. Intent classification.** The turn was classified `explore` and the
     tool list was the codebase tools (21). Nothing routes a
     weather/search question away from the "code assistant" framing.

   Suggested fix (needs a decision before implementing):
   - add a `search.systemRule` to the provider profile (e.g. "When Search is
     enabled, the API exposes `deepseek_web_search`; for anything that needs
     current facts from the web, search first and cite what you found") and
     include it in `toolRules`/core rules **only on search turns**;
   - on a search turn, stop presenting the function-tool catalog as the
     complete list ("these are the workspace tools; web access is provided by
     the model's own search tool");
   - verify with thinking **off** first (documented plain web search) and then
     with thinking **on** (deep thinking search), and record both in the log.

   Not done in this pass because it changes prompt behaviour for every
   provider, not just `deepseek`.

### [2026-11-16] — Live run 2: capability block injected, model still declines

- Live log (`provider=deepseek`, `model=deepseek-flash`, thinking **off**,
  Search **on**): the request was accepted and declared only the server tools
  (`search turn: declaring server tools … (function tools dropped)`), but the
  reply was text-only, 0 tool calls, and literally said *"I don't have a
  weather-specific tool, but web search is available on this turn … I can't
  reliably state live numbers without seeing the search result come back"*,
  ending in `Turn ended: awaiting user input (question detected)`.
- So the prompt side of the diagnosis is confirmed: the model now **knows** the
  capability exists (it repeats the wording back), but it treats it as
  something that would happen *to* the conversation rather than something it
  can trigger. `server_tool_calls=0` means the API decided not to take the
  search branch, i.e. the model chose not to search.
- Also found: the rule was merged into the one-shot `tool-rules` part, so it
  lived only in a cached system message — turning Search on mid-session (the
  exact flow above) could never add it, and turning it off never removed it.
- Fix this pass:
  - rule reworded as an imperative capability ("WEB ACCESS IS ON for this
    turn … DO NOT answer that you have no web access and DO NOT ask the user to
    look it up … thinking on = deep thinking search, thinking off = plain web
    search — both are available, so just try") for both backends;
  - injected as a delimited dynamic block on **every** call
    (`wrapSearchTurnRule` / `stripSearchTurnRule`, markers
    `<!-- i2vision:search-turn:begin/end -->`), strip-then-add so it never
    duplicates and disappears on a Search-off turn;
  - tests: `searchRequestComposition.test.ts` +5 (presence per backend, absent
    for `none`, one copy per call, stripped after Search off, idempotent strip).
- Still open (runtime only): whether the model now actually emits
  `server_tool_calls` — needs a live run; AC4's runtime line and AC3's
  citation card likewise.

### [2026-11-16] — Live run 3: the search turn never reached the API; the answer only existed as reasoning

Provider `deepseek` / `deepseek-flash`. First call thinking **on**, then the log
is followed by `change_thinking` → `thinking=false` and a second turn thinking
**off**. Both turns behaved the same, and neither one produced a text stream.

What the log proves (as opposed to what it suggests):

1. **The search-turn capability block is in every request.** `prepareMessages`
   runs on every call with `includedParts=[core-rules,project-context,tool-protocol]`
   and the dynamic block is appended after that (`AgentBridge.LLMAdapter.ts:528`).
   Its absence from `includedParts` is expected, not a defect.
2. **The server-tool request shape is accepted.** The first call logged
   `[LLM SUCCESS] Streaming generator received in 452ms` — fast, no 422/400/retry.
   The second, thinking-off call logged
   `[DeepSeek] search turn: declaring server tools [deepseek_web_search,deepseek_read_url] (function tools dropped)`.
   So the Phase-2 request half (2.1/3.2) is confirmed against the real API.
   Caveat for reproduction: the success line carries no `model`/`thinking`, so a
   run cannot be attributed to a thinking mode from the log alone — the second
   turn's `callAPI START thinking=false` is the only explicit evidence.
3. **`isAsyncGenerator=true ctor= keys=` is normal.** An async generator has an
   empty prototype chain name and no own enumerable keys
   (`AgentBridge.ts:1634`). This is NOT a failed check.
4. **No turn produced any text channel.** For the thinking-on turn the first five
   stream chunks were `keys=reasoning,done` only (`textLen=0 toolCalls=0`).
   `turn-end` reported `reasoningLen=881 textLen=2906 tools=0` — i.e. the whole
   visible answer arrived on the **reasoning** channel. Thinking-off replay:
   `reasoningLen=0 textLen=3895` via `[chunk] type=text`, and
   `Turn ended: completion detected (0 explorations, 0 actions)`.
5. **No search happened.** `server_tool_calls=0` for both turns; no search card,
   `tools=0`. This matches Live run 2: the model *quotes the rule back* ("web
   search is enabled for this turn", "FINAL ANSWER: I wasn't able to pull a live
   reading") and still does not trigger a search.
6. **Suspected API-contract mismatch (would explain point 5).** We send
   `thinking: {type: 'enabled' | 'disabled'}` unconditionally
   (`DeepSeekProvider.ts:230`, `@anchor:thinking-flag`). The documented contract
   this task records is `thinking` as a marker with `reasoning_effort` tuning the
   effort (and search mode: thinking on = deep thinking search, thinking off =
   web search) — an object shape is not the documented form. If the API ignores
   the malformed field, every turn runs in its default mode regardless of the
   toggle, which is exactly what AC4 must detect. Not yet proven; needs one
   request-body capture or a docs re-read before changing it.
7. **NEW BLOCKING DEFECT — the visible answer is produced from reasoning text,
   and the provider drops it.** Reproduced in isolation with a temporary probe
   (since deleted):

   | stream                      | streamed text | terminal `text` | terminal `reasoning` | terminal `done` |
   |---|---|---|---|---|
   | reasoning-only, `finish_reason=stop` | `""` | `""` | `undefined` | `undefined` |

   The probe fed word-sized `reasoning_content` deltas ending in
   `FINAL ANSWER: …` (the live shape) through `DeepSeekProvider.streamResponse`.
   Causes, each a separate bug:
   - `DeepSeekProvider.ts:475` passes `''` for reasoning into `toResponse`, so
     the terminal chunk cannot carry it;
   - `AgentBridge.ts:1714` appends only `chunk.text` to `responseText`, so
     reasoning never becomes the answer, yet `turn-end` shows `textLen=2906`,
     which means `AgentTabManager.responseText` (`AgentTabManager.ts:642`) was
     filled from something that never came out of the provider stream;
   - the terminal object has no `done: true`, so `chunk.done`'s search-card +
     `break` branch (`AgentBridge.ts:1783`) never runs on the DeepSeek path —
     this is why a server-tool turn could never render a card even if it had
     citations.
   - Not claimed: the exact path by which reasoning text reached
     `AgentTabManager.responseText`. The probe proves the provider cannot supply
     it; the remaining step is an AgentBridge `[chunk] type=text` trail with
     source tags. Do not redesign the stream contract before that trail exists.

Open items after this run: 2.2–2.6, 3.4, 3.5, 4.1, 4.3, 5.4, AC2–AC6. New
follow-ups from this log: fix the terminal `done`/`reasoning`/text contract for
reasoning-only search turns, then re-read the documented `thinking` field and
capture one request body. Checks this pass: affected 4 suites 44/44 passed,
`tsc --noEmit -p ./` exit 0 (T12 file edit only; no source change).

### [2026-11-16] — Search-card lifecycle audit (no live run; code trace)

Traced how the card is created, completed, and (mis)rendered. Two providers,
two different renderings — neither is the "one card per turn" AC5 describes.

| Case | Source of the card | Query | Result list | Verdict |
|---|---|---|---|---|
| A. server-tools, citations present | synthetic pair from `AgentBridge.ts:1818-1835`, forwarded by `AgentTabManager.ts:630-639` | last user message, 200 chars | `sources` array | works, but only if the stream reaches `chunk.done` |
| B. server-tools, no citations | — (`AgentBridge.ts:1809` breaks) | — | — | no card; correct (Live run 3) |
| C. proxy-sources | synthetic pair, same code path | last user message | proxy fallback sentence | works; card claims no structured citations (T13) |
| D. model calls `web_search` as a function | the **real** tool path (`AgentBridge.ts:2659` / `:2767`) | `args.query` (optional) | `updateToolCard` gets the raw string `NO_RESULTS: …`, not JSON → `JSON.parse` throws → `sources=[]` | **broken display**: `⏳` running card replaced by "No sources returned", i.e. the honest failure is rendered as "the search ran and returned nothing" |

Findings:

1. **A real `web_search` call never renders sources, only "No sources returned"
   (`resources/agent-tab.html:1434-1445`).** `updateToolCard` treats
   `postMessage`-serialized results as JSON or `{sources}`; the real tool result
   is a plain `NO_RESULTS: …` string, so the catch branch wins. The real path
   also carries no `sources` field at all (`AgentBridge.ts:2767` yields only
   `result`). Either the card should parse that marker into a distinct "search
   unavailable" state, or the tool should never reach the card (T13 direction A
   makes it unreachable today — see 2).
2. **Dead-code risk, not a live bug.** T13 hid `web_search` for every backend
   (`AgentBridge.ts:801-811`), so case D cannot trigger today. It becomes live the
   moment a client-side `SearchBackend` exists (item 4.1) — that is when the card
   must be fixed, not "later".
3. **Case A/B have no regression test.** The only coverage
   (`serverSideSearch.test.ts`) asserts the `LLMSearchSource` shape, not that
   exactly one synthetic pair is emitted per turn nor that zero citations emit no
   pair. There is also no test for `updateToolCard` at all.
4. **Proxy citations may arrive only on the final `done` chunk.** The proxy path
   is generic (`parseSSEStream` → `sources`), but the card depends on sources being
   present on that one `done` chunk; per-chunk `sources` are not accumulated in
   `AgentBridge`. Unverified against the proxy (T13 AC4 is blocked on the proxy
   emitting `sources` at all), so this is a question to answer when T13 reopens.
5. **`done.sources` has a second card producer.** `AgentTabManager.ts:677-683`
   renders a *card-like* pair from `done.sources` when the streaming path did not
   already mark `_syntheticSearchCardSent`. It resends them as `tool_start` /
   `tool_complete` with `result = sources` (an array, which `updateToolCard`
   accepts). Correct today because of the flag, but it is a second place that can
   make a card; keep both under one test before adding a third.
6. Not a defect: rendering the card *before* the answer is right — the synthetic
   pair is emitted on `done`, so it always sits after the text of that turn.

Proposed follow-up (needs no new abstraction): add renderer + emission tests
(A: ≥1 source → one pair; B: 0 sources → none; C: fallback text; D: `NO_RESULTS`
→ explicit "search unavailable" state), and make `updateToolCard` handle a
non-JSON result without falling into "No sources returned".

### [2026-11-16] — Server-tool reply contract, terminal chunk, card states

No live run this pass; closed items 2.2–2.7, 5.5, AC5, AC6 against the
documented reply shape and the code trace above.

What changed, and the defect each change fixes:

1. **The documented reply is one record per STEP**, not a flat call list:
   `server_tool_calls[] = [{index, reasoning_content, calls[]}]`, each call
   `{index, id, type, kind, action, status, sources[] | page, signature}`. The
   previous normalizer treated each step as a call, so `sources[]` sat one level
   too deep and the flattened citation list came back empty for real replies.
   `normalizeServerToolCalls` now keeps the wrapper and normalizes `calls[]`
   (a flat gateway record is still accepted), and stops overwriting fields with
   `undefined` — `sources: undefined` had erased the array.
2. **`flattenSources` only looked at the top level**, so even a correct step
   never produced citations. It now descends into `calls[]`, reads `page` for
   read calls and `annotations[].url_citation` for citations, de-duplicated by
   URL. Called once from `toResponse`, so the non-streaming and streaming
   responses carry the same `sources`.
3. **The stream never said it was finished.** The terminal chunk now carries
   `done: true` (and `sources`), so `AgentBridge` enters its search-card and
   history branches on the official provider. A reasoning-only answer (empty
   `content`) becomes the terminal `text`; the reasoning channel is not
   repeated, which had doubled the trace for callers that concatenate it.
4. **`server_tool_event` progress** (`call_started` / `call_completed`) is
   consumed and surfaced as `Searched: …` / `Read: …` text, so a search step is
   no longer an idle stream.
5. **Search card, one per turn.** The synthetic pair is emitted from the
   terminal chunk inside the stream loop (the `break` after it skips the
   generator's `finally`, so the chunk must be plain JSON); a per-iteration
   `searchCardsEmitted` flag plus a reset at the top of each iteration prevents
   a duplicate, and a post-loop emitter covers providers that never send a
   terminal chunk. `server-tools` with zero citations still renders nothing.
6. **Card states are truthful.** `src/agent/SearchCardResult.ts` classifies the
   result payload as `sources` / `empty` / `unavailable`; the webview mirrors it
   (it cannot import TypeScript) and shows "Web search is not available for this
   provider" with a dash, instead of a success tick over "No sources returned"
   for the `NO_RESULTS: …` marker.
7. **History round-trip** keeps the step wrapper and every call field
   (`signature` included); `repairToolMessageOrder` treats the turn as opaque,
   pinned by three new cases.

Checks this pass: `tsc --noEmit -p ./` exit 0; full jest 15 suites / 163 tests
passed (5 affected suites 66/66); `npm run sync:check` exit 0
(`12 tasks known`). `@task:T12`/`@task:T13` converted to `@anchor:` anchors in
src and docs.

Open items after this pass: 3.4 (`thinking` mapping, needs one captured request
body), 3.5 (runtime confirmation), 4.1 (client-side `SearchBackend` seam —
deliberately not introduced: no second client-side backend exists), 4.3,
5.4 (runtime smoke on `provider=deepseek`), 2.8 (`thinking` byte-level check),
AC2, AC3 (citation half, needs a run where the API actually searches), AC4, AC7
(`npm run compile` output not pasted yet).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T12` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T12)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
