# Thinking API Fix &amp; Session Optimization Plan

## 1. Current Architecture Analysis

| Component | Generic Optimization | 3D‑LLM/Proxy Alignment |
|-----------|----------------------|--------------------------|
| **ContextMeter** | Token/session/latency tracking | Should parse provider‑specific usage headers (e.g., `x-ratelimit-remaining-tokens`) for precise limits. |
| **ConversationHistoryManager** | Durable persistence | Should store reasoning/thinking transcript separately for later review. |
| **ToolPipeline** | Tool result compression | Not directly affected. |
| **ProxySessionManager** | Session sync, proactive reset, health checks | Must handle thinking token consumption and reset triggers. |
| **AgentBridge / LocalI2VisionAgent** | Central orchestrator, streaming parser | Needs to emit `reasoning_content` chunks and forward toggle state. |

## 2. Problems with Thinking API

### A. Thinking UI Card Not Appearing During Stream
**Cause:** Streaming parser ignores `delta.reasoning_content` and only finalizes at `[DONE]`.  
**Fix:** Modify parser to treat reasoning deltas as first‑class stream events; emit `onThinkingChunk` messages.

### B. Footer Thinking Option Not Linked to Proxy API
**Cause:** Toggle changes only local state; request builder never reads the toggle or model capabilities.  
**Fix:** Connect `thinkingEnabled` to the active model; pass appropriate parameters (e.g., `thinking: true` or switch to `deepseek-reasoner`).

### C. Models Organized by Aliases
**Cause:** Configuration uses a flat string list; no per‑model metadata.  
**Fix:** Replace with structured array of model objects (id, provider, thinkingSupported, thinkingMode, contextWindow, etc.).

## 3. Proposed Model + Options Model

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
  ]
}
```

`thinkingMode` values:
- `none` – model does not support thinking.
- `model` – thinking is built into the model (e.g., `deepseek-reasoner`).
- `tool` – thinking is provided via a separate tool (future use).

## 4. Implementation Steps

### Step 1: Update Configuration Schema (`package.json`)
- Replace current model setting with structured array.
- Add `vscodeAgent.thinkingEnabled` boolean.

### Step 2: Create Model Configuration Helper (`src/configuration/modelConfig.ts`)
- Export `ModelConfig` interface.
- Functions `getModels()`, `getActiveModel()`, `isThinkingEnabled()`.

### Step 3: Refactor `ProviderFactory`
- Change `createProvider` to accept `ModelConfig` instead of string.

### Step 4: Update `LocalAgentProvider`
- Use `getActiveModel()` and `isThinkingEnabled()` to construct agent.

### Step 5: Fix Streaming Parser (`LocalI2VisionAgent`)
- Emit `thinkingChunk` on `delta.reasoning_content`.
- Emit `thinkingComplete` at end.

### Step 6: Link Footer Toggle to API Request (`AgentBridge`)
- In `buildRequestBody()`, include `thinking: true` when toggle is on and model supports it.

### Step 7: Update `ProxySessionManager` and `ContextMeter`
- Parse proxy headers for token counts.
- Adjust proactive reset threshold when thinking is enabled (e.g., reserve 20% instead of 10%).

### Step 8: Update Webview Message Types
- Add `thinkingChunk` and `thinkingComplete` messages.

### Step 9: Testing
- Unit tests for streaming parser.
- Manual test with reasoning model.

## 5. Alignment with FreeDeepseekAPI Proxy
- The proxy expects standard OpenAI‑compatible streaming; `reasoning_content` is included in the delta.
- The `thinking` parameter is sent as a boolean or the model is switched to a reasoning variant.
- Token usage headers (`x-ratelimit-*`) are used to update `ContextMeter`.