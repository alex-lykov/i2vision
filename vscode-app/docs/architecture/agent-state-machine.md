# Agent State Machine - Comprehensive Documentation

## Overview

The Agent State Machine provides robust flow control for the entire LLM task lifecycle, ensuring predictable behavior, safety constraints, and optimal tool execution.

## Current States (Active Flow)

> Source of truth: `src/agent/AgentStateMachine.ts` (`AgentState`/`AgentEvent` enums).
> Legacy states (`PLAN`, `CONSTRAINTS`, `SEQUENCE`, `EXECUTE`) remain for backward compatibility but are deprecated in favor of the new streamlined flow.

Active flow:

```
IDLE → INTENT → REASONING → PLANNING → ACTION → VERIFY → BELIEF_REVISION → COMPLETE
                                        ^                         |
                                        +------ adjust ----------+
```

- **REASONING** - analyzing the problem, gathering context (max 2 turns)
- **PLANNING** - formulating the solution plan (max 1 turn)
- **ACTION** - MUST call tools to execute the plan
- **VERIFY** - checking results of tool execution
- **BELIEF_REVISION** - analyzing observations to update knowledge base and plan

Terminal states: COMPLETE, FAILED, PAUSED (awaiting user confirmation for destructive ops).

### Legacy Flow (Deprecated)

The following legacy flow is maintained for backward compatibility but should not be used for new implementations:

```
IDLE → INTENT → PLAN → CONSTRAINTS → SEQUENCE → EXECUTE → VERIFY → COMPLETE/FAILED
```

## Sequence Diagram

```seqd
participant User
participant AgentBridge
participant StateMachine
participant LLM
participant Tools
participant BuildSystem

User->AgentBridge: userInput (task description)
AgentBridge->StateMachine: dispatch(USER_INPUT)
StateMachine->StateMachine: IDLE → INTENT
AgentBridge->StateMachine: classifyIntent(userInput)
StateMachine->StateMachine: intentType = 'debug/create/explore/etc'
AgentBridge->StateMachine: dispatch(INTENT_CLASSIFIED)
StateMachine->StateMachine: INTENT → REASONING (or EXPLORING)

loop Task Processing
    AgentBridge->LLM: Call with context + tools
    LLM->AgentBridge: Response (tool calls OR text)
    
    alt Has Tool Calls
        AgentBridge->StateMachine: dispatch(TOOL_CALLS_RECEIVED)
        StateMachine->StateMachine: REASONING/PLANNING → ACTION
        AgentBridge->Tools: Execute tool calls
        Tools->AgentBridge: Results
        AgentBridge->StateMachine: dispatch(TOOLS_EXECUTED)
        StateMachine->StateMachine: ACTION → VERIFY
        
        alt Build Result
            AgentBridge->BuildSystem: run_build
            BuildSystem->AgentBridge: BUILD SUCCESSFUL
            AgentBridge->StateMachine: dispatch(BUILD_SUCCESS)
            StateMachine->StateMachine: VERIFY → BELIEF_REVISION
        else Build Failed
            BuildSystem->AgentBridge: BUILD FAILED + errors
            AgentBridge->StateMachine: dispatch(BUILD_FAILURE)
            StateMachine->StateMachine: VERIFY → PLANNING (buildFailures++)
        else Server Started
            BuildSystem->AgentBridge: Server running on port 8080
            AgentBridge->StateMachine: dispatch(SERVER_STARTED)
            StateMachine->StateMachine: VERIFY → BELIEF_REVISION
        else Edit Success
            Tools->AgentBridge: ✅ Applied 3 edits
            AgentBridge->StateMachine: dispatch(EDIT_SUCCESS)
            StateMachine->StateMachine: VERIFY → PLANNING (consecutiveEdits++)
        else Edit Failed
            Tools->AgentBridge: ❌ Search text not found
            AgentBridge->StateMachine: dispatch(EDIT_FAILURE)
            StateMachine->StateMachine: VERIFY → PLANNING (failedEditAttempts++)
        end
        
        alt BELIEF_REVISION Completion
            AgentBridge->LLM: Call for belief revision (force-action mode)
            LLM->AgentBridge: TEXT_ONLY with FINAL ANSWER
            AgentBridge->StateMachine: dispatch(TEXT_ONLY)
            StateMachine->StateMachine: BELIEF_REVISION → COMPLETE
        else BELIEF_REVISION Hold (no FINAL ANSWER)
            AgentBridge->StateMachine: dispatch(TEXT_ONLY)
            StateMachine->StateMachine: BELIEF_REVISION → BELIEF_REVISION (self-loop)
            AgentBridge->LLM: Nudge for action
        end
    else Text Only (No Tools)
        AgentBridge->StateMachine: dispatch(TEXT_ONLY)
        StateMachine->StateMachine: REASONING → COMPLETE (natural answer)
    else Plan Only (Describing, not doing)
        AgentBridge->StateMachine: dispatch(PLAN_ONLY)
        StateMachine->StateMachine: REASONING → PLANNING
        StateMachine->StateMachine: consecutivePlanning++
        
        alt Stuck in Plan Loop
            StateMachine->StateMachine: consecutivePlanning >= 3
            AgentBridge->StateMachine: dispatch(LOOP_DETECTED)
            StateMachine->StateMachine: → FAILED
        end
    end
    
    alt Loop Detection
        StateMachine->StateMachine: detectLoop(tool, args)
        StateMachine->StateMachine: Loop found
        AgentBridge->StateMachine: dispatch(LOOP_DETECTED)
        StateMachine->StateMachine: → FAILED
    else Max Iterations
        StateMachine->StateMachine: iteration >= maxIterations
        AgentBridge->StateMachine: dispatch(MAX_ITERATIONS)
        StateMachine->StateMachine: → FAILED
    else Max Failures
        StateMachine->StateMachine: buildFailures >= 3
        AgentBridge->StateMachine: dispatch(MAX_FAILURES)
        StateMachine->StateMachine: → FAILED
    end
end

StateMachine->AgentBridge: Final state: COMPLETE/FAILED
AgentBridge->User: Response + state summary
```

## Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    AGENT STATE MACHINE FLOW                                  │
└─────────────────────────────────────────────────────────────────────────────┘

IDLE
  │
  ╰── USER_INPUT ──→ INTENT ──→ INTENT_CLASSIFIED ──→ REASONING
                                                          │
                                                          ├── TOOL_CALLS_RECEIVED ──→ ACTION ──→ TOOLS_EXECUTED ──→ VERIFY
                                                          │                                                     │
                                                          │                                                     ├── BUILD_SUCCESS ──→ BELIEF_REVISION
                                                          │                                                     │                            │
                                                          │                                                     │                            ├── TEXT_ONLY (FINAL ANSWER) ──→ COMPLETE
                                                          │                                                     │                            ╰── TEXT_ONLY (no FINAL ANSWER, forceActionMode) ──→ BELIEF_REVISION (self-loop)
                                                          │                                                     ├── BUILD_FAILURE ──→ PLANNING
                                                          │                                                     ├── SERVER_STARTED ──→ BELIEF_REVISION
                                                          │                                                     ├── SERVER_FAILURE ──→ PLANNING
                                                          │                                                     ├── EDIT_SUCCESS ──→ PLANNING
                                                          │                                                     ╰── EDIT_FAILURE ──→ PLANNING
                                                          ├── PLAN_ONLY ──→ PLANNING ──→ ACTION
                                                          │                      (consecutivePlanning++)
                                                          │                      (stuck loop → FAILED)
                                                          ╰── TEXT_ONLY ──→ COMPLETE (natural answer)
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
                                                                         
