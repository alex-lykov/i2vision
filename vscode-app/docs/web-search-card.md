# Web Search Card — Design & Implementation Doc

Status: **IMPLEMENTED** (2026-10-25) — synthetic `web_search` card wired end-to-end. See §8 for the as-built design.

## 1. Goal

Make web-search activity visible in the agent tab as a dedicated **tool card**, for both:

- **Generic** providers (a real `web_search` tool call), and
- **FreeDeepSeek** provider, whose search is a *model option* (`search` toggle) that maps to a server-side search (no discrete tool call).

## 2. Current behavior (analysis)

### 2.1 UI → wire (FreeDeepSeek)

File: `vscode-app/src/providers/3dllm/FreeDeepSeekProvider.ts`

- `callAPI` reads `reqOpts.search ?? reqOpts.search_enabled` (L164–166).
- `resolveProxyAlias(model, {thinking, search, vision})` (L79–93) maps options onto a proxy alias:

  | thinking | search | alias |
  |----------|--------|-------|
  | false | false | `deepseek-chat` |
  | true  | false | `deepseek-reasoner` |
  | false | true  | `deepseek-chat-search` |
  | true  | true  | `deepseek-reasoner-search` |

- Request body sends `model: alias` and, when set, `search_enabled: <bool>` (L203–222).
- `ALIAS_PRESETS` (L64–76) provide defaults when a raw alias is passed.

**Key point:** In FreeDeepSeek, search happens **server-side** inside the proxy. No `tool_call` round-trips back to the client, so `ToolCardFormatter.format()` is never invoked for search today.

### 2.2 Card resolution

File: `vscode-app/src/agent/ToolCardFormatter.ts`

- `format(toolName, args, result, durationMs, success)` → `this.config.tools[toolName] || defaults` (L107).
- Card renders only when `format('web_search', …)` is called — i.e. a registered/executed tool named exactly `web_search`.

### 2.3 Registry

File: `vscode-app/src/agent/tools/ToolRegistry.ts`

- Tools registered by `ToolDefinition.name` (first-wins). No `web_search` tool exists today.

## 3. Gap

A `web_search` card was added to `ToolCardConfig.ts` but is **inert**: nothing emits `toolName === 'web_search'`, and FreeDeepSeek search is not a tool call. Two things are missing:

1. A registered `web_search` tool definition (so `format()` resolves metadata/category).
2. A **synthetic activity emit** when a search actually happens.

## 4. Design (Option B — full feature)

### 4.1 Register a `web_search` tool (display/metadata only)

Add a `ToolDefinition` named `web_search` with category `web`/`search` (whatever `CATEGORY_ICONS` supports). It does not need a real executor on the client — it exists so:
- `ToolCardFormatter` finds metadata (icon, category),
- the card config key `web_search` resolves.

> If a real generic search tool is later added, this definition is reused.

### 4.2 Emit a synthetic search activity

In `FreeDeepSeekProvider.callAPI`, when `search_enabled` resolves to `true`, emit a synthetic tool-result event **through the same channel that feeds `ToolCardFormatter`** (to be confirmed: `AgentBridge` / `AgentTabManager` / proxy session manager).

Event shape (draft):

```ts
{
  type: 'tool_result',
  toolName: 'web_search',
  args: { query: <derived query>, provider: 'FreeDeepSeek', alias },
  result: <search summary or references>,
  success: true
}
```

Timing options:
- **Pre-call emit** (query known, results unknown): card shows the query immediately, result filled on completion.
- **Post-call emit**: single card with query + references once the stream completes (simpler, chosen default).

### 4.3 Result/references extraction

If the proxy returns references/citations in the stream (e.g. `references`, `citations`, `search_results` deltas), collect them and put a concise markdown list into `result`. If none are returned, emit a minimal `result: 'Web search performed (server-side)'` so the card still reflects that search occurred.

### 4.4 Card config (already present)

`ToolCardConfig.ts` `'web_search'` entry (expanded, markdown, show query args + duration) is retained.

## 5. Files to touch

| File | Change |
|------|--------|
| `vscode-app/src/agent/tools/ToolRegistry.ts` (or a tools bootstrap file) | Register `web_search` ToolDefinition |
| `vscode-app/src/providers/3dllm/FreeDeepSeekProvider.ts` | Emit synthetic search activity when `search_enabled` |
| `vscode-app/src/agent/<emit-channel>.ts` | Route the synthetic event to formatter/webview (confirm file) |
| `vscode-app/src/agent/ToolCardConfig.ts` | Keep existing `web_search` card (remove the already-deleted duplicate) |

## 6. Open questions (resolve before coding)

