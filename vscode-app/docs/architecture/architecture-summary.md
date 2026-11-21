# i2-Vision VS Code Extension Architecture

## Overview
The i2-Vision extension is a multi-provider AI coding assistant running entirely inside VS Code. It organizes AI interactions into layer-specific agent tabs (Vision, Structure, Logic, Flow, Coding) and uses a central `AgentBridge` as the orchestrator for LLM calls, tool execution, state management, and retry logic.

## High-Level Component Map

```
┌──────────────────────────────────────────────────────────────────────┐
│                           VS Code Extension Host                     │
│                                                                      │
│  ┌───────────────┐     ┌─────────────────────────────┐               │
│  │ WebView UI    │────▶│       AgentTabManager       │               │
│  │ (agent-tab)   │     │  (tab lifecycle, routing)   │               │
│  └───────────────┘     └───────────┬─────────────────┘               │
│                                    │ createTab / userInput           │
│                                    ▼                                 │
│                          ┌──────────────────┐                        │
│                          │   LocalAgent      │                        │
│                          │   Provider        │                        │
│                          └────────┬─────────┘                        │
│                                   ▼                                  │
│                        ┌────────────────────┐                        │
│                        │ LocalI2VisionAgent │                        │
│                        └────────┬───────────┘                        │
│                                 ▼                                    │
│                    ┌──────────────────────────────┐                  │
│                    │        AgentBridge           │  (central hub)   │
│                    │  - LLM calls                 │                  │
│                    │  - tool execution            │                  │
│                    │  - state machine             │                  │
│                    │  - retry logic               │                  │
│                    └───────┬──────────┬───────────┘                  │
│                            │          │                              │
│                    ┌───────▼───┐  ┌───▼────────────┐                 │
│                    │ LLMAdapter │  │ ToolPipeline   │                 │
│                    └───────┬───┘  └───┬────────────┘                 │
│                            │          │                              │
│                    ┌───────▼───┐  ┌───▼────────────┐                 │
│                    │ Provider   │  │ ToolRegistry   │                 │
│                    │ Factory    │  │ (CommandExec,  │                 │
│                    └───────┬───┘  │  LegacyTools)   │                 │
│                            │      └────────────────┘                 │
│            ┌───────────────┼───────────────────────┐                 │
│            ▼               ▼                       ▼                 │
│     ┌──────────┐    ┌──────────────┐      ┌──────────────┐          │
│     │ Ollama   │    │ DeepSeek     │      │ 3D LLM Proxy │          │
│     │ Provider │    │ Provider     │      │ (FreeDeepseek)│          │
│     └──────────┘    └──────────────┘      └──────┬───────┘          │
│                                                  │                    │
│                                        ┌─────────▼────────┐          │
│                                        │ ProxySessionManager│         │
│                                        └──────────────────┘          │
└──────────────────────────────────────────────────────────────────────┘
```

## Core Responsibilities

### 1. AgentTabManager
- Creates and destroys agent tabs for each layer.
- Routes user input from the webview to the correct `LocalI2VisionAgent`.
- Coordinates webview messages and proxy health polling.
- Maintains per-tab state: `{tabId, agent, layer, history[], accumulatedToolCalls[], isActive, workspaceRoot, contextMeter}`.

### 2. AgentBridge (Central Hub)
- Acts as the sole orchestrator for LLM invocations and tool execution.
- Implements the agent state machine with loop detection and retry logic.
- Holds session state and delegates to spokes via `LLMAdapter`, `ToolPipeline`, `SessionManagerBridge`, etc.
- Aggregates responses and returns a normalized `LLMResponse` to the caller.

### 3. LLMAdapter / ProviderFactory
- `ProviderFactory` instantiates the correct provider based on `modelId`.
- `LLMAdapter` prepares prompts by reading settings, retrieving `ProviderProfile`, and assembling system/user messages via `PromptAssembler`.
- Providers implement a common `LLMProvider` interface (`callAPI(LLMRequest)`).

Supported providers:
- **Ollama** – local models, unlimited context.
- **DeepSeek** – remote API.
- **3D LLM** – remote proxy (`FreeDeepseekAPI`) with streaming, multi-strategy tool-call extraction, and session sync.

