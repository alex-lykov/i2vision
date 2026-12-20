# AgentBridge Architecture

## Overview

`AgentBridge` is the central hub that connects the VSCode extension with the agent core. It follows a **hub-and-spoke** design pattern where the main `AgentBridge` class delegates specialized functionality to spoke modules.

## Hub-and-Spoke Design

```
AgentBridge (Hub)
├── Diagnostics (Spoke)
├── LLMAdapter (Spoke)
├── SearchCache (Spoke)
├── SessionManagerBridge (Spoke)
├── ToolPipeline (Spoke)
├── CommandExecutor (Spoke)
└── LegacyTools (Spoke)
```

### Benefits

- **Separation of Concerns**: Each spoke handles a specific domain
- **Testability**: Spokes can be unit-tested in isolation
- **Maintainability**: Changes to one spoke don't affect others
- **Extensibility**: New spokes can be added without modifying the hub

## State Machine Recovery (Misbehavior Handling)

When a provider returns prose that contains tool-call-like patterns but **no actual `tool_calls` array**, `AgentBridge` runs a misbehavior recovery path rather than executing the text.

The loop classifies the response with `classifyLLMResponse()` into an `AgentEvent` (e.g. `TEXT_ONLY`) and branches on `_consecutiveTextResponsesWithoutToolCalls`:

1. **1/3** — reset the proxy session and rebuild a clean context (system prompt + compact "actions already taken" summary + original user task).
2. **2/3** — push a recovery nudge instructing the model to invoke tools through the structured tool-call channel.
3. **3/3** — hard stop with an error.

### Critical invariants (T10)

- **Never dispatch the triggering `TEXT_ONLY` event from `ACTION`.** `ACTION --TEXT_ONLY--> COMPLETE` is a terminal transition; once it fires, `getToolFilterForState(COMPLETE)` returns `read_only` and the agent is permanently downgraded to a 12/21-tool subset. The recovery handler therefore guards the dispatch:
  ```typescript
  if (this.stateMachine.state !== AgentState.ACTION) {
    this.stateMachine.dispatch(responseEvent);
  } else {
    this.log('suppressing TEXT_ONLY dispatch to avoid ACTION->COMPLETE terminal trap');
  }
  ```
- **Reset `_consecutiveTextResponsesWithoutToolCalls` after a successful rebuild.** Otherwise the next text turn escalates 2/3 -> 3/3 and hard-stops before recovery can take effect.
- **The recovery nudge must contain no literal JSON examples.** The model mirrors example objects back as text, which is re-detected as misbehavior (a self-reinforcing loop). Describe the required behavior in words instead.

### Related

- `getToolFilterForState(state)` — maps state to the allowed tool subset; `COMPLETE` -> `read_only`.
- `AgentEvent`/`AgentState` live in `AgentStateMachine.ts`.
- Full analysis and open items: `src/agent/tools/TOOL_CALL_ANALYSIS.md` (T10.1).

## Streaming vs Non-Streaming Selection (Reasoning Channel)

`processStreaming` decides per iteration whether to call the provider with `stream=true` or `stream=false`:

```typescript
const isToolOnlyLikely = this._consecutiveToolCallsWithoutResponse >= 3;
const useStreaming = options.streaming && !isToolOnlyLikely;
```

The guard exists for providers that cannot stream tool calls: after 3 tool-only responses in a row, it assumes the provider is misreporting streaming support and falls back to a plain request. That fallback is **safe only if the provider is actually non-streaming**, because reasoning is delivered exclusively on the streaming channel (`chunk.reasoning` in the `for await` loop). A provider that returns a working `AsyncGenerator` is by definition streaming-capable, so the latch must not apply to it.

### Invariant

> Whenever `rawResponse` is an `AsyncGenerator`, reset `_consecutiveToolCallsWithoutResponse` to 0 **before** the streaming branch consumes it.

```typescript
const isAsyncGenerator = rawResponse && typeof (rawResponse as any)[Symbol.asyncIterator] === 'function';
if (isAsyncGenerator) {
  this._consecutiveToolCallsWithoutResponse = 0;
}
```

