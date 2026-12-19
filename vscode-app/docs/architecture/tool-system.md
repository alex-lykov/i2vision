# Tool System Architecture

## Overview

The tool system provides a declarative, extensible mechanism for AI agents to interact with the development environment. Tools are organized in a registry with VSLFC layer-based filtering.

## Architecture

```
ToolRegistry (Central Registry)
├── File Tools (list_directory, read_file, write_file, search_files, smart_search, get_file_context, revert_file, revert_all, list_snapshots)
├── Edit Tools (apply_edits)
│           get_file_context → FileTools
├── Terminal Tools (run_terminal, kill_terminal, list_terminals, list_all_terminals, terminal_status, kill_port)
├── Git Tools (git_status, git_diff, git_log, git_branch, git_commit)
└── Build Tools (run_build)
    ↓
VSLFC Layer Filter
    ↓
LLM-visible Tools
```

## Pre-flight Guard (`toolGuard.ts`)

Before a tool call is dispatched, `AgentBridge.ToolPipeline.executeTool()` runs
`guardToolCall(name, args)` from `src/agent/toolGuard.ts`. The guard is pure and
side-effect free. It blocks known-bad call shapes at the source and returns an
**actionable** error, so the next model turn gets the correct fallback instead of
an opaque downstream failure.

```typescript
// AgentBridge.ToolPipeline.executeTool()
const g = guardToolCall(toolCall.name, toolCall.arguments || {});
if (!g.ok) return { result: '', error: g.message };
```

| Guard code | Trigger | Correct fallback |
|---|---|---|
| `SHELL_MULTILINE` | `run_terminal` command contains a newline | Drop a script via `write_file`, then one `run_terminal: node script.js` |
| `SHELL_NESTED_QUOTES` | PowerShell `-Command` with nested quotes | Use a single `cmd /c` statement, or a script file |
| `EDIT_EMPTY_MATCH` | `apply_edits` with empty/missing `search` text | Provide exact existing text; match file line endings (CRLF on this repo) |

Blocked calls are logged as `TOOL GUARD BLOCKED: <name> [<code>]`. The guard
complements (does not replace) the soft tool filter in
`AgentBridge.getToolFilterForState()` and the `_forceActionMode` escalation.

## Tool Registry

### Registration

Tools are registered declaratively by category:

```typescript
toolRegistry: ToolRegistry = new ToolRegistry()

// Register tools by category
toolRegistry.registerAll(fileTools)
toolRegistry.registerAll(gitTools)
toolRegistry.registerAll(terminalTools)
toolRegistry.registerAll(editTools)
toolRegistry.registerAll(buildTools)
```

### Tool Definition

Each tool is defined with metadata:

```typescript
interface LLMTool {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, ParameterSchema>
    required: string[]
  }
  layer?: VslfcLayer // Optional: restrict to specific layer
}
```

### Tool Resolution

```typescript
// Get all tools
const allTools = toolRegistry.getLLMTools()

// Get tools filtered by VSLFC layer
const codeTools = toolRegistry.getLLMTools('code')

// Get tools by name
const specificTools = toolRegistry.getLLMToolsByName(['read_file', 'write_file'])
```

## VSLFC Layer Filtering

### Layers

The VSLFC architecture defines 5 layers:

| Layer | Purpose | Tool Access |
|-------|---------|-------------|
| **Vision** | UI/UX analysis | Read-only tools, screenshot analysis |
| **Structure** | Architecture analysis | Read tools, module discovery |
| **Logic** | Business logic | Read/write tools, test execution |
| **Flow** | Process orchestration | Terminal, build, Git tools |
| **Code** | Implementation | All tools including apply_edits |

### Layer-Based Filtering

```typescript
// Get tools for current layer
const tools = toolRegistry.getLLMTools(currentLayer)

// Example: Code layer gets all tools
//          Vision layer gets only read tools
```

### Tool Filter Modes

Additional filtering beyond layers:

```typescript
type ToolFilter = 'all' | 'fix_only' | 'read_only' | 'action_only'

// fix_only: apply_edits, read_file, write_file, get_file_context
// read_only: read_file, search_files, list_directory
// action_only: apply_edits, write_file, run_terminal, run_build (NO reads)
```

## Built-in Tools

### File Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `read_file` | Read file content | `path: string` | All |
| `write_file` | Write file content | `path: string, content: string` | Code+ |
| `search_files` | Search files by pattern | `pattern: string, path?: string` | All |
| `list_directory` | List directory contents | `path: string` | All |

