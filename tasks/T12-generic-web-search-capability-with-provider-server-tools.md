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

- [ ] 1.1 Replace the `supportsSearch?: boolean` flag on `ProviderProfile` with a
      declarative backend descriptor, e.g.
      `search?: { backend: 'proxy-sources' | 'server-tools' | 'none'; serverTools?: Array<'deepseek_web_search' | 'deepseek_read_url'> }`.
      Keep it data on the profile; no provider-name branch anywhere downstream.
- [ ] 1.2 Expose the descriptor through `getProviderCapabilities()` so
      `AgentBridge`/`AgentTabManager` read one source of truth.
- [ ] 1.3 `deepseek` profile → `{ backend: 'server-tools', serverTools: ['deepseek_web_search', 'deepseek_read_url'] }`;
      `free-deepseek` / `3dllm` → `{ backend: 'proxy-sources' }`; others → none.
- [ ] 1.4 Update `AgentBridge.isToolUsable()` and the synthetic-card gate to
      switch on `backend` (`'none'` hides the tool, as today).
- [ ] 1.5 Tests: profile-derived capability matrix, and that `web_search` is
      offered for `deepseek` + `free-deepseek` when enabled and hidden when not.

### Phase 2 — official DeepSeek server tools (request + response)

- [ ] 2.1 `DeepSeekProvider.callAPI`: when the request carries the server-tool
      descriptor, declare the server tools in `body.tools`, **drop all function
      tools** for that request, never set `tool_choice`, and log which mode was
      chosen (search vs deep-thinking-search from `thinking`).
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

- [ ] 3.1 When the capability is `server-tools`, do not offer `web_search` as a
      model-selectable tool at all: search is decided by the API. Keep the
      synthetic `web_search` card driven by the returned citations.
- [ ] 3.2 Ensure the turn that declares server tools sends **no** function
      tools, and that a following tool turn (if the model still asks for one)
      does not carry server tools. Decide and document where the switch happens
      (per-request, driven by `config.model.searchEnabled` and the profile).
- [ ] 3.3 Citations from server tools feed the same `searchSources` →
      `done.sources` → search-card path; one card per turn, no duplicates.
- [ ] 3.4 Confirm `thinking` on/off maps to deep-thinking-search / web-search
      and that the UI toggle text reflects it.

### Phase 4 — generic backend registry

- [ ] 4.1 Introduce a small `SearchBackend` abstraction
      (`resolve(query)` → `{sources, resultText, raw?}`) with two
      implementations: `proxy-sources` (already server-side; no client work) and
      `server-tools` (delegates to the provider). Keep it a thin seam — no
      speculative third backend.
- [ ] 4.2 Make `web_search`'s handler meaningful only where a client-side
      backend exists; otherwise keep it a declared-but-not-offered tool.
- [ ] 4.3 Document that a future client-side backend (Tavily/DDG/etc.) plugs in
      as one more `SearchBackend` plus profile data — no changes in the agent
      loop.

### Phase 5 — docs and verification

- [ ] 5.1 Rewrite `vscode-app/docs/web-search-card.md` §9 into the final model:
      capability → backend → card, with the two provider shapes side by side.
- [ ] 5.2 Update `docs/architecture/tool-system.md#search-tools` and
      `docs/architecture/free-deepseek-contract-progress.md` (P2 still external
      for the proxy; official API is now covered client-side).
- [ ] 5.3 Changelog under `## [Unreleased]`.
- [ ] 5.4 Runtime smoke: `provider=deepseek`, Search on, "what is the weather in
      Brussels?" → one search card with real citations; Search off → no card and
      no `deepseek_web_search` in the request.

## Acceptance criteria

- [ ] AC1 — `ProviderProfile` carries a declarative search backend and
      `getProviderCapabilities()` exposes it; no provider-name branch decides
      search behaviour (evidence: unit test over all profiles + `search_files`
      shows no `provider ===` in the search path).
- [ ] AC2 — `web_search` is offered for `deepseek` and for `free-deepseek` when
      Search is on, and hidden for both when Search is off (evidence: unit test;
      runtime log shows 22 tools with search on).
- [ ] AC3 — With `provider=deepseek` and Search on, a request declares
      `deepseek_web_search` and contains **no** function tools, and returns
      citations (evidence: request log + search card with ≥1 source).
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
