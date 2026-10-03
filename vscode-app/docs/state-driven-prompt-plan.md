# State-Driven Prompt Composition — Implementation Plan

## Goal

Wire the state machine's current state into prompt composition so that:
1. Tool selection is state-appropriate (no exploration tools during ACTION, no edit tools during REASONING)
2. Prompt sections are state-appropriate (style/boundaries during editing, project context during planning)
3. The `cache` metadata on `PromptPart` prevents re-injection after message trimming
4. `_forceActionMode` becomes unnecessary (replaced by state-driven filtering)

## Current State

- `LLMAdapter.prepareMessages()` always assembles the same 7 `PromptPart`s regardless of state
- `AgentBridge` passes all 21 tools to the LLM on every iteration
- `_forceActionMode` is a crude override that filters tools to action-only
- `_systemPromptInjected` / `_toolProtocolInjected` flags reset when messages are trimmed, causing token waste
- The state machine knows the phase but `prepareMessages()` ignores it

## Implementation Steps

### Step 1: Add `cache` metadata to `PromptPart` interface
- File: `vscode-app/src/prompt/PromptPart.ts`
- Add `cache?: 'stable' | 'session' | 'dynamic'` field (optional, defaults to 'dynamic')
- Stable = inject once per conversation, never re-inject after trim
- Session = inject once, re-inject only if tool set changes
- Dynamic = re-inject every iteration

### Step 2: Add `state` to `PromptContext`
- File: `vscode-app/src/prompt/PromptPart.ts`
- Add `state?: AgentState` to `PromptContext` interface
- Import `AgentState` type from `AgentStateMachine`

### Step 3: Tag existing `PromptPart`s with `cache` values
- File: `vscode-app/src/prompt/PromptAssembler.ts`
- `core-rules` → `cache: 'stable'`
- `project-context` → `cache: 'stable'`
- `task-context` → `cache: 'dynamic'`
- `dynamic-learning` → `cache: 'dynamic'`
- `compressed-context` → `cache: 'dynamic'`
- `tool-rules` → `cache: 'session'`
- `tool-protocol` → `cache: 'session'`

### Step 4: Add state to `LLMAdapterConfig`
- File: `vscode-app/src/agent/AgentBridge.LLMAdapter.ts`
- Add `state?: AgentState` to `LLMAdapterConfig` interface
- Pass it into `PromptContext` in `prepareMessages()`

### Step 5: Add state-driven tool filtering
- File: `vscode-app/src/agent/AgentBridge.ts`
- Create `getToolsForState(state, allTools)` method that returns state-appropriate tools:
  - REASONING / PLANNING: exploration + terminal tools (read-only phase)
  - ACTION: action + terminal tools (mutation phase)
  - VERIFY: read_file + run_build only (validation phase)
  - INTENT / IDLE / COMPLETE / FAILED: all tools (transitional)
- Replace `this.getTools()` calls in the agent loop with `this.getToolsForState(state, allTools)`
- Remove `_forceActionMode` tool filtering (state-driven filtering replaces it)

### Step 6: Wire state into `prepareMessages()` calls
- File: `vscode-app/src/agent/AgentBridge.ts`
- Pass `state: this.stateMachine.state` in `LLMAdapterConfig` when calling `callLLM()` and `callLLMStreaming()`
- File: `vscode-app/src/agent/AgentBridge.LLMAdapter.ts`
- Forward `state` from config into `PromptContext`

### Step 7: Use `cache` metadata in send-once injection
- File: `vscode-app/src/agent/AgentBridge.LLMAdapter.ts`
- Replace the two boolean flags (`_systemPromptInjected`, `_toolProtocolInjected`) with a `Set<string>` tracking which stable/session parts have been injected
- On `resetPromptInjectionFlags()`: clear the set
- On message trim: only re-inject parts with `cache: 'dynamic'` or parts not yet in the set

### Step 8: State-driven prompt section inclusion
- File: `vscode-app/src/prompt/PromptAssembler.ts`
- Update `include()` conditions on existing parts to be state-aware:
  - `project-context`: include in REASONING, PLANNING, INTENT (exploration phases)
  - `tool-rules`: include when tools are present (already the case)
  - `tool-protocol`: include when tools are present (already the case)
- Add new state-specific parts:
  - `state-phase`: dynamic, renders a hint about the current phase (e.g., "You are in the ACTION phase. Use edit/write tools to make changes.")
  - `style-rules`: stable, from AGENTS.md or config, included in ACTION/VERIFY states

### Step 9: Remove `_forceActionMode` from tool filtering path
- File: `vscode-app/src/agent/AgentBridge.ts`
- Keep `_forceActionMode` field for session state serialization compatibility
- But replace its effect on `getTools()` with state-driven filtering
- The state machine already transitions to ACTION state when force-action is needed

### Step 10: Compile and verify
- Run `npx tsc --noEmit`
- Run `npm run compile`
- Verify compiled output contains state-driven filtering