1. **Emit channel:** which module turns a provider activity into a webview tool card? (candidates: `AgentBridge`, `AgentTabManager`, `ProxySessionManager`). Provider currently has no direct reference to it — may require an injected callback.
2. **Query derivation:** the client prompt, or a server-returned query field.
3. **References format:** does the proxy stream expose citation objects? Need one sample stream to confirm field names.
4. **Generic vs provider path:** should the generic `web_search` tool (if/when present) and the FreeDeepSeek synthetic emit share one code path? Prefer yes.

## 7. Test plan

- Unit: `resolveProxyAlias` search branches (already covered by provider tests).
- Unit: synthetic emit called when `search_enabled=true`, NOT called when false.

## 8. Implementation (as-built)

> Status: **done**. Differs from the proposal where noted. The provider does
> **not** hold a webview/formatter reference — routing happens in the bridge's
> chunk drain loop, and the provider only annotates its terminal stream chunk.

### 8.1 Registry + card config (steps 3–4 — already in place)

- `vscode-app/src/agent/tools/builtin/WebSearchTool.ts` — display/metadata-only
  `ToolDefinition` named `web_search`, `category: 'search'`, no-op handler.
- Registered once in `AgentBridge` via `this.toolRegistry.registerAll(webSearchTools)`.
- `ToolCardConfig.ts` `'web_search'` entry: markdown, expanded, `showArgs: true`
  (renders the query), `showDuration: true`.
- Note: there is **no** `CATEGORY_ICONS` map in this codebase; the category icon
  comes from the tool's `category` via `ToolCardFormatter`, so the plan's
  `CATEGORY_ICONS ('web')` sub-task was moot.

### 8.2 Provider: parse sources + expose on terminal chunk (steps 5–7)

`FreeDeepSeekProvider.streamResponse`:
- New `sources: Array<{title?,url?,snippet?}>` accumulator.
- On each SSE chunk, harvest `chunk.references || chunk.citations ||
  chunk.choices[0].references || chunk.choices[0].citations` into `sources`
  (accepts both field names + both nesting shapes).
- Terminal chunk now carries `sources` when non-empty.
- `callAPI` also has an optional `onActivity` wrapper (fires start/end when the
  caller supplies a callback); **the bridge currently does not supply it** — the
  working path is the terminal-chunk `sources` annotation below. The wrapper is
  retained for providers/callers that want callback-style activity.

### 8.3 Activity type (step 10)

`AgentBridge.ts` `AgentChunk` union:
- `tool_call_started` gains `synthetic?: boolean`.
- `tool_call_completed` gains `synthetic?: boolean; sources?: Array<{title?,url?,snippet?}>`.

### 8.4 Bridge routing (step 9)

`AgentBridge.processStreaming` drain loop — on the terminal chunk (`chunk.done`),
when `this.config.model.searchEnabled` is true, it yields a synthetic pair:
1. `tool_call_started` `{ toolName: 'web_search', args: { query }, synthetic: true }`
2. `tool_call_completed` `{ toolName: 'web_search', result, synthetic: true, sources }`

`result` is a markdown list built from `sources`, or the fallback string when
`sources` is empty. The query is derived from the last `user` message (first 200
chars). `AgentTabManager` already maps these chunk types to `tool_start` /
`tool_complete` webview messages, so the card renders with no consumer change.

### 8.5 Adapter/CLI threading (step 8)

`onActivity` is threaded `LLMAdapterConfig → AgentBridge.LLMAdapter.callLLM(Streaming)
→ cliIntegration.callLLM options → LLMOptions.onActivity`. It is currently only
consumed by the provider's optional wrapper (8.2); harmless when unused.

### 8.6 Fallback text (verbatim)

When `search_enabled` is true but the proxy returns no citations (the observed
default), the card result is:

```
Web search enabled (server-side) — no structured citations returned by proxy.
```

Real sources render as `- <title>: <url> — <snippet>` lines when the proxy
supplies a references/citations field.

### 8.7 Verification

- `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` → clean.
- Runtime (step 12) still needs a manual toggle-search + send-query check to
  confirm the card appears and the fallback/sources text is correct.
- Integration: FreeDeepSeek stream with search → exactly one `web_search` card with query + references.
- Regression: no search → no card; other tool cards unaffected.

## 8. Rollout

Behind existing `showTools` config. If emit channel cannot be safely injected, fall back to Option A (remove inert card) and document search as a model-option badge instead.

## 9. Citations end-to-end + capability gate (2026-11-15)

The as-built path above never carried real citations: the live SSE parser dropped
the proxy's `sources`, and `web_search` was still offered to providers that have
no server-side search, so the model called a no-op tool in a loop.

### 9.1 Citations through the live SSE parser