```

### Legacy Flow (Deprecated - for reference only)

```
IDLE 
  │
  ╰── USER_INPUT ──→ INTENT ──→ INTENT_CLASSIFIED ──→ PLAN
                                                       │
                                                       ├── TOOL_CALLS_RECEIVED ──→ CONSTRAINTS
                                                       │                              │
                                                       │                              ├── PLAN_VALIDATED ──→ SEQUENCE ──→ SEQUENCE_READY ──→ EXECUTE
                                                       │                              │                                                       │
                                                       │                              ╰── PLAN_INVALID ──→ PLAN                                ╰── TOOLS_EXECUTED ──→ VERIFY
                                                       │                                                                                              │
                                                       ├── TEXT_ONLY ──→ COMPLETE ←─────────────────────────────────────────────────────────────────┤
                                                       │                              │                                                               ├── BUILD_SUCCESS ──→ COMPLETE
                                                       │                              │                                                               ├── BUILD_FAILURE ──→ PLAN
                                                       ╰── PLAN_ONLY ──→ PLAN         │                                                               ├── SERVER_FAILURE ──→ PLAN
                                                                                        │                                                               ├── SERVER_STARTED ──→ COMPLETE
                                                                                        │                                                               ├── EDIT_SUCCESS ──→ PLAN
                                                                                        │                                                               ├── EDIT_FAILURE ──→ PLAN
                                                                                        │                                                               ├── WRITE_SUCCESS ──→ PLAN
                                                                                        │                                                               ╰── WRITE_FAILURE ──→ PLAN
                                                                                        │
                                                                                        ╰──→ FAILED (via LOOP_DETECTED, MAX_ITERATIONS, MAX_FAILURES, CANCELLED, TIMEOUT)
