# Thinking API Fix & Session Optimization Plan

> Last updated: 2026-09-06
> Status: config + helper exist; stream parsing and wiring partially present.

## 1. Current State Audit

Verified via PowerShell `Select-String`, `Get-ChildItem`, and `Test-Path` on 2026-09-06.

| Plan item | Current state | Evidence |
|---|---|---|
| **A. Streaming parser emits `reasoning_content`** | ⚠️ Partial — reasoning deltas parsed, stream-event emission uncertain | `DeepSeekProvider.ts:132` reads `delta?.reasoning_content`; `ThreeDLlmProvider.ts:245` reads `delta.reasoning_content` |
| **B. Footer toggle linked to request builder** | ⚠️ Partially wired | `getActiveModel`/`isThinkingEnabled` imported in `ProviderFactory.ts:2`, `localAgentProvider.ts:8`, `ProxySessionManager.ts:20`; no `buildRequestBody` found |
| **C. Structured model config (schema + helper)** | ✅ Implemented | `package.json:197-231` declares models/thinking fields; `src/configuration/modelConfig.ts` exists (2,606 bytes) |
| **`thinkingChunk` webview message type** | ✅ Type exists | `AgentBridge.ts:129`, `LocalI2VisionAgent.ts:271`, `provider-types.ts:27` |
| **`thinkingComplete` webview message type** | ✅ Implemented | `AgentBridge.ts:130`, `AgentBridge.ts:1238` (emits), `provider-types.ts:28` |
| **`x-ratelimit-*` header parsing** | ❌ Not implemented | No `x-ratelimit` matches; only `RateLimitError` class exists in `src/core` |

**Conclusion:** substantial groundwork already exists. Remaining work is narrower than
the original plan: finish request-body construction, confirm stream-event emission,
and add rate-limit header parsing. (`thinkingComplete` already exists in
`AgentBridge.ts` and `provider-types.ts`.)

## 2. Design Decision: Real Model IDs + Options, Not Aliases

Use **real provider model IDs** as the canonical identifier, with structured
per-model options. Do **not** maintain an alias table.

**Why:**

- Aliases drift from upstream model IDs and need manual sync.
- Real IDs are already what the proxy / provider API expects; passing them
  through removes one mapping layer.
- Per-model capabilities (`thinkingSupported`, `thinkingMode`,
  `contextWindow`, `maxOutputTokens`, etc.) are looked up by ID, not by alias.
- Friendlier display names remain a **UI concern** — stored as `label` for
  pickers, not used in request construction.

**Trade-off:** real model IDs are less pleasant in hand-edited config. That is
acceptable; the schema can still provide a `label` field for display.

## 3. Problems with the Thinking API

### A. Thinking UI Card Not Appearing During Stream
**Cause:** streaming parser may not emit `thinkingChunk` events for reasoning
deltas, even though `reasoning_content` is parsed in providers.
**Fix:** verify DeepSeek/3D-LLM provider emits `thinkingChunk` on reasoning
deltas; add `thinkingComplete` when the reasoning stream ends.

### B. Footer Thinking Option Not Linked to Proxy API
**Cause:** `isThinkingEnabled()` is imported in factory/provider, but request
body construction is not yet verified to include `thinking`.
**Fix:** find the actual request-construction path and include `thinking: true`
only when `isThinkingEnabled()` returns true and the active model supports it.

### C. Configuration Schema Declared and Helper Exists
**Cause:** previously the helper was missing. That is resolved.
**Remaining:** ensure all consumers use `getActiveModel()`/`isThinkingEnabled()`.

## 4. Current Model Configuration Schema

The following fields are already present in `package.json` (verified):

```json
{
  "vscodeAgent.models": [
    {
      "id": "deepseek-chat",
      "label": "DeepSeek V3 (Chat)",
      "provider": "deepseek",
      "thinkingSupported": false,
      "thinkingMode": "none",
      "contextWindow": 8192,
      "maxOutputTokens": 4096,
      "streaming": true,
      "options": { "temperature": 0.7 }
    },
    {
      "id": "deepseek-reasoner",
      "label": "DeepSeek Reasoner",
      "provider": "deepseek",
      "thinkingSupported": true,
      "thinkingMode": "model",
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "streaming": true,
      "options": { "temperature": 0.3 }
    }
  ],
  "vscodeAgent.thinkingEnabled": false
}
```

**Open question:** verify whether `vscodeAgent.activeModel` exists; add if
missing.

**`thinkingMode` values:**

- `none` — model does not support thinking.
- `model` — thinking is built into the model (e.g., `deepseek-reasoner`).
- `tool` — thinking is provided via a separate tool (future use).

**Rules:**

- `id` must match the model ID sent to the provider/proxy verbatim.
- `thinkingSupported` reflects the model's capability at rest.
- `thinkingEnabled` is a runtime user preference; it may only be `true` when
  the active model reports `thinkingSupported: true`.

## 5. Implementation Steps

Ordered by dependency, with current status.

### Step 1: Audit and Extend Existing Schema (`package.json`)
- ✅ **Done** — verified `vscodeAgent.models` and `vscodeAgent.thinkingEnabled`.
- ⬜ **To verify/add** — confirm whether `vscodeAgent.activeModel` exists; add
  if missing.

### Step 2: Create Model Configuration Helper (`src/configuration/modelConfig.ts`)
- ✅ **Done** — exists on disk (2,606 bytes); provides `getModels()`,
  `getActiveModel()`, `isThinkingEnabled()`, `validateModelConfig()`.

### Step 3: Refactor `ProviderFactory` / request builder
- ⚠️ **Partially done** — `ProviderFactory.ts:2` imports `ModelConfig`;
  `localAgentProvider.ts:8` imports `getActiveModel`, `isThinkingEnabled`.
- ⬜ **Outstanding** — verify actual request-body construction includes model
  id and thinking flag.

### Step 4: Update `LocalAgentProvider` / agent construction
- ⚠️ **Partially done** — imports present; confirm agent receives real model
  config rather than alias.

### Step 5: Fix / Extend Streaming Parser
- ⚠️ **Partially done** — `reasoning_content` parsed in DeepSeek and 3D-LLM
  providers.
- ⬜ **Outstanding** — confirm `thinkingChunk` events are emitted to the
  webview; add `thinkingComplete`.

### Step 6: Link Footer Toggle to Request Body
- ⚠️ **Partially wired** — `isThinkingEnabled()` imported in multiple places.
- ⬜ **Outstanding** — find request-body construction; include `thinking: true`
  only when active model supports it.

### Step 7: Update Webview Message Types
- ✅ `thinkingChunk` exists (`AgentBridge.ts:129`, `provider-types.ts:27`).
- ✅ `thinkingComplete` exists (`AgentBridge.ts:130`, `provider-types.ts:28`).

### Step 8: Update `ProxySessionManager` and `ContextMeter`
- ⬜ **Outstanding** — parse `x-ratelimit-*` headers; account for thinking
  tokens; adjust proactive reset threshold.

### Step 9: Testing
- ⬜ **Outstanding** — parser stream-event tests; model config validation tests;
  manual reasoning-model test.

## 6. Alignment with FreeDeepseekAPI Proxy

- The proxy expects standard OpenAI-compatible streaming; `reasoning_content`
  is included in the delta.
- The `thinking` parameter is sent as a boolean, or the model ID is switched to
  a reasoning variant (preferred: use real model IDs, so no switch is required).
- Token usage headers (`x-ratelimit-*`) are used to update `ContextMeter`.