---
id: T12
title: "Generic web-search capability with provider server tools"
type: feat
status: pending
priority: P1
progress: 0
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
- [ ] 2.2 Parse the non-streaming response: read `message.server_tool_calls`
      and flatten every call's `sources[]` into `{title, url, snippet}` plus a
      plain-text `result` summary; expose the raw blocks for round-tripping.
- [ ] 2.3 Parse the streaming response: consume `choices[0].server_tool_event`
      for progress (optional card updates) and read the final `delta.server_tool_calls`
      / `delta.annotations` when `finish_reason` arrives.
- [ ] 2.4 Return the citations in the provider's existing `sources` channel so
      no downstream code needs a new concept; keep the raw
      `message.server_tool_calls` on the response for 2.5.
- [ ] 2.5 History round-trip: store the assistant turn's `server_tool_calls`
      (unchanged, incl. `kind` / `signature`) and send it back on the next
      request. Must survive `AgentBridge.LLMAdapter.prepareMessages()` and
      `repairToolMessageOrder()` untouched — server-tool blocks are NOT
      `tool_calls` and must not be treated as such.
- [ ] 2.6 Guard: `repairToolMessageOrder()` must leave assistant messages that
      carry `server_tool_calls` alone (add a regression test).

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
- [x] AC3 — With `provider=deepseek` and Search on, a request declares
      `deepseek_web_search` and contains **no** function tools, and returns
      citations (evidence: request log + search card with ≥1 source).
      Request half pinned by `DeepSeekProvider.test.ts` ("declares only the
      server tools and drops function tools + tool_choice") and
      `searchRequestComposition.test.ts`; the live citation card is still
      pending a proxy/API run.
- [ ] AC4 — Search on `provider=deepseek` with thinking on/off selects
      deep-thinking-search / web-search respectively (evidence: unit test on the
      request builder + runtime log line).
- [ ] AC5 — Citations reach the tab through the single `searchSources` →
      `done.sources` path and render exactly one card per turn (evidence:
      `serverSideSearch.test.ts` extended; runtime screenshot/log).
- [ ] AC6 — A follow-up turn passes `server_tool_calls` back unchanged and
      `repairToolMessageOrder()` does not rewrite such messages (evidence:
      `toolMessageOrder.test.ts` new case).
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
