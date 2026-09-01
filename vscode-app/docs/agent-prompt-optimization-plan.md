# Agent Prompt Optimization Plan

## Executive Summary

**Goal:** Reduce token usage by 30-40% per agent iteration by eliminating redundant prompt content.

**Current State:** System prompt (1,300-1,700 tokens) is resent in EVERY LLM call, wasting ~15,000 tokens per 10-iteration session.

**Target State:** System prompt sent only once, compressed tool definitions, conditional nudges.

**Expected Impact:**
- 2,000-2,500 tokens saved per iteration
- 20+ iterations possible before context limits (vs current 10-15)
- Reduced latency (fewer tokens to process)
- Lower API costs (if using paid providers)

---

## Optimization #1: Send System Prompt Only Once (HIGH PRIORITY)

### Problem
```
Iteration 1: System (1,500) + User (100) = 1,600 tokens
Iteration 2: System (1,500) + User (100) + History (500) = 2,100 tokens
Iteration 3: System (1,500) + User (100) + History (800) = 2,400 tokens
```

System prompt is rebuilt and resent in every iteration, even though rules don't change.

### Solution
Send system prompt ONLY in the first message. Subsequent messages rely on conversation history to maintain context.

### Implementation

**File:** `vscode-app/src/agent/AgentBridge.ts`

**Location:** Line ~794-829 (message construction in `runAgentLoop`)

**Current Code:**
```typescript
let messages: LLMMessage[] = [
  { role: 'system', content: contextEnhancedPrompt }
];

// Inject history
if (history && history.length > 0) {
  for (const msg of history) {
    if (msg.role === 'assistant' && (!msg.toolCalls || msg.toolCalls.length === 0)) {
      continue;
    }
    messages.push({ role: msg.role, content: msg.content });
  }
}

// Add user input
messages.push({ role: 'user', content: userInput });
```

**New Code:**
```typescript
let messages: LLMMessage[] = [];

// Add system prompt ONLY on first iteration of fresh conversation
const isFirstCall = messages.length === 0 && (!history || history.length === 0);
if (isFirstCall) {
  messages.push({ role: 'system', content: contextEnhancedPrompt });
  this.log('System prompt added (first call only)');
}

// Inject history (always)
if (history && history.length > 0) {
  for (const msg of history) {
    if (msg.role === 'assistant' && (!msg.toolCalls || msg.toolCalls.length === 0)) {
      continue;
    }
    messages.push({ role: msg.role, content: msg.content });
  }
}

// Add user input
messages.push({ role: 'user', content: userInput });
```

**Alternative Approach (Better):** Track whether system prompt was already sent in session state:

```typescript
// In AgentBridge class, add field:
private systemPromptSent: boolean = false;

// In runAgentLoop, reset on fresh session:
if (forceFreshSession) {
  this.systemPromptSent = false;
  // ... other reset logic
}

// When building messages:
if (!this.systemPromptSent) {
  messages.push({ role: 'system', content: contextEnhancedPrompt });
  this.systemPromptSent = true;
  this.log('System prompt added (first call in session)');
}
```

### Testing
1. Start fresh agent session → Verify system prompt is sent
2. After tool call → Verify system prompt is NOT sent again
3. Check logs for "System prompt added" message (should appear only once)
4. Verify LLM still follows rules in iteration 5+

### Rollback Plan
If LLM forgets rules after iteration 5+:
- Revert to always sending system prompt
- OR: Add abbreviated reminder every 5 iterations

---

## Optimization #2: Compress Tool Definitions (MEDIUM PRIORITY)

### Problem
Tool definitions for 21 tools take ~400-800 tokens in system prompt:
```yaml
- list_directory:
    type: function
    function:
      name: list_directory
      description: Lists directory contents
      parameters:
        type: object
        properties:
          path: {type: string}
          recursive: {type: boolean}
        required: [path]
```

### Solution
Use compact format for tool definitions. Full schema only for non-native providers that need it.

### Implementation

**File:** `vscode-app/src/agent/AgentBridge.PromptBuilder.ts` (or wherever tool definitions are added)

**Current Format (verbose):**
```
## TOOL DEFINITIONS
- list_directory:
    type: function
    function:
      name: list_directory
      description: Lists directory contents
      parameters:
        type: object
        properties:
          path: {type: string}
          recursive: {type: boolean}
        required: [path]
```

**New Format (compact):**
```
## AVAILABLE TOOLS (21 tools)
- list_directory(path: string, recursive: boolean=false) - List directory contents
- read_file(path: string) - Read file content
- write_file(path: string, content: string) - Write/create file
- search_files(pattern: string, path: string) - Search files by pattern
- get_file_context(path: string) - Get file context with imports/classes
- apply_edits(path: string, edits: [{search, replace}]) - Apply edits to file
- run_terminal(command: string) - Run terminal command
- run_build(command: string) - Run build command
- git_status/diff/log/branch/commit - Git operations
... (13 more tools)
```