```

## States

### Active States (Current Flow)

### 1. **IDLE**
Initial state, waiting for user input.

**Entry Conditions:**
- Agent initialized
- No active task

**Exit Transitions:**
- `USER_INPUT` → INTENT

---

### 2. **INTENT**
Understanding user intent, classifying task type, gathering initial context.

**Entry Conditions:**
- User input received

**Actions:**
- Classify intent type (explore/create/debug/refactor/test/run)
- Store task description

**Exit Transitions:**
- `INTENT_CLASSIFIED` → REASONING (or EXPLORING for explore/analyze tasks)

---

### 3. **REASONING**
LLM is analyzing the problem, gathering context, and formulating a solution approach.

**Entry Conditions:**
- Intent classified (non-exploration tasks)
- Context loaded

**Actions:**
- Call LLM with appropriate tools (read-only filter)
- Parse response for tool calls or text

**Exit Transitions:**
- `TOOL_CALLS_RECEIVED` → ACTION
- `TEXT_ONLY` → COMPLETE (natural language answer)
- `PLAN_ONLY` → PLANNING (nudge to use tools)
- `REASONING` → REASONING (self-loop, max 2 turns)

---

### 4. **PLANNING**
LLM has formulated a plan and is ready to execute it via tool calls.

**Entry Conditions:**
- LLM returned plan-only response (PLAN_ONLY event)
- Or transitioned from VERIFY after edit/build results

**Actions:**
- Call LLM with action tools available
- Parse response for tool calls

**Exit Transitions:**
- `TOOL_CALLS_RECEIVED` → ACTION
- `PLAN_ONLY` → PLANNING (consecutivePlanning++, stuck loop → FAILED after 3)

---

### 5. **ACTION**
Executing tool calls from the LLM. This is the mandatory execution phase.

**Entry Conditions:**
- Tool calls received from LLM (from REASONING or PLANNING)
- Constraints validated (inline validation in AgentBridge)

**Actions:**
- Execute tools in optimized order (read → edit → build → run)
- Record results and durations
- Track for loop detection
- Update metrics

**Exit Transitions:**
- `TOOLS_EXECUTED` → VERIFY
- `TOOL_FAILED` → PLANNING (retry with error context)
- `TIMEOUT` → FAILED

---

### 6. **VERIFY**
Verifying build/test/server results after tool execution.

**Entry Conditions:**
- Tools executed
- Results available

**Actions:**
- Classify tool results
- Check for build success/failure
- Detect server startup status
- Evaluate edit success/failure

**Exit Transitions:**
- `BUILD_SUCCESS` → BELIEF_REVISION
- `BUILD_FAILURE` → PLANNING (with errors, buildFailures++)
- `SERVER_STARTED` → BELIEF_REVISION
- `SERVER_FAILURE` → PLANNING
- `EDIT_SUCCESS` → PLANNING (continue, consecutiveEdits++)
- `EDIT_FAILURE` → PLANNING (retry, failedEditAttempts++)
- `MAX_FAILURES` → FAILED (buildFailures >= 3)

---

### 7. **BELIEF_REVISION**
Analyzing observations to update knowledge base and determine if task is complete.

**Entry Conditions:**
- Build passed OR server started successfully (from VERIFY)
- Force-action mode active (triggered by consecutive text-only responses)

**Actions:**
- Call LLM in force-action mode (action_only tool filter)
- Check for FINAL ANSWER marker in response

**Exit Transitions:**
- `TEXT_ONLY` with `FINAL ANSWER` marker → COMPLETE
- `TEXT_ONLY` without marker + forceActionMode → BELIEF_REVISION (self-loop, nudge for action)
- `TEXT_ONLY` without marker + !forceActionMode → COMPLETE (normal summarization)
- `TOOL_CALLS_RECEIVED` → ACTION (corrective action)

---

### 8. **COMPLETE**
Task completed successfully.

**Entry Conditions:**
- Build passed OR server started successfully (with FINAL ANSWER in belief revision)
- Natural language answer provided (from REASONING)
- Server started successfully (with FINAL ANSWER in belief revision)

**Actions:**
- Emit final response
- Clear temporary state

**Exit Transitions:**
- None (terminal state)
- `RETRY` → IDLE (if user wants to continue)

---

### 9. **FAILED**
Task failed unrecoverably.

**Entry Conditions:**
- Loop detected OR
- Max iterations reached OR
- Max failures reached OR
- User cancelled OR
- Timeout occurred

**Actions:**
- Log failure reason
- Preserve history for debugging

**Exit Transitions:**
- `RETRY` → IDLE (reset and start fresh)

---

### 10. **PAUSED**
Waiting for user confirmation (for destructive operations).

**Entry Conditions:**
- Constraints validation flagged requiresConfirmation

**Exit Transitions:**
- `USER_CONFIRMED` → ACTION
- `USER_REJECTED` → PLANNING

---

### 11. **EXPLORING**
Exploration/analysis phase for explore/analyze intents.

**Entry Conditions:**
- Intent classified as 'explore' or 'analyze'

**Actions:**
- Read-only tool exploration
- Gather context

**Exit Transitions:**
- `TOOLS_EXECUTED` → VERIFY
- `TEXT_ONLY` → COMPLETE

---

### Legacy States (Deprecated - Backward Compatibility Only)

The following states exist in the code for backward compatibility but are not part of the active flow:

| State | Replaced By | Notes |
|-------|-------------|-------|
| `PLAN` | `REASONING` / `PLANNING` | Legacy planning phase |
| `CONSTRAINTS` | Inline validation in AgentBridge | Validation now happens inline |
| `SEQUENCE` | Optimized ordering in ACTION | Tool ordering done in ACTION |
| `EXECUTE` | `ACTION` | Renamed for clarity |

---

## Events

### User Events
| Event | Description |
|-------|-------------|
| `USER_INPUT` | User submitted input |
| `USER_CONFIRMED` | User confirmed action (from PAUSED) |
| `USER_REJECTED` | User rejected action (from PAUSED) |
| `CANCELLED` | User cancelled task |

### LLM Response Events
| Event | Description |
|-------|-------------|
| `INTENT_CLASSIFIED` | Intent classified (explore/create/debug/etc.) |
| `TOOL_CALLS_RECEIVED` | LLM returned tool calls |
| `TEXT_ONLY` | LLM returned text only (no tool calls) |
| `PLAN_ONLY` | LLM described plans without calling tools |
| `REASONING` | LLM reasoning continues (self-loop in REASONING state) |

### Execution Events
| Event | Description |
|-------|-------------|
| `TOOLS_EXECUTED` | All tools in iteration completed |
| `TOOL_COMPLETED` | Individual tool completed |
| `TOOL_FAILED` | Individual tool failed |

### Result Events
| Event | Description |
|-------|-------------|
| `BUILD_SUCCESS` | Build/compilation succeeded |
| `BUILD_FAILURE` | Build/compilation failed |
| `SERVER_STARTED` | Server started successfully |
| `SERVER_FAILURE` | Server startup failed |
| `EDIT_SUCCESS` | Edit applied successfully |
| `EDIT_FAILURE` | Edit failed (search text not found) |
| `WRITE_SUCCESS` | File written successfully |
| `WRITE_FAILURE` | File write failed |

### Error Events
| Event | Description |
|-------|-------------|
| `LOOP_DETECTED` | Repeated same tool call detected |
| `SEARCH_LOOP` | Same search pattern used multiple times |
| `MAX_ITERATIONS` | Max iterations reached |
| `MAX_FAILURES` | Max consecutive failures reached |
| `TIMEOUT` | Tool execution timeout |
| `RETRY` | Retry requested (from FAILED state) |

### Legacy Events (Deprecated - Backward Compatibility Only)
| Event | Replaced By | Notes |
|-------|-------------|-------|
| `PLAN_VALIDATED` | Inline validation | Validation now inline in AgentBridge |
| `PLAN_INVALID` | Inline validation | Validation now inline in AgentBridge |
| `SEQUENCE_READY` | Optimized ordering in ACTION | Tool ordering done in ACTION phase |

---

## Context Tracking

The state machine maintains comprehensive context:

```typescript
interface StateContext {
  // Iteration tracking
  iteration: number;
  
