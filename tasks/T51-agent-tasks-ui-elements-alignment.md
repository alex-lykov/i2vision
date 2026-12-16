---
id: T51
title: "Agent Tasks UI — align task item elements and close gaps with tasks feature"
type: feat
status: in-progress
priority: P2
progress: 15
docs:
  - vscode-app/changelog.md#unreleased
tags:
  - "@task:T51"
created: 2026-12-16
commits: []
## Goal

The Agent Tasks panel currently renders a task item as a `title + status badge` header with raw detail text, an unstyled meta row and a loose button row. Elements do not align with the task model used by the tracker (`tasks/`): type, priority, progress bar, docs links and acceptance criteria are all missing, and the header/title/badge/status/meta/tools rows have inconsistent spacing.

Make each task item a coherent, aligned card that reflects the underlying task feature: consistent header (title, type/priority chips, status badge), a real progress bar when `progress` is present, structured meta row (id, tool, started), detail line, and a right-aligned tools row.

## Plan
- [ ] Add CSS for aligned task-item layout: header grid, chips, progress bar, detail divider.
- [ ] Update `renderAgentTasks` template to emit progress bar, type/priority chips, structured meta, detail, tools row.
- [ ] Wire type/priority fields through `tasks_list` payload if available.
- [ ] Update README/changelog `[Unreleased]`.

## Log
### [2026-12-16] — Started
- analysed `vscode-app/resources/agent-tab.html` Agent Tasks panel (CSS ~L286–L307, render ~L1250–L1280).
- identified gaps: no progress bar, no type/priority chips, inconsistent header alignment, raw `<span>` meta row, missing detail styling hooks.
- planned: align item elements + close gaps with task model.

## Definition of Done
See `tasks/README.md#definition-of-done`.
- [ ] build green
- [ ] `@task:T51` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T51)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
