# Agent State Machine - Quick Reference

## State Flow (One-Liner)

```
IDLE → INTENT → REASONING → PLANNING → ACTION → VERIFY → BELIEF_REVISION → COMPLETE
                                        ^                         |
                                        +------ adjust ----------+
```

### Legacy Flow (Deprecated)
```
IDLE → INTENT → PLAN → CONSTRAINTS → SEQUENCE → EXECUTE → VERIFY → COMPLETE/FAILED
```

## States & Transitions (Active Flow)

| From State | Event | To State | Description |
|------------|-------|----------|-------------|
| IDLE | USER_INPUT | INTENT | User submitted task |
| INTENT | INTENT_CLASSIFIED | REASONING | Intent classified (non-explore) |
| INTENT | INTENT_CLASSIFIED | EXPLORING | Intent classified (explore/analyze) |
| REASONING | TOOL_CALLS_RECEIVED | ACTION | LLM returned tool calls |
| REASONING | TEXT_ONLY | COMPLETE | Natural language answer |
| REASONING | PLAN_ONLY | PLANNING | Describing plans (nudge to use tools) |
| REASONING | REASONING | REASONING | Reasoning continues (max 2 turns) |
| PLANNING | TOOL_CALLS_RECEIVED | ACTION | LLM returned tool calls |
| PLANNING | PLAN_ONLY | PLANNING | Still planning (stuck loop → FAILED after 3) |
| ACTION | TOOLS_EXECUTED | VERIFY | All tools completed |
| ACTION | TOOL_FAILED | PLANNING | Tool failed, retry with error |
| VERIFY | BUILD_SUCCESS | BELIEF_REVISION | Compilation passed |
| VERIFY | BUILD_FAILURE | PLANNING | Compilation failed |
| VERIFY | SERVER_STARTED | BELIEF_REVISION | Server running |
| VERIFY | SERVER_FAILURE | PLANNING | Server startup failed |
| VERIFY | EDIT_SUCCESS | PLANNING | Edit applied |
| VERIFY | EDIT_FAILURE | PLANNING | Edit failed |
| BELIEF_REVISION | TEXT_ONLY (FINAL ANSWER) | COMPLETE | Task complete |
| BELIEF_REVISION | TEXT_ONLY (no marker, forceAction) | BELIEF_REVISION | Self-loop, nudge for action |
| BELIEF_REVISION | TEXT_ONLY (no marker, !forceAction) | COMPLETE | Normal completion |
| BELIEF_REVISION | TOOL_CALLS_RECEIVED | ACTION | Corrective action |
| ANY | LOOP_DETECTED | FAILED | Infinite loop detected |
| ANY | MAX_ITERATIONS | FAILED | Iteration limit reached |
| ANY | MAX_FAILURES | FAILED | Consecutive failures (buildFailures >= 3) |
| FAILED | RETRY | IDLE | Restart task |

## States & Transitions (Legacy - Deprecated)

| From State | Event | To State | Description |
|------------|-------|----------|-------------|
| INTENT | INTENT_CLASSIFIED | PLAN | Legacy: Intent detected |
| PLAN | TOOL_CALLS_RECEIVED | CONSTRAINTS | Legacy: LLM returned tool calls |
| PLAN | TEXT_ONLY | COMPLETE | Legacy: Natural language answer |
| PLAN | PLAN_ONLY | PLAN | Legacy: Describing plans |
| CONSTRAINTS | PLAN_VALIDATED | SEQUENCE | Legacy: Safety checks passed |
| CONSTRAINTS | PLAN_INVALID | PLAN | Legacy: Violations detected |
| SEQUENCE | SEQUENCE_READY | EXECUTE | Legacy: Order optimized |
| EXECUTE | TOOLS_EXECUTED | VERIFY | Legacy: All tools completed |
| VERIFY | BUILD_SUCCESS | COMPLETE | Legacy: Compilation passed |
| VERIFY | BUILD_FAILURE | PLAN | Legacy: Compilation failed |
| VERIFY | EDIT_SUCCESS | PLAN | Legacy: Edit applied |
| VERIFY | EDIT_FAILURE | PLAN | Legacy: Edit failed |

## Events by Category