  // Success/failure counters
  consecutiveEdits: number;
  consecutivePlanning: number;  // Replaces consecutivePlans
  buildFailures: number;
  failedEditAttempts: number;
  
  // Belief revision / force-action state
  forceActionMode: boolean;
  inBeliefRevision: boolean;
  consecutiveTextOnly: number;
  lastResponseText: string;
  
  // Build-fix cycle state
  pendingFixes: string[];
  lastBuildErrors: string;
  inBuildFixCycle: boolean;
  
  // Search loop detection
  lastSearchPattern: string | null;
  lastSearchFiles: string[];
  inSearchLoop: boolean;
  
  // Task metadata
  intentType: string;
  taskDescription: string;
  
  // Validated tool calls (legacy, used in legacy flow)
  validatedToolCalls: Array<{ toolName: string; args: Record<string, any>; toolCallId: string }>;
  
  // Execution sequence (legacy, used in legacy flow)
  executionSequence: Array<{ toolName: string; args: Record<string, any>; toolCallId: string; dependencies?: string[] }>;
  
  // Tool call history for loop detection
  toolCallHistory: ToolCallRecord[];
  
  // Constraints validation results (legacy)
  constraintsValidation: {
    passed: boolean;
    violations: string[];
    warnings: string[];
  };
  
  // Safety flags
  safetyFlags: {
    requiresConfirmation: boolean;
    isDestructive: boolean;
    modifiesFiles: boolean;
    runsExternalProcess: boolean;
  };
  
  // Performance metrics
  metrics: {
    totalToolCalls: number;
    successfulToolCalls: number;
    failedToolCalls: number;
    averageToolDurationMs: number;
    totalIterations: number;
  };
  
  // Reasoning tracking
  consecutiveReasoning: number;
  
  // Exploration tracking
  consecutiveExplorations: number;
  explorationCapNudged: boolean;
}
```

---

## Usage Examples

### Basic Usage (New Flow)

```typescript
const stateMachine = new AgentStateMachine();

// Start with user input
stateMachine.dispatch(AgentEvent.USER_INPUT);
stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, {
  intentType: 'debug',
  taskDescription: 'Fix compilation error in UserService.kt',
});

// LLM returns tool calls during REASONING
stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);

// Execute tools (ACTION state)
stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED);

