---
id: T7
title: "Enforce acceptance-criteria gate before task close"
type: feat
status: pending         # pending | in-progress | blocked | done
priority: P1
progress: 0
docs:
  - tasks/README.md#acceptance-criteria-required-before-close
tags:
  - "@task:T7"
created: 2026-11-01
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

Make the rules in `tasks/README.md#acceptance-criteria-required-before-close`
**executable** instead of aspirational. Today a task can be flipped to
`status: done` (and `git mv`-ed to `tasks/done/`) while its
`## Acceptance criteria` boxes are unchecked, un-evidenced, or while `commits:` is
empty. This task adds a machine check that refuses that state, so the gate is
enforced by tooling rather than by reviewer memory.

This is the task T6 is waiting on: T6 is complete but deliberately held in
`verifying` because it must be closed *through* the gate that it exposed.

## Plan

- [ ] Add a `tasks` validation pass to `vscode-app/scripts/sync-check.js` that
      walks `tasks/done/*.md` **and** any `tasks/TNNN-*.md` with `status: done`,
      and fails when (`@task:T7`):
      - the file has no `## Acceptance criteria` section;
      - any criterion line is `- [ ]`;
      - a `- [x]` criterion carries no evidence marker (`evidence:` /
        file:line / command / SHA);
      - `commits:` is empty.
- [ ] Fail on `status: done` for a file still located in `tasks/` (must live
      under `tasks/done/`) (`@task:T7`).
- [ ] Emit a grouped error block listing `file:line — reason` per violation so
      the fix is actionable without opening every task.
- [ ] Keep the check non-fatal for `tasks/_inbox.md` and `tasks/_template.md`
      (the template intentionally has empty boxes).
- [ ] Document the check in `tasks/README.md` (one paragraph under the gate
      section) and add an `### Added` bullet in `vscode-app/changelog.md`.
- [ ] Prove it on the real backlog: `npm run sync:check` flags pre-existing
      violations (if any) and passes once T6 is closed.
- [ ] Close T6 **through** this gate (separate commit, `feat(T6): ...`).

## Acceptance criteria

- [ ] AC1 — `npm run sync:check` exits **non-zero** on a fixture task under
      `tasks/done/` with an unchecked criterion (evidence: pasted exit code +
      error text).
- [ ] AC2 — it exits **non-zero** when a `[x]` criterion has no evidence marker
      (evidence: pasted error line naming file and line number).
- [ ] AC3 — it exits **non-zero** when `status: done` but `commits:` is `[]`
      (evidence: pasted error line).
- [ ] AC4 — it exits **zero** on the clean tree after T6 is closed (evidence:
      `sync:check` exit 0 recorded in `## Log`).
- [ ] AC5 — `_template.md` and `_inbox.md` are never reported (evidence: run
      output shows no mention of them).
- [ ] AC6 — `tsc --noEmit` still green after the script edit (evidence: exit 0).
- [ ] AC7 — gate documented in `tasks/README.md` and changelog bullet added
      (evidence: anchor `#acceptance-criteria-required-before-close` + line cite).

## Log

### [2026-11-13] — Confirmed as critical path (still `pending`, 0%)
- Backlog reanalysis: T7 is the only keystone item. T6 is feature-complete and
  held in `verifying` **solely** because it must be closed through this gate;
  T4 is now `blocked` on a human check, not on code. Closing T7 drains T6 and
  leaves only T4's manual verification outstanding.
- No code written yet — the plan above is unchanged and remains the intended
  scope (`vscode-app/scripts/sync-check.js` tasks pass + `tasks/README.md` note
  + changelog bullet).
- Next action for whoever picks it up: implement the validation pass first, then
  prove AC1–AC3 on throwaway fixtures under `tasks/done/` before touching T6.

### [2026-11-01] — Created
- scaffolded to unblock T6: T6 is complete but must be closed through this gate.
- scope fixed to the rules already written in `tasks/README.md` L87–109; this
  task only makes them executable, it does not invent new policy.
- bookkeeping: `tasks/T3-*.md` was an untouched `_template.md` skeleton that
  duplicated T4 (which supersedes it at 95%); flagged for removal.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T7` removed from src (or converted to `@anchor:`)
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T7)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