- `src/cliIntegration.ts` `parseSSEStream` now reads
  `chunk.sources|references|citations` (top-level or per-choice), normalizes via
  the new `normalizeSearchSources()` and yields `sources` on the chunk — closing
  step **C-j** of `docs/architecture/free-deepseek-contract-progress.md`.
- `LLMChunk` / `LLMResponse` gained `sources?: LLMSearchSource[]`; the
  non-streaming conversion (`convertProviderResponseToLLMResponse`) carries them
  too, so both transports behave the same.
- `AgentBridge` collects citations per turn into `searchSources` (stream terminal
  frame, plain response, and the synthetic search card) and attaches
  `doneChunk.sources` on **every** success `done` chunk.
- `AgentTabManager` forwards the synthetic `tool_call_started`/`_completed` pair
  during streaming and guards the `done` fallback with
  `_syntheticSearchCardSent`, so a turn never renders two identical cards.

### 9.2 Generic capability gate (executor model, `@task:T12`, `@task:T24`)

Search support is profile data, not a provider-name branch. The boolean
`supportsSearch` is superseded by a declarative descriptor on
`ProviderProfile.search` (`{ executor, serverTools?, coexistWithFunctions? }`),
resolved by `getSearchExecutor(profile)`; `getSearchBackend(profile)` is the
legacy name view derived from it:

| executor | who searches       | client `web_search` tool     | request shape                         |
| -------- | ------------------ | ---------------------------- | ------------------------------------- |
| `proxy`  | the proxy          | hidden                       | function catalog in prompt + `search_enabled: true` + `search: true` |
| `server` | the provider's API | hidden                       | functions **and** server tools in one `tools[]` when `coexistWithFunctions` |
| `client` | the client         | offered as a real tool       | `web_search` function + `search_enabled: true` |
| `none`   | nobody             | hidden                       | search toggle not forwarded           |

- The search shape is composed **once**, by `composeToolRequest()` in
  `src/providers/ToolRequestComposer.ts`, from the profile facts
  (`tooling.functionChannel`, `tooling.wireToolShape`, `search.executor`,
  `search.coexistWithFunctions`) — not by a provider-name branch. A `none`
  executor gets `search_enabled: false` whatever the toggle says, with a log
  line saying why. (`@anchor:server-side-search`) (`@task:T12`)
- The client `web_search` function is offered only by a `client` executor
  (`AgentBridge.isToolUsable()` consults `isWebSearchUsable(profile)`). Proxy
  search is performed by the proxy and baked into the answer text, and a
  server-tool turn's search is API-decided; offering the tool there could only
  return a dead end. The registry entry stays so the capability model has a
  declared tool and the card can render.
- The synthetic card on `done` is emitted when search is enabled **and** the
  executor is not `none` — for `proxy` always (with a truthful
  "no structured citations" fallback), for `server` only when real citations
  were returned, because there the search is API-decided and an empty card would
  claim a search that never happened.

#### 9.2.1 Server tools share `tools[]` with function tools

The Chat Completions API accepts functions and the web tools in one list
(api-docs `create-chat-completion`); the documented 400 only targets *other
server tools*. With `coexistWithFunctions: true` (official `deepseek`) a search
turn declares the function tools first and the server-tool declarations
(`{"type": name, "name": name}`) after them, so a Search-on turn can still read
files. A backend that forbids the mix sets `coexistWithFunctions: false` and the
composer declares the server tools only.

#### 9.2.2 Reply shape + history round-trip

`LLMResponse`/`LLMMessage` gained `server_tool_calls[]`
(`name/kind/action/sources/signature/raw`) and `annotations[]`. The documented
reply shape (api-docs `guides/web_tools`) is **one record per step**:

```json
"server_tool_calls": [
  { "index": 0, "reasoning_content": "…",
    "calls": [ { "index": 0, "id": "…", "type": "deepseek_web_search",
                 "kind": "search", "action": { "query": "…" },
                 "status": "completed",
                 "sources": [ { "title": "…", "url": "…", "snippet": "…" } ],
                 "signature": "…" } ] }
]
```

A read call carries a single `page` instead of `sources[]`. The provider keeps
each step wrapper verbatim (the API pairs steps on the next turn) and also
accepts a flat call record from a gateway. Citations are flattened **once** in
`DeepSeekProvider.toResponse()` — step `calls[].sources[]`, `calls[].page`, and
`annotations[].url_citation` — into the de-duplicated `sources` channel, so the
non-streaming response and the terminal streaming chunk carry the same shape.
`AgentBridge.extractServerToolSources()` walks the same structure and feeds the
`searchSources → done.sources` card path; the chat-completions stream reports
progress through `choice.server_tool_event` (`call_started` / `call_completed`),
which the provider surfaces as `Searched: …` / `Read: …` text.
The whole records are echoed back **unchanged** on the next turn.
`repairToolMessageOrder()` treats any assistant turn with `server_tool_calls` as
opaque: it is never a function-tool owner, never has a `tool` result grafted on,
and is never dropped as "unanswered" (`@anchor:search-capability`).

