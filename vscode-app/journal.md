# Project journal

Append-only history. Newest entries at the top. Never rewrite past entries
(use `git revert` if a record is wrong, don't edit it).

Format:

```
## YYYY-MM-DD — TNNN: short title
- Outcome: ...
- Key decision: ...
- Commit: <sha>
- Task: tasks/done/TNNN-slug.md
```

---

<!-- new entries below this line, newest first -->

## 2026-10-29 — T2: task creation — triage gate and scripted ids
- Outcome: tasks are no longer hand-copied. `_inbox.md` captures candidates; `npm run task:new -- "title" --type ...` allocates `max(TNNN)+1` across `tasks/` + `tasks/done/` and scaffolds the file.
- Key decision: not every question is a task — promote only when it spans more than one turn **and** yields an artifact. Analysis work uses `type: spike`, whose DoD is a written `## Outcome` plus a link to where the decision landed durably; a spike whose answer lives only in its own file is not done.
- Commit: 45ac754
- Task: tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md

## 2026-10-29 — docs: task lifecycle & tag vocabulary
- Outcome: introduced `tasks/` tracker, code-tag vocabulary, and `sync:check`.
- Key decision: tasks-as-code + append-only journal; no external kanban required.
- Commit: pending
- Task: `tasks/README.md`
