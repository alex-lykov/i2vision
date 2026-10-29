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

## 2026-10-29 — docs: task lifecycle & tag vocabulary
- Outcome: introduced `tasks/` tracker, code-tag vocabulary, and `sync:check`.
- Key decision: tasks-as-code + append-only journal; no external kanban required.
- Commit: pending
- Task: `tasks/README.md`