**Token Savings:** ~200-400 tokens

### Conditional Tool Definitions

For **native tool call providers** (OpenAI, DeepSeek with native tools):
- Send ONLY compact tool list (tool names + descriptions)
- Full schema sent via `tools` parameter in API call (not in prompt)

For **non-native providers** (3D LLM proxy with prompt-emulated tools):
- Send full tool definitions in prompt (required for tool emulation)
- But use compact format where possible

**File:** `vscode-app/src/providers/ProviderProfile.ts`

Add field:
```typescript
interface ProviderProfile {
  // ... existing fields
  requiresFullToolSchema: boolean; // true for non-native providers
}
```

**File:** `vscode-app/src/agent/AgentBridge.PromptBuilder.ts`

```typescript
// Build tool definitions based on provider capability
const toolDefs = this.providerProfile.requiresFullToolSchema
  ? this.buildFullToolDefinitions(tools)  // ~600 tokens
  : this.buildCompactToolList(tools);     // ~200 tokens
```

### Testing
1. Test with 3D LLM provider (non-native) → Full tool definitions in prompt
2. Test with DeepSeek native → Compact tool list + tools in API call
3. Verify tool calls work correctly in both cases

---

## Optimization #3: Conditional Auto-Nudges (LOW PRIORITY)

### Problem
After EVERY tool result, an auto-nudge message is added (~50-100 tokens):
```
"Tool results received. Continue with the next step. Do NOT stop or summarize until the task is fully complete."
```

This is redundant when the model is already making progress.

### Solution
Only add nudge messages when:
1. Model has done 3+ consecutive exploration calls without action (edit/build)
2. Model tries to stop prematurely (text response before task completion)
3. Model is in a loop (same tool call repeated)

### Implementation

**File:** `vscode-app/src/agent/AgentBridge.ts`

**Location:** Line ~1886-1894 (after tool result handling)

**Current Code:**
```typescript
// Always add nudge after tool results
messages.push({ 
  role: 'user', 
  content: 'Tool results received. Continue with the next step...', 
  _isNudge: true 
});
```

**New Code:**
```typescript
// Track exploration vs action calls
const explorationTools = ['list_directory', 'read_file', 'search_files', 'get_file_context'];
const actionTools = ['apply_edits', 'write_file', 'run_build', 'run_terminal'];

const currentCallIsExploration = currentIterationToolCalls.every(tc => 
  explorationTools.includes(tc.toolName)
);

if (currentCallIsExploration) {
  this._consecutiveExplorations++;
} else {
  this._consecutiveExplorations = 0;
}

// Only nudge if stalling (3+ explorations) or model trying to stop
if (this._consecutiveExplorations >= 3 || modelTryingToStop) {
  const nudgeMessage = this._consecutiveExplorations >= 3
    ? 'You have explored enough. Take ACTION now: use apply_edits, write_file, or run_build.'
    : 'Tool results received. Continue with the next step.';
  
  messages.push({ 
    role: 'user', 
    content: nudgeMessage, 
    _isNudge: true 
  });
  this.log(`Auto-nudge added (consecutive explorations: ${this._consecutiveExplorations})`);
} else {
  this.log('Skipping auto-nudge (model making progress)');
}
```

**Add tracking field to AgentBridge class:**
```typescript
private _consecutiveExplorations: number = 0;

// Reset on fresh session
if (forceFreshSession) {
  this._consecutiveExplorations = 0;
}
```

### Token Savings
~50-100 tokens per iteration (when nudge is skipped)

### Testing
1. Run agent with 5 exploration calls → Verify nudge appears after 3rd
2. Run agent with edit after 1 exploration → Verify nudge is skipped
3. Check logs for "Skipping auto-nudge" messages

---

## Optimization #4: Aggressive History Trimming (LOW PRIORITY)

### Problem
When context >80%, current trimming keeps last 8 messages. For long sessions (20+ iterations), this is still a lot.

### Solution
Keep last 4 messages + summary of older activity.

### Implementation

**File:** `vscode-app/src/agent/AgentBridge.ts`

**Location:** Line ~1108-1120 (context trimming logic)

**Current:**
```typescript
// Keep last 8 messages
const trimmedMessages = messages.slice(-8);
```

**New:**
```typescript
// Keep last 4 messages + summary
if (messages.length > 6) {
  const oldMessages = messages.slice(0, messages.length - 4);
  const recentMessages = messages.slice(-4);
  
  // Summarize old messages
  const toolCallsCount = oldMessages.filter(m => m.role === 'assistant').length;
  const summary = `Previous activity: ${toolCallsCount} tool calls executed (files explored, edits made). Focus on current task.`;
  
  messages = [
    { role: 'system', content: systemPrompt },  // If not sent separately
    { role: 'user', content: summary },
    ...recentMessages
  ];
}
```

### Token Savings
~300-500 tokens in long sessions (15+ iterations)

---