### Edit Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `apply_edits` | Apply multiple text edits | `edits: Edit[]` | Code |
| `get_file_context` | Get file with surrounding context | `path: string` | Logic+ |

### Terminal Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `run_terminal` | Execute terminal command | `command: string, workingDir?: string` | Flow+ |
| `run_build` | Run Gradle build | `task: string` | Flow+ |
| `check_terminal_status` | Check if terminal is running | `terminalId: string` | Flow+ |

### Git Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `git_status` | Get Git repository status | - | Flow+ |
| `git_diff` | Get Git diff | `path?: string` | Flow+ |
| `git_commit` | Commit changes | `message: string` | Flow+ |

### Build Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `run_build` | Run Gradle build task | `task: string` | Flow+ |
| `check_build_status` | Check last build status | - | Flow+ |

### Search Tools

| Tool | Description | Parameters | Layer |
|------|-------------|------------|-------|
| `web_search` | Web search capability — client-side Exa/Parallel when the profile's search executor is `client`; otherwise server-side/proxy or none | `query: string` | All |

`web_search` is **declared** (registry entry, card metadata) but offered only
when the profile's search executor is `client`: `AgentBridge.isToolUsable()`
consults `isWebSearchUsable(profile)`. For a `client` executor the tool handler
runs Exa/Parallel and returns `{ result, sources }`; for `proxy`/`server`/`none`
the tool is hidden and search is handled by the backend or not at all. Its
handler returns an explicit marker instead of a fake success when no key is
configured. The search itself is provider-profile data —
`getSearchExecutor(profile)` / `getSearchBackend(profile)`:

- `proxy` (free-deepseek, 3dllm) — the proxy searches and bakes the result into
  the answer text; request carries `search_enabled: true`.
- `server` (official DeepSeek) — the API declares/runs `deepseek_web_search` /
  `deepseek_read_url`; with `coexistWithFunctions: true` the same `tools[]`
  also carries the function tools.
- `client` — `web_search` is a real function tool the client executes (Exa/Parallel,
  key from `secrets.yaml` / `i2vision.webSearchApiKey`).
- `none` — no search; the toggle is logged as ignored.

`CLI.callLLM` composes every shape once through `composeToolRequest()`, which
reads only the `tooling` descriptor (`functionChannel` / `wireToolShape`) and
`search.executor`. It returns `bodyTools` (what goes on the wire), `promptCatalog`
(tools taught in prose, prompt channel only) and the search flags, so the agent
loop and the provider classes contain no provider-name branch for tool shape.
(`@anchor:tooling-descriptor`) (`@anchor:server-side-search`)

## Custom Tools

### YAML Configuration

Custom tools can be defined via YAML:

```yaml
# .vscode/i2vision/tools/custom-tools.yaml
tools:
  - name: run_tests
    description: Run unit tests for a module
    parameters:
      type: object
      properties:
        module:
          type: string
          description: Module path (e.g., :app:core)
      required:
        - module
    handler:
      type: terminal
      command: ./gradlew ${module}:test
```

### JavaScript Plugins

Custom tools can be implemented as JavaScript plugins:

```javascript
// tools/my-custom-tool.js
module.exports = {
  name: 'analyze_dependencies',
  description: 'Analyze module dependencies',
  parameters: { ... },
  async execute(args, context) {
    // Custom implementation
    return { result: '...' }
  }
}
```

### Plugin Loading

```typescript
// Load YAML tool configurations
toolConfigLoader = new ToolConfigLoader(toolRegistry, outputChannel)
await toolConfigLoader.loadConfig(workspaceRoot)

// Load JavaScript plugins
pluginLoader = new CustomToolPluginLoader(workspaceRoot, outputChannel)
const plugins = await pluginLoader.loadPlugins()
```

## Tool Execution Pipeline

### Execution Flow

```
LLM Tool Call
    ↓
ToolPipeline.executeTool()
    ↓
Rate Limit Check (max 3 concurrent)
    ↓
ToolRegistry.resolve(toolName)
    ↓
Execute Tool Handler
    ↓
Validate Result (max length, format)
    ↓
Compress Result (if too large)
    ↓
Return to LLM
```

### Rate Limiting

```typescript
private static readonly MAX_CONCURRENT_TOOLS = 3
private _activeToolExecutions: number = 0

async executeTool(toolCall: LLMToolCall): Promise<...> {
  while (this._activeToolExecutions >= MAX_CONCURRENT_TOOLS) {
    await waitForSlot()
  }
  this._activeToolExecutions++
  try {
    return await execute(toolCall)
  } finally {
    this._activeToolExecutions--
  }
}
```

