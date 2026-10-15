# Loop Detection Improvement Plan (A1–A3)

## Status: OPEN — blocked by read-limit on `AgentStateMachine.ts`

### Current behavior (verified)
- `detectLoop(toolName, args, iteration)` is the FSM API.
- Invoked from `AgentBridge.ts:~2112`, keyed on **normalized tool name + `JSON.stringify(normalizedArgs)`** — NOT on `(lastAction, lastTarget)`.
- Soft nudge path at `:2113–2120` injects "try a different approach" message.
- Hard escalation at `:2127` calls `stateMachine.dispatch(AgentEvent.LOOP_DETECTED)`.
- `search_files` gets a one-shot grace pass when `searchPatternCache.failedSearchCount === 1`.

### Transition-table gaps
- `SEARCH_LOOP` only has a `PLAN → FAILED` edge.
- `LOOP_DETECTED` is NOT wired from `VERIFY` → a detector firing in `VERIFY` would be an invalid transition.
- `MAX_ITERATIONS` edges exist from `PLAN`, `EXECUTE`, `VERIFY` → `FAILED`.

### Planned edits (A1–A3)
1. **A1** — Add `_loopKey: string | null` to `StateContext`; in the read/search path compute `key = \`${lastAction}:${lastTarget}\`` and call `detectLoop(lastAction, { target: lastTarget }, iteration)` **before** any read/search guard.
2. **A2** — On 2nd identical `(lastAction,lastTarget)`: `dispatch(AgentEvent.LOOP_DETECTED)` → forced `PLAN` replan (not just nudge).
3. **A3** — Hard counter: when same key fires a 3rd time, `dispatch(AgentEvent.MAX_ITERATIONS)` → `FAILED`, with explanatory terminal message.
4. Add `LOOP_DETECTED` edge from `VERIFY → FAILED` for completeness.

### Blocking inputs (need fresh reads)
- `AgentStateMachine.ts` ~370–470 (detectLoop body + `StateContext` def)
- `AgentBridge.ts` ~2085–2135 (call site + read/search guard ordering)

### Verify
- `cd vscode-app && npx tsc --noEmit`
