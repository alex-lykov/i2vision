# Progress

Dashboard of active and recently closed tasks. Update at every task
close (see `tasks/README.md#definition-of-done`).

## Active

| ID | Title | Status | Progress | Docs |
|----|-------|--------|----------|------|
| T7 | Enforce acceptance-criteria gate before task close | pending | 0% | tasks/T7-enforce-acceptance-criteria-gate.md |
| T6 | Design & implement Agent Tasks window with live registry | verifying | 90% | tasks/T6-design-implement-agent-tasks-window-with-live-registry.md |
| T4 | Fix stale AGENTS.md context reload on new session | blocked | 95% | tasks/T4-fix-stale-agents-md-context-reload-on-new-session.md |

> **Dependency:** T6 is code-complete but held in `verifying` on purpose — it must
> be closed *through* the T7 acceptance-criteria gate, not by hand. T7 unblocks it.
>
> **T4 is `blocked` (2026-11-13):** the cache-invalidation fix is code-complete and
> `tsc` was green, but closing it needs a manual real-extension-host check (fresh
> session picks up edited `AGENTS.md` / `.i2vision/goal.md`, including with a
> `'Null'` session manager) that no agent can perform. It is waiting on a person,
> not on code — hence `blocked`, not `in-progress`.
>
> **Housekeeping (2026-11-01):** `tasks/T3-*.md` removed — it was an untouched
> `_template.md` skeleton that duplicated T4. No work was lost.

## Recently done

| ID | Title | Closed | Task file |
|----|-------|--------|-----------|
| T5 | Fix blank SVG icon in agent tab | 2026-10-31 | tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md |
| T2 | Task creation triage gate and scripted IDs | 2026-10-29 | tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md |
| T1 | sync-check root resolution | 2026-10-29 | tasks/done/T1-sync-check-root-resolution.md |

## Timeline

```mermaid
gantt
    title Task timeline
    dateFormat  YYYY-MM-DD
    section Done
    T1 sync-check root :done, 2026-10-29, 1d
    T2 triage gate     :done, 2026-10-29, 1d
    T5 icons           :done, 2026-10-31, 1d
    section Now
    T4 context reload  :crit, 2026-10-29, 1d
    T6 agent tasks     :active, 2026-11-01, 3d
    T7 acceptance gate :active, 2026-11-01, 2d
```