### Retry Logic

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
      await delay(backoff[attempt]) // Exponential backoff
    }
  }
}
```

### Result Validation

```typescript
private static readonly MAX_TOOL_RESULT_LENGTH = 2000

validateToolResult(result: { result: string; error?: string }): { result: string; error?: string } {
  if (result.result.length > MAX_TOOL_RESULT_LENGTH) {
    result.result = result.result.substring(0, MAX_TOOL_RESULT_LENGTH) + '... (truncated)'
  }
  return result
}
```

### Result Compression

For large results, compression is applied:

```typescript
toolCompressor: ToolResultCompressor = new ToolResultCompressor()

async compressResult(result: string): Promise<string> {
  // Remove whitespace, summarize repetitive sections
  return compressed
}
```

## Tool Execution Statistics

### Tracking

```typescript
interface ToolExecutionStats {
  totalToolsExecuted: number
  errorRate: number
  recentTools: Array<{ toolName: string; success: boolean; durationMs?: number }>
  consecutiveErrors: number
  queueLength: number
  activeExecutions: number
}
```

### Monitoring

```typescript
getToolExecutionStats(): ToolExecutionStats {
  return {
    totalToolsExecuted: this.totalExecuted,
    errorRate: this.errors / this.totalExecuted,
    recentTools: this.recentExecutions,
    consecutiveErrors: this.consecutiveErrors,
    queueLength: this.queue.length,
    activeExecutions: this._activeToolExecutions
  }
}
```

## Tool Call History

### Pattern Detection

```typescript
_toolCallHistory: Array<{
  toolName: string
  iteration: number
  timestamp?: number
  hasError?: boolean
  resultLength?: number
}>

// Detect repeated failed tool calls
const recentFailures = this._toolCallHistory
  .filter(h => h.hasError && h.iteration > currentIteration - 3)
  
if (recentFailures.length >= 3) {
  // Trigger strategy rotation
  this._strategyRotationCount++
}
```

## Error Handling

### Tool Execution Errors

```typescript
try {
  const result = await tool.execute(args, context)
  return { result: result, error: undefined }
} catch (error: any) {
  return { result: '', error: error.message }
}
```

### Timeout Handling

```typescript
private static readonly TOOL_TIMEOUT_SECONDS = 30

async executeWithTimeout(toolCall: LLMToolCall): Promise<...> {
  const timeout = setTimeout(() => {
    throw new Error(`Tool execution timeout: ${toolCall.name}`)
  }, TOOL_TIMEOUT_SECONDS * 1000)
  
  try {
    return await tool.execute(toolCall.args)
  } finally {
    clearTimeout(timeout)
  }
}
```

## Security Considerations

### Command Validation

```typescript
// Block dangerous commands
const blockedPatterns = ['rm -rf', 'sudo', 'curl | bash']

isCommandSafe(command: string): boolean {
  return !blockedPatterns.some(pattern => command.includes(pattern))
}
```

### Path Validation

```typescript
// Ensure paths are within workspace
resolvePath(relativePath: string): string {
  const resolved = path.join(this.workspaceRoot, relativePath)
  if (!resolved.startsWith(this.workspaceRoot)) {
    throw new Error('Path traversal detected')
  }
  return resolved
}
```

## Testing

### Unit Tests

```typescript
describe('ToolRegistry', () => {
  it('should filter tools by layer', () => {
    const registry = new ToolRegistry()
    registry.registerAll(fileTools)
    
    const codeTools = registry.getLLMTools('code')
    const visionTools = registry.getLLMTools('vision')
    
    expect(codeTools.length).toBeGreaterThan(visionTools.length)
  })
})
```

### Integration Tests

```typescript
describe('ToolPipeline', () => {
  it('should execute tool with retry', async () => {
    const pipeline = new ToolPipeline()
    let callCount = 0
    
    const mockTool = {
      execute: () => {
        callCount++
        if (callCount < 3) throw new Error('Simulated failure')
        return { result: 'success' }
      }
    }
    
    const result = await pipeline.executeToolWithRetry(mockTool, 3)
    expect(result.result).toBe('success')
    expect(callCount).toBe(3)
  })
})
```

## Smart Search Provider (T14, rewritten by T25)

`smart_search` is the agent's Search Everywhere: one query returns ranked
**symbols**, **text occurrences** and **file names**, each behind the right VS
Code index. It replaces naive scanning with the editor's own search engine and
compresses the answer to a token budget, so a "where is X" question costs one
call instead of several `read_file` follow-ups.
(`@anchor:smart-search-pipeline`)

### Architecture

```
smart_search(query, options)                 src/searchProvider.ts (facade)
    ↓