// Verify results (VERIFY state)
stateMachine.dispatch(AgentEvent.BUILD_SUCCESS);

// Belief revision (BELIEF_REVISION state) - LLM provides FINAL ANSWER
stateMachine.dispatch(AgentEvent.TEXT_ONLY, {
  lastResponseText: 'FINAL ANSWER: Fixed the compilation error',
  forceActionMode: true,
});

// Complete
console.log(`Final state: ${stateMachine.state}`); // COMPLETE
```

### Basic Usage (Legacy Flow - Deprecated)

```typescript
const stateMachine = new AgentStateMachine();

// Start with user input
stateMachine.dispatch(AgentEvent.USER_INPUT);
stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, {
  intentType: 'debug',
  taskDescription: 'Fix compilation error in UserService.kt',
});

// LLM returns tool calls
stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);

// Validate constraints (legacy)
const validation = stateMachine.validateConstraints(toolCalls);
if (validation.passed) {
  stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
  
  // Optimize sequence (legacy)
  const sequence = stateMachine.optimizeSequence(toolCalls);
  stateMachine.dispatch(AgentEvent.SEQUENCE_READY, {
    executionSequence: sequence,
  });
  
  // Execute tools
  stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED);
  
  // Verify results
  stateMachine.dispatch(AgentEvent.BUILD_SUCCESS);
  
  // Complete
  console.log(`Final state: ${stateMachine.state}`); // COMPLETE
}
```

### Loop Detection

```typescript
const stateMachine = new AgentStateMachine();

// Record tool calls for loop detection
stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 150);
stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 145);

// Detect loop
const isLoop = stateMachine.detectLoop('search_files', { pattern: 'UserService' }, 3);
if (isLoop) {
  stateMachine.dispatch(AgentEvent.LOOP_DETECTED);
  console.log(`State: ${stateMachine.state}`); // FAILED
}
```

### Constraint Validation (Legacy)

```typescript
const stateMachine = new AgentStateMachine();

const toolCalls = [
  { toolName: 'run_terminal', args: { command: 'rm -rf /tmp/cache' } },
  { toolName: 'apply_edits', args: { path: 'src/main.kt', edits: [...] } },
];

const validation = stateMachine.validateConstraints(toolCalls);

if (!validation.passed) {
  console.log('Violations:', validation.violations);
  // Output: ["Destructive command blocked: rm -rf /tmp/cache"]
  
  stateMachine.dispatch(AgentEvent.PLAN_INVALID, {
    constraintsValidation: validation,
  });
}
```

### Belief Revision / Force Action Mode

```typescript
const stateMachine = new AgentStateMachine();

// ... reach BELIEF_REVISION state via BUILD_SUCCESS
stateMachine.dispatch(AgentEvent.USER_INPUT);
stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug', taskDescription: 'test' });
stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED);
stateMachine.dispatch(AgentEvent.BUILD_SUCCESS); // Now in BELIEF_REVISION

// LLM provides text without FINAL ANSWER (force-action mode active)
stateMachine.dispatch(AgentEvent.TEXT_ONLY, {
  forceActionMode: true,
  lastResponseText: 'Let me check the build output...',
});
// State: BELIEF_REVISION (self-loop, nudges for action)

// LLM provides FINAL ANSWER
stateMachine.dispatch(AgentEvent.TEXT_ONLY, {
  forceActionMode: true,
  lastResponseText: 'FINAL ANSWER: Build passed, task complete',
});
// State: COMPLETE
```

### Monitoring State Changes

```typescript
const stateMachine = new AgentStateMachine();

// Subscribe to state changes (via AgentBridge progress callback)
agentBridge.process(userInput, currentFile, (event) => {
  if (event.type === 'state_change') {
    console.log(`State: ${event.state.from} → ${event.state.to} (${event.state.event})`);
  }
});