### 4. Tool System
- `ToolPipeline` orchestrates tool selection, execution, and result compression.
- `ToolRegistry` holds available tools and dispatches to `CommandExecutor` or legacy tools.
- `ToolResultCompressor` proactively compresses large tool outputs before sending them back to the LLM.
- Diagnostics and search caches are auxiliary spokes used by the pipeline.

### 5. Session Management
- `SessionManager` defines a common interface for provider-specific session lifecycle.
- `ProxySessionManager` implements this for the 3D LLM proxy:
  - Synchronizes session state with the remote proxy.
  - Performs proactive session resets.
  - Runs health checks and informs the UI (dashboard panel).
- `ContextMeter` tracks token usage, message count, and latency, enforcing provider-specific limits (Ollama: unlimited; 3D LLM: 100 messages / 2h TTL).

### 6. Persistence
- `ConversationHistoryManager` persists chat history to `.vision-ai/history/*.json`.
- Session restoration uses the stored `conversationId` to reload history.

## Request Flow (Simplified)

1. User sends a prompt in the agent tab webview.
2. `AgentTabManager` forwards the prompt to `LocalI2VisionAgent` (via `AgentBridge`).
3. `AgentBridge` enters the state machine loop:
   - Creates provider via `ProviderFactory`.
   - Calls `provider.callAPI` with messages, tools, streaming, thinking/search flags, and user/session info.
4. Provider sanitizes messages, sends HTTP request (streaming for 3D LLM), and parses the response.
5. If the response contains tool calls (native structured or text-based), the provider normalizes them using one of eight extraction strategies (3D LLM) or direct parsing.
6. `AgentBridge` receives `LLMResponse { content, toolCalls }` and executes tools via `ToolPipeline`.
7. Tool results are compressed and appended to the conversation; loop repeats until the LLM returns only final content or a stop condition is met.
8. State transitions are dispatched with loop detection and retry logic.
9. Final result is displayed in the webview and persisted by `ConversationHistoryManager`.

## State Machine

The agent runs a hub-and-spoke state machine with `AgentBridge` as the hub. Spokes include:
- Diagnostics
- LLMAdapter
- SearchCache
- SessionManagerBridge
- ToolPipeline
- CommandExecutor
- LegacyTools

Transitions are driven by LLM responses (content vs. tool calls) and error conditions (retry, session reset). Loop detection prevents infinite tool-call cycles.

## 3D LLM Tool-Call Extraction

Because the 3D LLM proxy may not always return structured `tool_calls`, `ThreeDLlmProvider` implements a multi-strategy parser (8 strategies) that extracts tool invocations from plain text responses. The old CLI-based extraction path (`cliIntegration.ts`) has been replaced by this provider-level parsing.

## Key Files and Responsibilities

| File | Responsibility |
|------|----------------|
| `AgentTabManager.ts` | Tab lifecycle, routing, webview coordination |
| `AgentBridge.ts` | LLM calls, tool execution, state machine, retry logic |
| `LocalI2VisionAgent.ts` | In-process agent instance, request processing |
| `LocalAgentProvider.ts` | Config loading, agent factory |
| `ConversationHistoryManager.ts` | File persistence of chat history |
| `ContextMeter.ts` | Token/session/latency tracking, limit warnings |
| `SessionManager.ts` | Provider session lifecycle interface |
| `ProxySessionManager.ts` | 3D LLM session sync, reset, health checks |
| `ToolResultCompressor.ts` | Compress large tool outputs |
| `cliIntegration.ts` | HTTP clients (Ollama, DeepSeek, 3D LLM) |
| `webview.js` | WebView UI, message handling |
| `agent-tab.html` | HTML template for agent tabs |

## Configuration and Customization

- Settings (`settings.prompt`, `modelProfiles`) control prompt overrides.
- `ProviderProfile` stores static per-provider tool rules (`prompt.toolRules`) and the declarative `tooling` / `search` descriptors (`@anchor:tooling-descriptor`).
- `AgentSettingsManager` is being migrated to feed user overrides into `AgentBridge.LLMAdapter`, replacing or merging with provider defaults.

This modular design keeps provider-specific quirks (streaming, session sync, tool extraction) behind a common `LLMProvider` interface while centralizing orchestration in `AgentBridge`.
