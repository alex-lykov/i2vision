# Loop Detection Improvement Plan (A1–A3)

## Status: BLOCKED — ACTION-ONLY mode + encoding garble (2026-10-15)

### Completed (unblocked prior work)
- **Read-limit fix** committed `cad4304`: consecutive same-slice guard
  (`MAX_CONSECUTIVE_SAME_READS=3`) + lifetime cap raised to 20 + edit/mtime resets.

### Confirmed facts about current detector
- `detectLoop(...)` lives in `vscode-app/src/agent/AgentStateMachine.ts`, ~L1540–1600.
- File length: 1603 lines (class closes L1603).
- Already normalizes tool names via `toLowerCase().replace(/[_-]/g,'')` (L1561).
- Has a polling-tool exemption that returns `false` (L1552–1564):
  - pollingTools include run_terminal, git_diff, git_status, git_log, git_branch.
- Called from `AgentBridge.ts:~2112` keyed on tool name + JSON args signature.

### Exact anchors recovered (safe to edit against)
```
L1557:      'git_log',
L1558:      'git_branch',
L1559:    ];
L1560:
L1561:    const normalizedToolName = toolName.toLowerCase().replace(/[_-]/g, '');
L1562:    if (pollingTools.some(t => t.toLowerCase().replace(/[_-]/g, '') === normalizedToolName)) {
L1563:      return false; // Don't flag polling as loops
L1564:    }
```

### STILL NEEDED to safely apply A1–A3
1. Full `detectLoop` signature + body (L1540–1600) — byte-exact, UTF-8.
2. `AgentBridge.ts` read/search guard + `detectLoop` call site (~L2085–2135).

### Tooling bugs found (must fix to unblock future work)
- **`search_files` regex**: patterns with `(` throw `Invalid regular expression: ... Unterminated group`.
  → Search layer must escape the pattern or use literal matching.
- **Terminal encoding**: PowerShell output returns OEM-codepage mojibake for UTF-8 source.
  → Use `node -e` with explicit `readFileSync(...,'utf8')`, or set `chcp 65001`.

### Planned edits (A1–A3) — unchanged
1. A1: key detector on `(lastAction, lastTarget)`; move call BEFORE read/search guard.
2. A2: 2nd identical hit → `dispatch(LOOP_DETECTED)` → force `PLAN` replan.
3. A3: 3rd identical hit → `dispatch(MAX_ITERATIONS)` → `FAILED`.
4. Add `LOOP_DETECTED` edge `VERIFY → FAILED` for transition-table completeness.

### Verify
`cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./`