**Why this matters.** Without the reset, a normal agent turn that issues one tool call per iteration increments the counter every step. By iteration 4 the latch trips, `stream=false` is used for the rest of the turn, and reasoning silently disappears from the UI — even though the provider is fully streaming-capable. This is exactly the symptom that produced the "only the first reasoning card is shown" report: iterations 1–3 streamed (with reasoning), iteration 4 onward did not.

The counter is still incremented on tool-only responses, so genuinely non-streaming providers retain the original protection. It is reset by the success of streaming, not by the content of the response.

### Reasoning pipeline (webview side)

Reasoning chunks flow as: provider `chunk.reasoning` -> `AgentBridge` yields `{ type: 'reasoning', reasoning }` -> `AgentTabManager` `case 'reasoning'` sends `command: 'reasoning'` -> `agent-tab.html` `appendReasoningCard`.

`appendReasoningCard` coalesces into a single open card using a `reasoningElement` singleton (mirroring `streamingElement` for text). It accepts three wire shapes — pure deltas, cumulative prefix (`chunk.startsWith(prev)`), and cumulative suffix (`prev.endsWith(chunk)`) — so duplicate sends from any provider shape converge on the same visible text. `finalizeReasoning()` clears the singleton at every turn boundary (`user_message`, `assistant_response`, `error`, `stopped`, `processing_done`, `clear_conversation`), and `appendToolCard` clears it on tool interruption so reasoning that resumes after a tool call starts a new card rather than appending across the tool card.

## Spoke Modules

### 1. Diagnostics (`AgentBridge.Diagnostics.ts`)

**Purpose**: Centralized logging and structured data tracking

**Responsibilities**:
- Agent lifecycle logging
- Tool execution tracking
- Performance metrics
- Error reporting

**Key Methods**:
```typescript
log(message: string, level?: 'info' | 'warn' | 'error'): void
logToolExecution(toolName: string, args: Record<string, any>, startTime: number): void
emitProgress(event: ProgressEvent): void
```

### 2. LLMAdapter (`AgentBridge.LLMAdapter.ts`)

**Purpose**: Provider capability detection and model configuration

**Responsibilities**:
- Provider capability detection (streaming, tool calls, sessions)
- Token estimation
- Message trimming and summarization
- Response parsing (reasoning extraction, tool call detection)

**Key Methods**:
```typescript
estimateTokens(messages: LLMMessage[]): number
trimMessagesToBudget(maxTokens: number, messages: LLMMessage[]): LLMMessage[]
summarizeConversation(messages: LLMMessage[]): Promise<string>
extractReasoning(text: string): string
detectProxyMisbehavior(text: string): boolean
```

### 3. SearchCache (`AgentBridge.SearchCache.ts`)

**Purpose**: TTL-based search result caching

**Responsibilities**:
- Cache search patterns and results
- Prevent redundant searches
- Detect similar search patterns

**Key Methods**:
```typescript
recordSearchPattern(pattern: string, results: any[]): void
findSimilarSearch(currentPattern: string): string | null
getSearchResults(pattern: string): any[] | null
```

### 4. SessionManagerBridge (`AgentBridge.SessionManagerBridge.ts`)

**Purpose**: Session error classification and recovery

**Responsibilities**:
- Classify session errors (context limit, network, auth)
- Inject recovery prompts
- Manage pending messages

**Key Methods**:
```typescript
isSessionError(errorText: string): boolean
isContextExhaustionError(errorText: string): boolean
injectSimplifiedToolPrompt(toolCall: LLMToolCall): void
```

### 5. ToolPipeline (`AgentBridge.ToolPipeline.ts`)

**Purpose**: Tool execution, retry logic, rate limiting, and statistics

**Responsibilities**:
- Execute tools with rate limiting
- Retry failed tool calls
- Track tool execution statistics
- Validate tool results

**Key Methods**:
```typescript
executeTool(toolCall: LLMToolCall): Promise<{ result: string; error?: string }>
executeToolWithRetry(toolCall: LLMToolCall, maxRetries: number): Promise<...>
executeToolRateLimited(toolCall: LLMToolCall): Promise<...>
getToolExecutionStats(): ToolExecutionStats
```