#### 9.2.2.1 Terminal streaming chunk

The official API's stream ends without an explicit "answer finished" frame, so
the provider's terminal chunk (the aggregated `toResponse`) is marked `done` and
carries `sources`. Without that flag `AgentBridge` never entered its
search-card / history branch on the official provider. A search turn may answer
entirely inside `reasoning_content` with an empty `content`: the reasoning text
then becomes the terminal `text`, while the reasoning *channel* is not repeated
(the callers concatenate it, and repeating the trace doubled it).

The search card is emitted from the terminal chunk while the stream loop still
holds it, because the `break` after `tool_call_completed` skips the generator's
`finally`: the chunk must be plain JSON data (`{title,url,snippet}` only). At
most one synthetic pair is emitted per turn (`searchCardsEmitted`), and the
bridge can still emit it after the stream when a provider ends without a
terminal chunk.

- The tab's Search toggle stays visible but disabled with the tooltip
  "This provider has no server-side web search, so web_search is not offered for it."
  (only when `getSearchBackend` is `none`).

#### 9.2.3 The model must be told the capability exists

A declared server tool is invisible in the function-tool catalog, and the
workspace tool rules say "use only tools that are currently available", so a
search turn used to answer "none of my tools can fetch the weather". The prompt
now carries a capability block on **every search turn**:

- `SEARCH_TURN_RULES[backend]` (or the profile's `search.systemRule`) is a
  positive instruction — web access is on, do not answer "I have no web access",
  do not defer to the user, search and cite; thinking on = deep thinking search,
  thinking off = plain web search.
- `LLMAdapter.prepareMessages()` injects it as a delimited block
  (`<!-- i2vision:search-turn:begin/end -->`) appended to the system message on
  each call. Because the cached system message is frozen for a session, the
  block is **not** put in the one-shot `tool-rules` part: it is re-injected
  every turn and stripped again when Search is turned off, so a mid-session
  toggle both adds and removes it (`stripSearchTurnRule()` is idempotent).
- A `none` backend never gets the block, so a provider without search never
  claims web access.
- The block is deliberately phrased as *already enabled* ("searching needs no
  function call from you and no confirmation from the user"), never as "the
  tool exists but you must not emit it": a thinking-on live run quoted the
  latter and concluded there was "no mechanism to emit search calls". On a
  search turn the strict catalog line is also scoped ("when you call one of
  these tools …"), with "Web search is separate and needs no function call".
- A direct-API probe pinned the behaviour: with only the rule the model runs
  deep thinking search (5–6 calls, 14–32 sources); with only the workspace
  catalog it answers "I don't have a weather tool" and never searches.
- `prepareMessages()` in `AgentBridge.LLMAdapter` is **public** on purpose: the
  shipped `out/agent/AgentBridge.*` build had lost the method (and this whole
  block), so live sessions ran without it. A public member cannot be treated as
  an unused-private-member candidate by a bundler.

### 9.3 Tests

`src/agent/__tests__/serverSideSearch.test.ts` — `normalizeSearchSources` field
aliases / wrapper shape / malformed input, the profile-driven availability
predicate, and `parseSearchCardResult` (`sources` / `empty` / `unavailable`),
plus a pin that the synthetic chunk is JSON-safe.
`toolMessageOrder.test.ts` has three server-tool cases: an untouched turn, no
grafted `tool` result on a search turn, and blocks preserved byte-for-byte when
a note lands mid-turn.
`src/agent/__tests__/searchRequestComposition.test.ts` pins the request shape per
backend and the capability block: present for `server-tools` and
`proxy-sources`, absent for `none`, exactly once per call, and removed after
Search is turned off.
`src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` pins the reply side:
the step wrapper kept with every call field, a flat gateway record accepted,
sources folded from steps + pages + annotations without duplicates, the streamed
`server_tool_event` progress, the terminal chunk (`done`, `sources`) and a
reasoning-only answer.

### 9.4 Card rendering of a tool result

The card is fed either the synthetic citation list or the client tool's plain
text (`NO_RESULTS: …` when a provider has no client-side backend). Both used to
go through `JSON.parse`, so the text threw and the card showed "No sources
returned" under a success tick — indistinguishable from a real search with zero
hits. `src/agent/SearchCardResult.ts` now classifies the payload as `sources`,
`empty` or `unavailable`, and `resources/agent-tab.html` mirrors the rules
inline (it cannot import TypeScript): `unavailable` renders "Web search is not
available for this provider" with a dash instead of a tick.