### Input Events
- `USER_INPUT` - Start task
- `USER_CONFIRMED` - Proceed with risky operation (from PAUSED)
- `USER_REJECTED` - Cancel risky operation (from PAUSED)
- `CANCELLED` - User cancelled

### LLM Response Events
- `INTENT_CLASSIFIED` - Task type detected
- `TOOL_CALLS_RECEIVED` - Has tool calls
- `TEXT_ONLY` - No tool calls (answer)
- `PLAN_ONLY` - Describing instead of doing
- `REASONING` - Reasoning continues (self-loop)

### Execution Events
- `TOOLS_EXECUTED` - All tools done
- `TOOL_COMPLETED` - Individual tool completed
- `TOOL_FAILED` - Individual tool error

### Result Events
- `BUILD_SUCCESS` - ✅ Compilation passed
- `BUILD_FAILURE` - ❌ Compilation failed
- `SERVER_STARTED` - ✅ Server running
- `SERVER_FAILURE` - ❌ Server failed
- `EDIT_SUCCESS` - ✅ Edit applied
- `EDIT_FAILURE` - ❌ Edit failed
- `WRITE_SUCCESS` - ✅ File written
- `WRITE_FAILURE` - ❌ Write failed

### Error Events
- `LOOP_DETECTED` - Repeated tool call
- `SEARCH_LOOP` - Repeated search
- `MAX_ITERATIONS` - Limit reached (default: 50)
- `MAX_FAILURES` - Consecutive failures (default: 3)
- `TIMEOUT` - Tool timeout
- `RETRY` - Retry from FAILED state

### Legacy Events (Deprecated)
- `PLAN_VALIDATED` - Constraints passed (now inline)
- `PLAN_INVALID` - Constraints failed (now inline)
- `SEQUENCE_READY` - Order optimized (now in ACTION)

## Context Properties

```typescript
interface StateContext {
  // Iteration tracking
  iteration: number;
  
  // Success/failure counters
  consecutiveEdits: number;
  consecutivePlanning: number;  // Replaces consecutivePlans
  consecutiveReasoning: number;
  consecutiveTextOnly: number;
  buildFailures: number;
  failedEditAttempts: number;
  
  // Belief revision / force-action state
  forceActionMode: boolean;
  inBeliefRevision: boolean;
  lastResponseText: string;
  
  // Build-fix cycle
  pendingFixes: string[];
  lastBuildErrors: string;
  inBuildFixCycle: boolean;
  
  // Loop detection
  inSearchLoop: boolean;
  lastSearchPattern: string | null;
  lastSearchFiles: string[];
  
  // Exploration tracking
  consecutiveExplorations: number;
  explorationCapNudged: boolean;
  
  // Task info
  intentType: string;  // explore|create|debug|refactor|test|run
  taskDescription: string;
  
  // Execution (legacy fields for backward compatibility)
  validatedToolCalls: Array<{...}>;
  executionSequence: Array<{...}>;
  toolCallHistory: ToolCallRecord[];
  
  // Safety
  constraintsValidation: { passed, violations, warnings };
  safetyFlags: { requiresConfirmation, isDestructive, modifiesFiles, runsExternalProcess };
  
  // Metrics
  metrics: { totalToolCalls, successfulToolCalls, failedToolCalls, averageToolDurationMs, totalIterations };
}
```

## Common Patterns

### Start New Task (New Flow)
```typescript
stateMachine.reset();
stateMachine.dispatch(AgentEvent.USER_INPUT);
stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug' });
// Now in REASONING state
```

### Handle LLM Response in REASONING
```typescript
if (hasToolCalls) {
  stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED); // → ACTION
} else if (isPlanOnly) {
  stateMachine.dispatch(AgentEvent.PLAN_ONLY); // → PLANNING
} else {
  stateMachine.dispatch(AgentEvent.TEXT_ONLY); // → COMPLETE (natural answer)
}
```

### Handle LLM Response in PLANNING
```typescript
if (hasToolCalls) {
  stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED); // → ACTION
} else if (isPlanOnly) {
  stateMachine.dispatch(AgentEvent.PLAN_ONLY); // → PLANNING (self-loop, tracks consecutivePlanning)
}
```