**Pre-flight guard (`toolGuard.ts`)** — before dispatch, `executeTool()` runs
`guardToolCall(name, args)` from `src/agent/toolGuard.ts`. It short-circuits
known-bad call shapes with an actionable error instead of an opaque failure:

| Guard code | Trigger | Correct fallback |
|---|---|---|
| `SHELL_MULTILINE` | `run_terminal` command contains a newline | Drop a script via `write_file`, then one `run_terminal: node script.js` |
| `SHELL_NESTED_QUOTES` | PowerShell `-Command` with nested quotes | Use a single `cmd /c` statement, or a script file |
| `EDIT_EMPTY_MATCH` | `apply_edits` with empty/missing `search` text | Provide exact existing text; match file line endings (CRLF here) |

Blocked calls are logged `TOOL GUARD BLOCKED: <name> [<code>]` and returned as
`{ result: '', error: '⚠️ BLOCKED: <reason> — <fix>' }`.

```typescript
/* pre-flight guard added in AgentBridge.ToolPipeline.executeTool */
const g = guardToolCall(toolCall.name, toolCall.arguments || {});
if (!g.ok) return { result: '', error: g.message };
```

### 6. CommandExecutor (`AgentBridge.CommandExecutor.ts`)

**Purpose**: Command validation, build/terminal/Git execution

**Responsibilities**:
- Execute terminal commands
- Run build commands
- Git operations
- Long-running process detection

**Key Methods**:
```typescript
executeCommand(command: string, workingDir: string): Promise<string>
getDefaultCompileCommand(): string
isBuildCommand(command: string): boolean
```

### 7. LegacyTools (`AgentBridge.LegacyTools.ts`)

**Purpose**: Legacy tool wrappers and name mapping

**Responsibilities**:
- Backward compatibility for old tool names
- Map legacy tool calls to new implementations

## AgentBridge Core Responsibilities

### 1. Agent Lifecycle

```typescript
async initialize(): Promise<void>
async process(userInput: string, currentFile?: string): Promise<AgentResponse>
async *executeAgentLoop(userInput: string, systemPrompt: string, options: AgentLoopOptions): AsyncGenerator<AgentChunk>
```

### 2. State Machine Integration

The agent uses a state machine for flow control:

```
Intent → Plan → Constraints → Sequence → Execute → Verify → Output
```

**State Transitions**:
- `Idle` → `Processing` → `ToolExecution` → `Verification` → `Idle`
- `Idle` → `Processing` → `Failed` → `Idle` (on error)

### 3. Tool Registry

Declarative tool management with layer-based filtering:

```typescript
toolRegistry: ToolRegistry = new ToolRegistry()

// Register tools by category
toolRegistry.registerAll(fileTools)
toolRegistry.registerAll(gitTools)
toolRegistry.registerAll(terminalTools)
toolRegistry.registerAll(editTools)
toolRegistry.registerAll(buildTools)

// Get tools filtered by VSLFC layer
const tools = toolRegistry.getLLMTools(currentLayer)
```

### 4. Session Management

Provider-specific session management:

```typescript
sessionManager: SessionManager

// Providers with session management
- 3D LLM: ProxySessionManager
- Mistral: ProxySessionManager

// Providers without session management
- Ollama: NullSessionManager
- DeepSeek: NullSessionManager
```

### 5. Context Management

Token budget tracking and message trimming:

```typescript
// Estimate tokens
const estimatedTokens = this.estimateTokens(messages)

// Trim if approaching limit (>80%)
if (estimatedTokens > this.config.model.contextLength * 0.8) {
  const trimmedMessages = await this.trimMessagesToBudget(messages, 0.75)
}
```

### 6. Prompt Building

Dynamic system prompt composition from provider rules:

```typescript
// New provider rules system
private buildSystemPrompt(variables: Record<string, string>): string {
  const providerId = this.config.model.provider
  const rules = this.rulesResolver.getRulesForProvider(providerId)
  
  return PromptBuilder.buildWithDefaults({
    providerId,
    templateVariables: variables,
    systemPromptTemplate: this.config.systemPromptTemplate,
    rules
  })
}
```

## Data Flow

### Request Flow

```
User Input (Webview)
    ↓
AgentBridge.process()
    ↓
Build System Prompt (with provider rules)
    ↓
Load Context (VSLFC layers)
    ↓
Call LLM (via LLMAdapter)
    ↓
Parse Response (tool calls, reasoning, text)
    ↓
Execute Tools (via ToolPipeline)
    ↓
Verify Results (build check, state machine)
    ↓
Stream Response (via Diagnostics)
```

### Tool Execution Flow

```
LLM Tool Call
    ↓
ToolPipeline.executeTool()
    ↓
Rate Limit Check
    ↓
ToolRegistry.resolve(toolName)
    ↓
Execute Tool Handler
    ↓
Validate Result
    ↓
Return to LLM
```

## Configuration

### Agent Config Structure

```typescript
interface AgentConfig {
  key: string
  agentType: string
  systemPromptTemplate: string
  templateVariables: Record<string, string>
  model: {
    id: string
    provider: string
    contextLength: number
    maxOutputTokens: number
    temperature: number
  }
  iterationSettings: {
    maxIterations: number
    maxConsecutiveToolCalls: number
  }
  toolSelection: {
    requiredToolsForModification: string[]
    toolTimeoutSeconds: number
  }
}
```

### Provider Rules

Provider-specific rules are loaded from `.vscode/i2-vision-provider-rules.json`:

```json
{
  "ollama": [
    {
      "id": "max_edits",
      "description": "Maximum apply_edits operations",
      "defaultValue": 50
    }
  ]
}
```

## Error Handling

### Retry Strategy

```typescript
async executeToolWithRetry(
  toolCall: LLMToolCall,
  maxRetries: number = 3
): Promise<{ result: string; error?: string }> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await this.executeTool(toolCall)
    } catch (error) {
      if (attempt === maxRetries - 1) throw error
      await delay(backoff[attempt])
    }
  }
}
```

### Session Recovery

```typescript
if (sessionManager.isContextExhausted()) {
  await sessionManager.resetSession(agentId, 'token_limit')
  this.invalidatePromptCache()
}
```

## Performance Optimizations

### 1. File Read Cache

```typescript
private _fileReadCache: Map<string, { mtime: number; content: string }>

async readFileCached(filePath: string): Promise<string> {
  const cached = this._fileReadCache.get(filePath)
  if (cached && cached.mtime === await getMtime(filePath)) {
    return cached.content // Cache hit
  }
  // Cache miss - read and cache
}
```

### 2. Search Cache

```typescript
private _searchCache: Map<string, { results: any[], timestamp: number }>
private static readonly SEARCH_CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
```

### 3. Prompt Caching

```typescript
private cachedSystemPrompt: string | undefined

private buildSystemPrompt(variables: Record<string, string>): string {
  if (this.cachedSystemPrompt) {
    return this.cachedSystemPrompt // Return cached
  }
  // Build and cache
  this.cachedSystemPrompt = PromptBuilder.build(...)
  return this.cachedSystemPrompt
}
```

## Testing

### Unit Tests

Test individual spokes in isolation:

```typescript
describe('ToolPipeline', () => {
  it('should retry failed tool calls', async () => {
    const pipeline = new ToolPipeline()
    // Test retry logic
  })
})
```

### Integration Tests

Test agent end-to-end:

```typescript
describe('AgentBridge', () => {
  it('should process user input and execute tools', async () => {
    const bridge = new AgentBridge(config, ...)
    const response = await bridge.process('Fix the bug in file.ts')
    expect(response.success).toBe(true)
  })
})
```

## Related Documentation

- [Tool System Architecture](tool-system.md)
- [Session Management](session-management.md)
- [Provider Rules](../concepts/provider-rules.md)
- [VSLFC Layers](../concepts/vslfc-layers.md)
