# Session Optimization Analysis

## 1. Generic Session Optimization

Applies to all providers (Ollama, DeepSeek, 3D LLM, Mistral) through the common `SessionManager` interface and `ContextMeter`.

### 1.1 ContextMeter – Provider-Aware Limits

- Tracks token usage, message count, and latency per session.
- Enforces provider-specific limits:
  - **Ollama**: unlimited context.
  - **3D LLM**: 100 messages / 2h TTL.
  - **DeepSeek / Mistral**: defaults from provider profile.
- Emits limit warnings before the cap is reached, giving the agent a chance to compress or reset.

### 1.2 ToolResultCompressor – Proactive Compression

- Runs before tool output is sent back to the LLM.
- Compresses large tool results so the context window is not exhausted by verbose command output or file reads.
- Keeps the conversation lean, allowing more reasoning turns within provider limits.

### 1.3 ConversationHistoryManager – File Persistence

- Persists chat history to `.vision-ai/history/*.json`.
- Enables session restoration using `conversationId`.
- Separates persistent storage from live context, so a restored session does not re-send the full history blindly.

### 1.4 AgentBridge – Retry Logic and Loop Detection

- Implements a state machine with loop detection to prevent infinite tool-call cycles.
- Applies retry logic on transient failures.
- Normalizes provider responses into `LLMResponse { content, toolCalls }`.

### 1.5 SessionManager Interface

Defines provider-specific lifecycle hooks:

- `initialize()`
- `sync()`
- `reset()`
- `healthCheck()`

Implementations:

| Provider | Implementation |
|----------|----------------|
| 3D LLM | `ProxySessionManager` |
| Mistral | `ProxySessionManager` |
| Ollama | `NullSessionManager` |
| DeepSeek | `NullSessionManager` |

`NullSessionManager` is a no-op for providers that do not need remote session state.

---

## 2. 3D LLM Specific Session Optimization

### 2.1 ProxySessionManager

Handles the remote proxy session lifecycle:

- **Session synchronization** – keeps local state aligned with the proxy.
- **Proactive reset** – resets the proxy session before it hits the 100-message / 2h TTL cap.
- **Health checks** – polls the proxy and reports status to the webview dashboard.
- **Error recovery** – on proxy failure, triggers session reset and retry.

### 2.2 ThreeDLlmProvider Message Sanitization

Before sending to the proxy:

- `sanitizeMessages()` removes messages that are empty, malformed, or otherwise likely to be rejected.
- Reduces payload size and avoids unnecessary retries.

### 2.3 Streaming Accumulation

- Uses SSE (`POST /v1/chat/completions` with `stream: true`).
- Accumulates content and usage incrementally, allowing early processing and efficient memory use.

### 2.4 Multi-Strategy Tool-Call Extraction

Because the proxy may return plain text instead of native `tool_calls`, `ThreeDLlmProvider` runs an 8-strategy parser:

1. Native structured `tool_calls`
2. Fenced JSON blocks
3. Inline JSON objects
4. Markdown code blocks with tool name
5. Plain-text function call patterns
6. Multiple tool calls in a single message
7. XML-style tool invocations
8. Fallback heuristic regex

This ensures tool execution works consistently across proxy versions.

### 2.5 Error Classification and Server Error Recording

- HTTP/network failures are classified and recorded (`recordServerError()`).
- Helps the dashboard and retry logic distinguish between client, server, and rate-limit errors.

---

## 3. Alignment with FreeDeepseekAPI Proxy

The proxy at `https://github.com/ForgetMeAI/FreeDeepseekAPI` exposes an OpenAI-compatible `/v1/chat/completions` endpoint. The i2-Vision extension aligns as follows:

| Proxy Feature | Extension Alignment |
|---------------|---------------------|
| OpenAI-compatible chat completions | `ThreeDLlmProvider.callAPI()` sends standard `messages`, `stream`, `tools`, `user`, `session` fields |
| Streaming responses (SSE) | `processStreamResponse()` accumulates streamed chunks |
| Session-based context on the proxy | `ProxySessionManager` syncs and resets the remote session proactively |
| No guaranteed native `tool_calls` | 8-strategy extraction parses tool calls from text responses |
| Session TTL / message cap | `ContextMeter` enforces 100 messages / 2h TTL, triggering `ProxySessionManager` reset |
| Health endpoint / proxy status | `ProxySessionManager` polls health and updates the dashboard |

### Key Alignment Point

The proxy likely maintains **server-side session state** (because `session` is part of the request). The extension mirrors this with `ProxySessionManager`:

- Before TTL expires, the extension **proactively resets** the proxy session.
- This prevents the proxy from evicting the session mid-turn or returning stale context.
- Health checks keep the UI informed when the proxy is down or overloaded.

Without this alignment, a long conversation would exceed the proxy's session limit and fail unpredictably. The combination of `ContextMeter` limits, proactive reset, and session sync makes the 3D LLM path stable under the FreeDeepseekAPI constraints.