### Handle Tool Results (ACTION → VERIFY)
```typescript
stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED); // → VERIFY

if (result.includes('BUILD SUCCESSFUL')) {
  stateMachine.dispatch(AgentEvent.BUILD_SUCCESS); // → BELIEF_REVISION
} else if (result.includes('BUILD FAILED')) {
  stateMachine.dispatch(AgentEvent.BUILD_FAILURE); // → PLANNING
} else if (result.includes('Server running')) {
  stateMachine.dispatch(AgentEvent.SERVER_STARTED); // → BELIEF_REVISION
} else if (result.includes('✅ Applied')) {
  stateMachine.dispatch(AgentEvent.EDIT_SUCCESS); // → PLANNING
} else if (result.includes('❌')) {
  stateMachine.dispatch(AgentEvent.EDIT_FAILURE); // → PLANNING
}
```

### Handle Belief Revision
```typescript
// In BELIEF_REVISION state (after BUILD_SUCCESS or SERVER_STARTED)
// LLM provides FINAL ANSWER
stateMachine.dispatch(AgentEvent.TEXT_ONLY, {
  forceActionMode: true,
  lastResponseText: 'FINAL ANSWER: Task complete',
}); // → COMPLETE

// LLM provides text without FINAL ANSWER (self-loop)
stateMachine.dispatch(AgentEvent.TEXT_ONLY, {
  forceActionMode: true,
  lastResponseText: 'Let me check...',
}); // → BELIEF_REVISION (self-loop, nudges for action)
```

### Check for Problems
```typescript
if (stateMachine.isPlanLoopStuck()) {
  // Force tool usage
}

if (stateMachine.isBuildFixCycleStuck()) {
  // Require manual intervention
}

if (stateMachine.isEditFailureStuck()) {
  // Switch to write_file or revert
}
```

### Get Tool Filter
```typescript
const filter = stateMachine.getToolFilter();
// Returns: 'all' | 'fix_only' | 'read_only' | 'action_only'
```

### Monitor State
```typescript
// Check current state
if (stateMachine.is(AgentState.ACTION)) {
  console.log('Executing tools...');
}

// Check if done
if (stateMachine.isTerminal()) {
  console.log(`Task ${stateMachine.state}`);
}

// Get history
const history = stateMachine.getLastTransitions(10);
```

## Safety Limits

| Limit | Value | Enforcement |
|-------|-------|-------------|
| Max edits per apply_edits | 50 | Constraint validation |
| Max iterations | 50 (configurable) | State transition guard |
| Max build failures | 3 | MAX_FAILURES event |
| Max edit failures | 3 | Auto-nudge to next file |
| Max consecutive plans | 3 | Loop detection (in PLANNING) |
| Max consecutive reasoning | 2 | REASONING self-loop limit |
| Search pattern reuse | 1 | SEARCH_LOOP event |

## Intent Types

| Intent | Description | Initial State |
|--------|-------------|---------------|
| explore | Exploration/analysis | EXPLORING |
| analyze | Analysis/inspection | EXPLORING |
| create | Create new code/files | REASONING |
| debug | Fix bugs/issues | REASONING |
| refactor | Refactor existing code | REASONING |
| test | Write/run tests | REASONING |
| run | Execute/run commands | REASONING |
| default | General purpose | REASONING |

## Tool Filters by State

| State | Tool Filter | Description |
|-------|-------------|-------------|
| REASONING | `read_only` | Analysis only |
| PLANNING | `read_only` | Analysis only |
| ACTION | `all` / `action_only` (forceActionMode) | Must call tools |
| VERIFY | `read_only` | Analysis only |
| BELIEF_REVISION | `action_only` | Force action |
| COMPLETE | `read_only` | Terminal |
| FAILED | `read_only` | Terminal |
| PAUSED | `fix_only` | Awaiting confirmation |
| EXPLORING | `read_only` | Read-only exploration |

## Force Action Mode

Triggered when LLM produces consecutive text-only responses without tool calls:
- Enables `action_only` tool filter (only mutation tools allowed)
- Forces transition to ACTION state on next tool calls
- BELIEF_REVISION self-loops until FINAL ANSWER marker or corrective tool call
- Resets on USER_INPUT (new task)