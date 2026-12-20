# Session Optimization Analysis

## 1. Generic Session Optimization

### ContextMeter
- Tracks **tokens**, **session count**, and **latency** per provider.
- Enforces **provider-specific limits** so high-latency proxy sessions and local models are not treated identically.
- Emits metrics used by `AgentBridge` to decide when to compact, truncate, or reset.

### ConversationHistoryManager
- Persists conversation state under `.vision-ai/history/*.json`.
- Separates durable storage from runtime memory, allowing `AgentBridge` to drop in-memory context while retaining full history.
- Enables **reload/restore** without replaying the entire transcript through the LLM.

### ToolPipeline
- Reduces context bloat by **compressing tool results** before they re-enter the LLM prompt.
- Selects the minimal tool set required for the active VSLFC layer (Vision, Structure, Logic, Flow, Coding), preventing unrelated tool schemas from consuming tokens.

### SessionManager contract
- Provides a common interface so `ProxySessionManager`, local providers, and future providers share:
  - health checks
  - proactive reset
  - session-id propagation

## 2. 3D LLM Specific Optimization

### ProxySessionManager
- Maintains **3D LLM session sync** across layer-specific agent tabs.
- Runs **health checks** to detect dead or stale proxy sessions.
- Performs **proactive reset** before a session becomes unusable, avoiding wasted LLM calls.

### Proxy API alignment (FreeDeepseekAPI)
The proxy exposes OpenAI-compatible endpoints but adds operational constraints:
- **Session affinity** — requests may route to different upstream backends, so `ProxySessionManager` pins/resumes session ids where supported.
- **Rate limiting / 429 handling** — `AgentBridge` retry logic plus `ContextMeter` latency tracking avoids hammering the proxy.
- **Fragile upstream context** — the proxy may not preserve long contexts reliably, so `ToolPipeline` compression and proactive reset are essential.
- **Proactive health checks** — cheap model-list/health requests validate the proxy before sending a full prompt.

## 3. Alignment Gaps / Risks

| Area | Current design | Proxy reality | Risk |
|------|---------------|---------------|------|
| Session id | Sent when available | Not always honored | Silent context loss |
| Context limit | Static provider-specific limits | Upstream may change | Overflow or truncation |
| Reset | Proactive reset exists | Reset can drop affinity | Extra latency |
| Compression | ToolPipeline compresses results | Compression may remove needed detail | Incorrect tool behavior |

## 4. Recommended Improvements

1. `ProxySessionManager` should expose a **capabilities probe** (streaming, session persistence, max context) and feed it to `ContextMeter`.
2. When session affinity is not supported, `AgentBridge` should fall back to **stateless full-history replay** from `ConversationHistoryManager`.
3. `ContextMeter` should use **dynamic limits** discovered from the proxy instead of only static config.
4. Add a **backoff + circuit breaker** between `AgentBridge` and the proxy to handle upstream health failures gracefully.
