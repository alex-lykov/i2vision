# Agent Session Loop — Fix Plan

Status: planned
Scope: `vscode-app/src/agent/AgentBridge.ts`, `AgentBridge.LLMAdapter.ts`, `AgentTabManager.ts`

## Problem

A `task=debug` session entered an infinite recovery loop until the 3-strike
misbehavior hard stop terminated it. Observed cycle (log 2026-10-09 08:59–09:03):

1. Model explores (read/search) → `HARD STOP: N consecutive explorations - forcing action mode`
2. Filter becomes `action_only` (6 tools, NO reads) → model tries a read →
   `TOOL FILTER BLOCKED` → error → forces action mode again
3. Model emits a prose plan → `DeepSeek misbehavior detected — resetting proxy
   session and rebuilding clean context`
4. Reset → `Rebuilt messages: 1 items`, `state=COMPLETE`, `stateGuidance=none`
5. GOTO 1

## Root defects

| #  | Defect | Log evidence |
|----|--------|--------------|
| D1 | Reset parks state at terminal `COMPLETE`; no phase guidance on the rebuilt turn. | every rebuild: `state=COMPLETE`, `stateGuidance=none` |
| D2 | Reset rebuilds to 1 message, discarding all progress → model repeats the identical search. | `Rebuilt messages: 1 items (system + original user task)` ×5 |
| D3 | Rebuild drops `state-guidance` (and, on the first-message rebuild, `project-context`). | `injectedParts=[]` then `[…,project-context]` with `stateGuidance=none` |
| D4 | `action_only` deadlocks read-heavy `task=debug`: reads are blocked but needed to find the bug. | `TOOL FILTER BLOCKED: search_files not in action_only set` |
| D5 | Forced ACTION transition is not persisted — overwritten by the next rebuild. | `Forced transition to ACTION state` → next `prepareMessages` still `state=COMPLETE` |
| D6 | Broken role alternation — nudge appended as a second consecutive `user` message. | `current roles = user,user` ×3 |
| D7 | Misbehavior detector false-positives on ordinary planning prose. | `text response contains plan/tool-like patterns` |

## Fix steps (ordered by leverage)

### Step 1 — Preserve progress across reset (D2)
In the misbehavior reset path, rebuild to `system + original task + compact action summary`
(e.g. "read X; apply_edits done; git_commit done") instead of `1 items`.
Keep the last N successful tool calls + their one-line results.

### Step 2 — Re-inject guidance on rebuild (D3)
On every rebuild, repopulate `injectedParts` with the full set
`[core-rules, tool-rules, tool-protocol, project-context, state-guidance]`
and compute `stateGuidance` for the current state. Never leave `stateGuidance=none`
unless the state is terminal AND the task truly finished.

### Step 3 — Stop parking in `COMPLETE` (D1)
Reset target must be `ACTION` (or `VERIFY` if a write just succeeded).
Make `COMPLETE` terminal-only: no non-terminal code path may set `state=COMPLETE`.

### Step 4 — Persist forced ACTION (D5)
Store the forced transition in durable session state so the next `prepareMessages`
honors it; do not let the rebuild overwrite it.

### Step 5 — Allow reads for debug/explore (D4)
`action_only` must keep read tools available when `task=debug` or `task=explore`.
Alternatively: only engage `action_only` after ≥1 successful read in the session.

### Step 6 — Fix nudge role alternation (D6)
Merge the nudge into the existing `user` message, or inject it as a `system` message.
Never emit two consecutive `user` roles.

### Step 7 — Narrow the misbehavior regex (D7)
Only flag responses that contain actual DSML/`"name":`/`tool_calls` patterns,
not generic planning prose. Require ≥1 concrete tool-call signature.

## Regression tests to add

- `search_files({"arguments":"{\"pattern\":\"x\"}"})` → clean `INVALID_ARGS`, no `TypeError`.
- Misbehavior reset preserves prior successful actions in the rebuilt context.
- Rebuild emits the full `injectedParts` set including `state-guidance`.
- `task=debug` + forced action mode → read tools remain available.
- No `user,user` adjacency in any `prepareMessages` output.
- Misbehavior detector does not fire on a prose planning response that contains no DSML.

## Files

- `vscode-app/src/agent/AgentBridge.ts` — reset/rebuild, force-action guard, nudge injector, misbehavior detector, state transitions.
- `vscode-app/src/agent/AgentBridge.LLMAdapter.ts` — `injectedParts` / `stateGuidance` re-injection on rebuild.
- `vscode-app/src/agent/AgentTabManager.ts` — error serialization guards.
