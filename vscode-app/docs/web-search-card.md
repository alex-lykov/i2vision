# Web Search Card — Design & Implementation Doc

Status: **proposal / to-follow before coding**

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
- Integration: FreeDeepSeek stream with search → exactly one `web_search` card with query + references.
- Regression: no search → no card; other tool cards unaffected.

## 8. Rollout

Behind existing `showTools` config. If emit channel cannot be safely injected, fall back to Option A (remove inert card) and document search as a model-option badge instead.