## Optimization #5: Tool Result Truncation (MEDIUM PRIORITY)

### Problem
Large file reads can add 500+ tokens to tool result:
```
[TOOL RESULT: 800 lines of code = ~600 tokens]
```

### Solution
Truncate large results, provide summary.

### Implementation

**File:** `vscode-app/src/agent/AgentBridge.ts`

**Location:** Line ~1875-1879 (tool result handling)

**Current:**
```typescript
messages.push({ 
  role: 'tool', 
  content: tc.error || tc.result || 'No result', 
  tool_call_id: toolCallId 
});
```

**New:**
```typescript
const MAX_RESULT_CHARS = 2000; // ~500 tokens
let toolContent = tc.error || tc.result || 'No result';

if (toolContent.length > MAX_RESULT_CHARS) {
  // Truncate with summary
  const lines = toolContent.split('\n');
  const summary = `[File content truncated: ${lines.length} lines, ${toolContent.length} chars. Key sections shown below.]\n\n` +
                  lines.slice(0, 50).join('\n') +  // First 50 lines
                  '\n\n... (truncated) ...\n\n' +
                  lines.slice(-20).join('\n');     // Last 20 lines
  toolContent = summary;
  this.log(`Tool result truncated: ${toolContent.length} chars (was ${tc.result.length})`);
}

messages.push({ 
  role: 'tool', 
  content: toolContent, 
  tool_call_id: toolCallId 
});
```

### Token Savings
~200-400 tokens per large file read

### Testing
1. Read large file (>2000 chars) → Verify truncation
2. Check log for truncation message
3. Verify LLM can still work with truncated content

---

## Implementation Checklist

- [ ] **Optimization #1:** System prompt only once
  - [ ] Add `systemPromptSent` field to AgentBridge
  - [ ] Modify message construction in `runAgentLoop`
  - [ ] Reset flag on fresh session
  - [ ] Add logging
  - [ ] Test: Fresh session → system prompt sent once
  - [ ] Test: Iteration 5+ → LLM still follows rules

- [ ] **Optimization #2:** Compress tool definitions
  - [ ] Create `buildCompactToolList()` method
  - [ ] Add `requiresFullToolSchema` to ProviderProfile
  - [ ] Conditional tool definition building
  - [ ] Test: 3D LLM (non-native) → full definitions
  - [ ] Test: DeepSeek native → compact list

- [ ] **Optimization #3:** Conditional auto-nudges
  - [ ] Add `_consecutiveExplorations` field
  - [ ] Track exploration vs action tools
  - [ ] Conditional nudge logic
  - [ ] Test: 3+ explorations → nudge appears
  - [ ] Test: Action after 1 exploration → nudge skipped

- [ ] **Optimization #4:** Aggressive history trimming
  - [ ] Modify trimming logic (keep last 4 + summary)
  - [ ] Test: Long session (20+ iterations) → context stays under limit

- [ ] **Optimization #5:** Tool result truncation
  - [ ] Add MAX_RESULT_CHARS constant
  - [ ] Truncate large results with summary
  - [ ] Test: Large file read → truncation applied

---

## Rollback Plan

If optimizations cause issues:

1. **System prompt issues** (LLM forgets rules):
   - Revert Optimization #1
   - OR: Send abbreviated reminder every 5 iterations

2. **Tool call failures** (compact definitions unclear):
   - Revert Optimization #2 for affected provider
   - Keep full definitions for non-native providers

3. **Model stalling** (conditional nudges insufficient):
   - Revert Optimization #3
   - Restore always-on nudges

---

## Success Metrics

| Metric | Before | Target | After |
|--------|--------|--------|-------|
| Tokens per iteration | ~600 | ~350 | TBD |
| Max iterations (128K context) | ~15 | ~25+ | TBD |
| Session completion rate | 85% | 90%+ | TBD |
| Average latency per call | 3.5s | <3s | TBD |

---

## Files to Modify

1. `vscode-app/src/agent/AgentBridge.ts` (main loop, message construction)
2. `vscode-app/src/agent/AgentBridge.PromptBuilder.ts` (tool definitions)
3. `vscode-app/src/providers/ProviderProfile.ts` (provider capabilities)
4. `vscode-app/src/agent/AgentBridge.SessionManager.ts` (session state tracking)

---

## Testing Plan

1. **Unit Tests:**
   - System prompt sent only once per session
   - Compact tool definitions generated correctly
   - Conditional nudges trigger at right thresholds

2. **Integration Tests:**
   - Fresh session → complete task successfully
   - Long session (20+ iterations) → no context overflow
   - Different providers (3D LLM, DeepSeek native) → tool calls work

3. **Manual Testing:**
   - "Explore project structure" → Verify token usage in logs
   - "Fix compilation error" → Verify completion rate
   - Check logs for optimization markers (system prompt count, nudge skips, truncations)

---

*Created: 2026-08-31*
*Status: Ready for implementation*
