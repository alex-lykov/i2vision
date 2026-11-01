# Progress

Dashboard of active and recently closed tasks. Update at every task
close (see `tasks/README.md#definition-of-done`).

## Active

| ID | Title | Status | Progress | Docs |
|----|-------|--------|----------|------|
| T6 | Design & implement Agent Tasks window with live registry | verifying | 80% | tasks/T6-design-implement-agent-tasks-window-with-live-registry.md |

## Recently done

| ID | Title | Closed | Task file |
|----|-------|--------|-----------|
| T5 | Fix blank SVG icon in agent tab | 2026-10-31 | tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md |

## Timeline

```mermaid
gantt
    title Task timeline
    dateFormat  YYYY-MM-DD
    section Now
    scaffolding        :done, 2026-10-29, 1d
    T5 icons           :done, 2026-10-31, 1d
    T6 agent tasks     :active, 2026-11-01, 3d
```
