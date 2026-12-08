---
id: T42
title: "list_directory flat mode renders directories with trailing /"
type: fix
status: pending         # pending | in-progress | blocked | done
priority: P2
progress: 0
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T42"
created: 2026-12-08
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

`list_directory` in flat mode (`recursive: false`) returns only "files" and omits directories, so the model cannot discover subdirectories (e.g. `vscode-app` at repo root) and wastes iterations re-checking. Directories should be rendered with a trailing `/` so they are visible.

## Plan

- [ ] In `vscode-app/src/agent/tools/builtin/FileTools.ts`, find the flat-mode listing code and add directory entries with a trailing `/` suffix
- [ ] Add/extend a unit test verifying flat listing shows directory names with trailing `/`

## Acceptance criteria

- [ ] AC1 — `list_directory` flat mode lists subdirectories (e.g. `vscode-app/`) with trailing `/`

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green (`tsc --noEmit`)
- [ ] `@task:T42` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T42)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated

## Log

### [2026-12-08] — Started
- created task file via `npm run task:new` (allocated T42)