// Or poll state directly
const state = agentBridge.getState();
console.log('Current state:', state.state);
console.log('Context:', state.context);
console.log('History:', state.history);
```

---

## Safety Features

### 1. Destructive Command Blocking
```typescript
// Blocked patterns
const BLOCKED_COMMAND_PATTERNS = [
  'rm -rf /',
  'del /F /S /Q C:\\*',
  'format',
  'mkfs',
  'dd if=/dev/zero'
];

// Automatically detected and blocked
```

### 2. Edit Count Limits
```typescript
// Maximum 50 edits per apply_edits call
if (edits.length > 50) {
  return { 
    result: '', 
    error: 'Too many edits. Use write_file for large changes.' 
  };
}
```

### 3. Search Loop Prevention
```typescript
// Detects repeated search patterns
if (lastSearchPattern === currentPattern) {
  return {
    result: '⚠️ You already searched for this pattern. READ the files instead.',
    error: 'SEARCH_LOOP_DETECTED'
  };
}
```

### 4. Plan-Only Loop Detection
```typescript
// Detects LLM describing plans instead of calling tools
if (consecutivePlans >= 3) {
  stateMachine.dispatch(AgentEvent.LOOP_DETECTED);
  // Forces intervention
}
```

### 5. Build-Fix Cycle Limits
```typescript
// Stops after 3 consecutive build failures
if (buildFailures >= 3) {
  stateMachine.dispatch(AgentEvent.MAX_FAILURES);
  // Requires manual intervention
}
```

---

## Performance Metrics

The state machine tracks:

- **Total Tool Calls**: Count of all tool invocations
- **Successful Tool Calls**: Count of successful executions
- **Failed Tool Calls**: Count of failed executions
- **Average Tool Duration**: Mean execution time in milliseconds
- **Total Iterations**: Number of LLM conversation turns

Access via:
```typescript
const metrics = stateMachine.context.metrics;
console.log(`Success rate: ${metrics.successfulToolCalls / metrics.totalToolCalls * 100}%`);
console.log(`Average tool duration: ${metrics.averageToolDurationMs}ms`);
```

---

## Debugging

### Get State Diagram
```typescript
console.log(stateMachine.getStateDiagram());
```

### Get Transition History
```typescript
const history = stateMachine.getLastTransitions(10);
history.forEach(h => {
  console.log(`${h.from} ──${h.event}──→ ${h.to}`);
});
```

### Check Current State
```typescript
console.log('State:', stateMachine.state);
console.log('Context:', stateMachine.context);
console.log('Is terminal:', stateMachine.isTerminal());
```

### Check Stuck Conditions
```typescript
if (stateMachine.isPlanLoopStuck()) {
  console.log('⚠️ Plan loop detected');
}

if (stateMachine.isBuildFixCycleStuck()) {
  console.log('⚠️ Build-fix cycle stuck');
}

if (stateMachine.isEditFailureStuck()) {
  console.log('⚠️ Edit failures excessive');
}
```

---

## Best Practices

### 1. Always Reset Between Tasks
```typescript
stateMachine.reset(); // Call before starting new conversation
```

### 2. Use State-Aware Tool Filtering
```typescript
const toolFilter = stateMachine.getToolFilter();
// Returns 'all', 'fix_only', or 'read_only' based on state
```

### 3. Record All Tool Calls
```typescript
stateMachine.recordToolCall(name, args, result, error, durationMs);
// Enables loop detection and metrics
```

### 4. Validate Before Execution
```typescript
const validation = stateMachine.validateConstraints(toolCalls);
if (!validation.passed) {
  // Reject plan, don't execute
}
```

### 5. Monitor State Changes
```typescript
// Emit state_change events for monitoring
yield { 
  type: 'state_change', 
  from: previousState, 
  to: currentState, 
  event: event 
};
```

---

## Architecture Benefits

1. **Predictability**: Clear state transitions prevent unexpected behavior
2. **Safety**: Constraint validation blocks dangerous operations
3. **Observability**: Full history and metrics for debugging
4. **Resilience**: Automatic detection and handling of loops/failures
5. **Optimization**: Intelligent tool sequencing for better performance
6. **User Control**: PAUSED state for confirmation of risky operations
