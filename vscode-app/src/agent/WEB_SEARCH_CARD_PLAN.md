# Web Search Card — Design & Implementation Plan

Status: **planned** (full feature, Option B)

Goal: make server-side web search calls visible in the Agent tab chat as a
first-class tool card named `web_search`, for both:

1. **Generic path** — a normal `web_search` tool call the agent issues.
2. **FreeDeepSeek provider path** — the provider's `search` option
   (`search_enabled`), which is currently invisible: it only changes the model
   alias sent to the proxy and never produces a tool card.

---

## 1. Current implementation (analysis)

### 1.1 UI → settings (Agent tab)

| Layer | File | Field |
|---|---|---|
| Settings interface | `src/agent/AgentSettings.ts` L90 | `model.searchEnabled: boolean` |
| Defaults | `AgentSettings.ts` (~L45) | `searchEnabled: false` |
| YAML load | `AgentSettings.ts` (~L366) | `yamlConfig.model?.searchEnabled ?? false` |
| Setter (UI handler) | `AgentSettings.ts` (~L856) | `agentConfig.model.searchEnabled = enabled` |
| Read for adapter | `AgentSettings.ts` (~L805) | `agentConfig.model.searchEnabled ?? false` |

### 1.2 Bridge → CLI request

`src/agent/AgentBridge.LLMAdapter.ts`

- `LLMAdapterConfig.searchEnabled: boolean` (L36)
- `callLLM` (L148–161) and `callLLMStreaming` (L168–181) pass
  `search_enabled: config.searchEnabled` into `cli.callLLM(...)`.

So the generic wire option is: **`search_enabled: <bool>`** on the LLM request
options object (alongside `thinking_enabled`).

### 1.3 FreeDeepSeek provider (provider-specific)

`src/providers/3dllm/FreeDeepSeekProvider.ts`

- `callAPI` reads `reqOpts.search ?? reqOpts.search_enabled` (L164–166).
- `resolveProxyAlias(model, {thinking, search, vision})` (L79–93) maps flags
  onto a proxy alias:

  | thinking | search | alias |
  |---|---|---|
  | false | false | `deepseek-chat` |
  | true  | false | `deepseek-reasoner` |
  | false | true  | `deepseek-chat-search` |
  | true  | true  | `deepseek-reasoner-search` |

- Request body (L203–222): sends `model: alias` and, when the caller supplied
  it, `search_enabled: <bool>` (the proxy gates search on this explicit flag,
  same pattern as `thinking_enabled`).

**Key insight:** in the FreeDeepSeek path there is **no tool call** — search is
performed server-side inside the proxy. Today nothing surfaces it to the UI,
which is why a card is needed (and why a naive card addition would be *dead
config* — there is no emitter yet).

### 1.4 Card layer

`src/agent/ToolCardConfig.ts`

- `ToolDisplayOptions` describes formatting/truncation/folding.
- `DEFAULT_TOOL_CARD_CONFIG.tools['web_search']` **already exists** (L182–193):
  expanded markdown, `showArgs: true` (query), `showDuration: true`,
  `collapseOnSuccess: false`.

`src/agent/ToolCardFormatter.ts`

- `format(toolName, args, result, success, durationMs)` builds a
  `FormattedToolCard`. It pulls `category`, `categoryIcon`, `description`,
  `isReadOnly` from `this.toolRegistry?.getTool(toolName)` and `CATEGORY_ICONS`.
- **If `web_search` is not registered in the ToolRegistry**, the card still
  renders but has no category icon/description — degraded.

`src/agent/ToolRegistry.ts` (registration surface: `registerTool` / `getTool`,
`category:` field, `CATEGORY_ICONS` map).

---

## 2. What is missing (the gap)

1. **No emitter.** Nothing constructs a `web_search` activity event, so the
   existing card config is never exercised for the FreeDeepSeek path.
2. **No registry entry.** `web_search` has no `ToolDefinition`, so the card
   lacks category/icon/description.
3. **No event channel from the provider to the UI.** The provider returns an
   `LLMResponse`/stream; synthetic tool events must be surfaced through the
   same progress channel the agent already uses for real tool calls.

---

## 3. Design (Option B — full feature)

### 3.1 Event shape

Reuse the existing activity/progress event that `ToolCardFormatter` consumes.
A synthetic web-search event:

```ts
{
  type: 'tool',
  toolName: 'web_search',
  args: { query: '<user prompt / search query>' },
  result: '<rendered references / citations>',
  success: true,
  durationMs: <elapsed>,
  toolCallId: 'websearch_<id>',
  synthetic: true   // NEW: distinguishes provider-injected from real tool calls
}
```

- `args.query` — best-effort: the last user message text (or a dedicated
  `search_query` if the proxy returns one).
- `result` — from the proxy response if it returns `references` /
  `search_results` / citation blocks; otherwise a minimal
  `"Web search enabled (alias=<alias>)"` line so the card still communicates
  that search ran.
- `synthetic: true` — lets the UI style it as a system/provider event and lets
  telemetry separate it from real tool calls.

### 3.2 Emitter (provider path)

In `FreeDeepSeekProvider.callAPI`, after `resolveProxyAlias` resolves a
`search === true` alias:

- Acquire the per-call event sink (see 3.3).
- Emit `web_search` **start** immediately (so the card shows during the call).
- On response completion, parse references (if any) and emit **completion**
  (result + durationMs).
- Guard: only emit when `search === true`; never for `deepseek-chat`.
- Only emit once per `callAPI` invocation (streaming: emit completion on stream
  end).

### 3.3 Event channel

The provider must not import UI code. Introduce a minimal, optional callback on
the request options (mirrors the existing `onToken` / `onReasoning` hooks used
by `callLLMStreaming` in `AgentBridge.LLMAdapter.ts` L178–179):

```ts
type OnActivityEvent = (evt: ActivityEvent) => void;
// request options: onActivity?: OnActivityEvent
```

- `AgentBridge.LLMAdapter` forwards `onActivity` from its config to
  `cli.callLLM(...)` options (both streaming and non-streaming).
- The AgentBridge/AgentStateMachine routes `web_search` activity events into the
  same pipeline that already feeds `ToolCardFormatter.format(...)`, so the card
  renders identically to real tool cards.
- If `onActivity` is absent (e.g. CLI usage), the provider no-ops — backwards
  compatible.

### 3.4 ToolRegistry entry

Register a `ToolDefinition` for `web_search`:

- `name: 'web_search'`
- `category: 'web'` (new category; add to `CATEGORY_ICONS` with a globe icon +
  color)
- `description: 'Server-side web search (provider or tool).'`
- `isReadOnly: true`

Effect: the existing `ToolCardConfig.tools['web_search']` entry now resolves a
category icon/badge and tooltip via `ToolCardFormatter.format`.

### 3.5 Generic path

If/when the agent issues a real `web_search` tool call, it flows through the
normal tool-call pipeline unchanged and now benefits from the registry entry +
card config. The synthetic provider event uses the **same** `toolName`, so both
paths share one card style — no duplicate card definitions.

---

## 4. Implementation checklist

- [ ] Add `OnActivityEvent` type + optional `onActivity` to LLM request options.
- [ ] Forward `onActivity` in `AgentBridge.LLMAdapter.callLLM` and
      `callLLMStreaming`.
- [ ] Route activity events in AgentBridge/AgentStateMachine to
      `ToolCardFormatter.format(...)`.
- [ ] Emit `web_search` start/complete in `FreeDeepSeekProvider.callAPI` when
      `search === true` (streaming: complete on stream end).
- [ ] Parse references from proxy response; fall back to alias note.
- [ ] Register `web_search` in ToolRegistry with `category: 'web'`,
      `isReadOnly: true`, description.
- [ ] Add `'web'` to `CATEGORY_ICONS` (icon + color).
- [ ] Add `synthetic?: boolean` to the activity/`FormattedToolCard` shape and
      style synthetic cards distinctly (optional).
- [ ] Keep `ToolCardConfig.tools['web_search']` as-is (already present).
- [ ] Tests: alias→event emission matrix (4 combos), no-op without `onActivity`,
      registry metadata resolution, streaming completion emission.

---

## 5. Non-goals / notes

- Do **not** add a second, separate card definition; one `web_search` card is
  shared by generic + provider paths.
- FreeDeepSeek search is conceptually a **model option**, not a tool; the card
  is a *visibility affordance* for that option. Keep `synthetic: true` so it is
  never confused with an agent-issued tool call.
- No changes to `AgentSettings` / wire fields: `search_enabled` already flows
  correctly through the UI→adapter→provider chain.