SearchService.smartSearch()                  src/agent/tools/search/smartSearch.ts
    ├─→ symbolSearch.ts   executeWorkspaceSymbolProvider  (language servers)
    ├─→ textSearch.ts     workspace.findTextInFiles       (search index)
    └─→ fileIndex.ts      findFiles once + fs events      (file-name index)
    ↓
mergeAndRank()      fuzzyMatch.ts    IntelliJ-style scoring, cross-category dedupe
    ↓
compressResults()   group by file, ±1 line context, token budget
    ↓
formatSmartSearchResults()   relative paths, real 1-based line numbers, per-category counts
```

Supporting pure modules: `fuzzyMatch.ts` (camelCase humps, word boundaries,
consecutive runs), `patternEscaping.ts` (literal → regex/glob escaping),
`resultCache.ts` (generation-based LRU), `types.ts`.

### Components

- **`searchSymbols(query, { kind, limit, caseSensitive })`** — calls
  `vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider')` and
  normalizes both `SymbolInformation` and nested `DocumentSymbol` shapes.
  Highest tier (0.95). Only languages with a registered provider contribute.
- **`searchTextOccurrences(query, options)`** — uses
  `vscode.workspace.findTextInFiles` (ripgrep-backed, `search.exclude` /
  `.gitignore` aware, via `useIgnoreFiles`), then opens only the matched files to
  resolve **real 1-based line numbers** and ±1 line of context. Literal queries
  are escaped, so `getTools(` and `[tooling]` are searched as text; an invalid
  pattern under `isRegex: true` throws `InvalidRegexError`, which the tool turns
  into an `INVALID_REGEX` error result. Middle tier (0.80).
  The local `@types/vscode` stub has no `findTextInFiles`, so the call goes
  through one feature-detected adapter; without the API the primitive falls back
  to a **bounded** scan (2000 files) and reports `truncated` + `usedIndex: false`.
- **`FileIndex`** — built once per workspace with `findFiles` (cap 20 000,
  default excludes), then updated incrementally from
  `onDidCreateFiles` / `onDidDeleteFiles` / `onDidRenameFiles` and a
  `createFileSystemWatcher('**/*')`. Fuzzy path-segment matching, lowest tier
  (0.65).

### Caching

Scope: **global per workspace root**, not per agent tab. A result is a pure
function of (workspace content, query, options), and `AgentTabManager` creates
one `AgentBridge` per tab, so a session-scoped cache would duplicate the index
per tab and miss the same query asked elsewhere. Session-only concerns
(active-file boost, "already shown" suppression, remaining turn budget) are
applied by the caller after the read and are never stored in an entry.

- Key: `` `${root}|${generation}|${category}|${query}|${limit}|${budget}|${optionsDigest}` ``
  — `limit` is part of the key, so a wider request is never served a narrower
  cached answer.
- Invalidation is a **generation bump** (`resultCache.ts`): stale entries become
  unreachable and die by LRU. There is no O(n) `clear()` on the hot path and no
  race with an in-flight query — its result is written under the generation it
  started with.
- Triggers: file save (debounced 500 ms, covers external editors),
  create / delete / rename (immediate, and the index is patched incrementally),
  workspace-folder changes (full reset), `.gitignore` / exclude edits (the
  watcher's `onDidChange`). A change the extension makes itself can call
  `invalidateSearchCache()` directly instead of waiting for the debounce.

### Tool definition

Registered in `FileTools.ts` (`category: 'search'`, `isReadOnly: true`) and
therefore offered to every provider: native profiles receive it in `tools[]`,
prompt-channel profiles in the JSON catalog (`ToolRequestComposer`, T24).
Visibility is `AgentBridge.isToolUsable()` plus the layer filter, applied on
**every** `getTools()` branch (`@anchor:tool-visibility-pipeline`).

Parameters: `query` (required), `category` (`all | symbols | files | text`),
`kind` (symbol kind), `limit`, `budget`, `include`, `exclude`, `isRegex`,
`isWordMatch`, `caseSensitive`.

### Performance benefits

- **Single call** replaces 3–5 `read_file` follow-ups with one indexed query.
- **Indexed text search** instead of sampling a bounded file list.
- **Token efficiency** — grouped by file, snippets capped, budget enforced.
- **Actionable lines** — real 1-based numbers, ready for `apply_edits`.

## Related Documentation

- [AgentBridge Architecture](agent-bridge.md)
- [VSLFC Layers](../concepts/vslfc-layers.md)
- [Custom Tools Guide](../guides/custom-tools.md)
- [Tools Reference](../reference/tools-reference.md)
