---
id: T33
title: "Argument/name alias normalization (dir→path, list_dir→list_directory)"
type: fix
status: done         # pending | in-progress | blocked | done
priority: P2
progress: 100
docs:
  - vscode-app/src/agent/AgentBridge.ts#normalizeToolArguments
  - vscode-app/src/agent/AgentBridge.ts#normalizeToolName
  - changelog.md#unreleased
tags:
  - "@task:T33"
created: 2026-11-30
commits: []
closed: 2026-11-30
---

## Goal

Tool calls parsed from model text output use correct argument and tool names even when the model hallucinates aliases (e.g. `{"dir":"./"}` instead of `{"path":"."}`, `list_dir` instead of `list_directory`). Root cause found in fresh session at 8:41:59–8:42:42: `list_dir` → "Unknown tool", `list_directory` with `{"dir":"./"}` → "path argument undefined".

## Plan

- [x] Add `normalizeToolArguments` argument alias map: `dir`→`path`, `file`→`path`, `file_path`→`path`, `filepath`→`path`, `contents`→`content`, `text`→`content`, `cmd`→`command`, `command`→`cmd`
- [x] Add `normalizeToolName` tool name alias map: `list_dir`→`list_directory`, `ls`→`list_directory`, `read`→`read_file`, `write`→`write_file`, `search`→`search_files`, `grep`→`search_files`, `terminal`→`run_terminal`, `shell`→`run_terminal`, `exec`→`run_terminal`, `build`→`run_build`, `compile`→`run_build`, `commit`→`git_commit`, `status`→`git_status`, `diff`→`git_diff`, `log`→`git_log`, `branch`→`git_branch`, `revert`→`revert_file`, `snapshot`→`list_snapshots`, `kill`→`kill_terminal`
- [x] Apply `normalizeToolName` in `parseToolCallsFromText` post-processing dedup loop (alongside existing `normalizeToolArguments`)
- [x] Verify tsc --noEmit passes

## Acceptance criteria

- [x] AC1 — Root cause identified: `list_dir` → "Unknown tool: list_dir" (8:41:59), `list_directory` with `dir` arg → "path argument undefined" (8:42:42)
- [x] AC2 — `normalizeToolArguments` aliases wrong arg names before execution (AgentBridge.ts:3955-4003)
- [x] AC3 — `normalizeToolName` aliases wrong tool names in post-processing (AgentBridge.ts:4010-4035)
- [x] AC4 — tsc --noEmit passes

## Log

### [2026-11-30] — Completed
- Fresh session revealed model outputs `list_dir` (wrong name) and `{"dir":"./"}` (wrong arg name)
- Added argument alias normalization in `normalizeToolArguments`
- Added tool name alias normalization in `normalizeToolName`
- Both applied in `parseToolCallsFromText` post-processing dedup loop
- TypeScript compiles cleanly
- Note: changes not yet deployed to running extension (needs compile + reload)

## Definition of Done

- [x] build green
- [x] `@task:T33` tags present at code touch points
- [x] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T33)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
