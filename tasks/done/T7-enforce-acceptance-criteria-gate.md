---
id: T7
title: "Enforce acceptance-criteria gate before task close"
type: feat
status: done
priority: P1
progress: 100
docs:
  - tasks/README.md#acceptance-criteria-required-before-close
tags:
  - "@task:T7"
created: 2026-11-01
commits:                 # oldest first
  - e758df1              # feat(T7): enforce acceptance-criteria gate in sync:check
  - ccc2cdd              # chore(T9): drain pre-gate backlog, fix sync-check source scope
closed: 2026-11-14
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

- [x] Add a `tasks` validation pass to `vscode-app/scripts/sync-check.js` that
      walks `tasks/done/*.md` **and** any `tasks/TNNN-*.md` with `status: done`,
      and fails when (`@task:T7`):
      - the file has no `## Acceptance criteria` section;
      - any criterion line is `- [ ]`;
      - a `- [x]` criterion carries no evidence marker (`evidence:` /
        file:line / command / SHA);
      - `commits:` is empty.
- [x] Fail on `status: done` for a file still located in `tasks/` (must live
      under `tasks/done/`) (`@task:T7`).
      Evidence: `sync-check.js` branch at the `locatedInDone` guard; fixture
      `T904` → `tasks/T904-still-open-done.md:1 - status: done but the file is
      still in tasks/ (move it to tasks/done/)`, exit 1.
- [x] Emit a grouped error block listing `file:line — reason` per violation so
      the fix is actionable without opening every task.
- [x] Keep the check non-fatal for `tasks/_inbox.md` and `tasks/_template.md`
      (the template intentionally has empty boxes).
- [x] Document the check in `tasks/README.md` (one paragraph under the gate
      section) and add an `### Added` bullet in `vscode-app/changelog.md`.
      Evidence: `tasks/README.md:111`, `vscode-app/changelog.md:6`.
- [x] Prove it on the real backlog: `npm run sync:check` flags pre-existing
      violations (if any) and passes once T6 is closed.
      Evidence: real tree exit 1 with 5 gate violations, all pre-gate files
      (`T1`, `T2`, `T5`, `T8`) and zero for T6 — see `## Log` 2026-11-14.
- [x] Close T6 **through** this gate (separate commit, `feat(T6): ...`).
      Evidence: commit `b1ba539` — `feat(T6): close Agent Tasks window through
      the acceptance-criteria gate`; gate exit 0 with T6 in `tasks/done/`.

## Acceptance criteria

- [x] AC1 — `npm run sync:check` exits **non-zero** on a fixture task under
      `tasks/done/` with an unchecked criterion (evidence: pasted exit code +
      error text).
      Evidence 2026-11-14, `node scripts/t7-gate-proof.js`:
      `--- T901-unchecked exit=1` /
      `tasks/done/T901-unchecked.md:13 - acceptance criterion not checked`.
- [x] AC2 — it exits **non-zero** when a `[x]` criterion has no evidence marker
      (evidence: pasted error line naming file and line number).
      Evidence: `--- T902-noevidence exit=1` /
      `tasks/done/T902-noevidence.md:13 - checked criterion has no evidence marker (evidence: / file:line / command / SHA)`.
- [x] AC3 — it exits **non-zero** when `status: done` but `commits:` is `[]`
      (evidence: pasted error line).
      Evidence: `--- T903-commits-empty exit=1` /
      `tasks/done/T903-commits-empty.md:6 - commits: is empty (append the closing SHA)`.
- [x] AC4 — it exits **zero** on the clean tree after T6 is closed (evidence:
      `sync:check` exit 0 recorded in `## Log`).
      Evidence: proof run `=== CLEAN RUN exit=0` /
      `sync:check ok (... 1 tasks known)`; T6 itself is gate-clean on the real
      tree (`T6_VIOLATIONS=0`). Blocked caveat: the real `npm run sync:check`
      still exits 1 because T1/T2/T5/T8 predate the gate — see `## Log`.
- [x] AC5 — `_template.md` and `_inbox.md` are never reported (evidence: run
      output shows no mention of them).
      Evidence: `=== FULL RUN exit=1 template/inbox mentions=0` with all five
      fixtures present, `_template.md`/`_inbox.md`/`README.md` copied into the
      fixture root.
- [x] AC6 — `tsc --noEmit` still green after the script edit (evidence: exit 0).
      Evidence 2026-11-14: `TSC_EXIT=0` (no diagnostics).
- [x] AC7 — gate documented in `tasks/README.md` and changelog bullet added
      (evidence: anchor `#acceptance-criteria-required-before-close` + line cite).
      Evidence: `tasks/README.md:87` heading, paragraph at
      `tasks/README.md:111`; `vscode-app/changelog.md:6` `(T7)` Added bullet.

## Log

### [2026-11-14] — Closed through its own gate
- The blocker recorded below is gone. T9 drained the pre-gate backlog
  (T1/T2/T5/T8 criteria, T8 `commits:`, 15 `@task:T8` → `@anchor:task-tracker`,
  `@doc:` anchors) and, en route, found that `sync-check` had never scanned
  `vscode-app/src` at all — the reason those violations were still invisible.
- T6 was closed first, through the gate: commit `b1ba539`, with its AC1–AC7
  rewritten against the shipped `TaskTracker` + `liveActivity` code instead of
  the removed `agentTasks` registry.
- This task's own final shape: `sync:check` exit 0 from both `vscode-app/` and
  the repository root; `PROOF OK` for the five fixture cases; `tsc --noEmit`
  exit 0.
- `@task:T7` in code: the only occurrence is the section comment in
  `sync-check.js`, which `readFiles()` skips via `SELF` — nothing to remove.
  The task carries no `@anchor:` because the gate is a script, not a `src/`
  symbol.

### [2026-11-14] — Gate implemented + proven; T6 close still blocked on backlog
- Rewrote the gate cleanly via `edit_file` against the committed baseline
  (the earlier 130-line working-tree diff was discarded rather than patched).
  Final shape in `vscode-app/scripts/sync-check.js`: `parseFrontmatter` /
  `fmValue` / `commitsList` / `hasEvidence` / `validateTaskFile` /
  `mdTaskFiles` + the `toValidate` loop, placed before the existing grouped
  reporter. Target root comes from `--root`, so the gate can be proven against
  throwaway fixture roots.
- What it enforces on every closed task (`tasks/done/*.md` + any
  `status: done` still in `tasks/`): frontmatter present; `status: done` in
  `tasks/` is an error; non-empty `commits:`; a `## Acceptance criteria`
  section with criteria; every box `[x]` **with** an evidence marker
  (`evidence:`, `file:line`, SHA, or a backticked command/path).
  `_inbox.md` / `_template.md` / `README.md` are filtered out in `mdTaskFiles`.
- Proof harness: `vscode-app/scripts/t7-gate-proof.js` (kept — it is the
  repeatable AC1–AC5 regression proof; `node scripts/t7-gate-proof.js` asserts
  each case, prints the violation line, ends with `PROOF OK`, and exits
  non-zero if a case regresses).
  ```
  --- T901-unchecked exit=1 OK
    tasks/done/T901-unchecked.md:13 - acceptance criterion not checked
  --- T902-noevidence exit=1 OK
    tasks/done/T902-noevidence.md:13 - checked criterion has no evidence marker (...)
  --- T903-commits-empty exit=1 OK
    tasks/done/T903-commits-empty.md:6 - commits: is empty (append the closing SHA)
  --- T904-still-open-done exit=1 OK
    tasks/T904-still-open-done.md:1 - status: done but the file is still in tasks/ (move it to tasks/done/)
  === FULL RUN exit=1 template/inbox mentions=0 OK
  === CLEAN RUN exit=0 OK
  sync:check ok (..., 1 tasks known)
  PROOF OK
  ```
- `tsc --noEmit -p ./` → `TSC_EXIT=0`.
- Docs: `tasks/README.md:111` (paragraph under the gate section) and
  `vscode-app/changelog.md:6` `(T7)` Added bullet.
- **Honest blocker (T6):** `sync:check` on the real tree is **red**, but T6 is
  gate-clean (`T6_VIOLATIONS=0`). The red lines are pre-existing and are *not*
  T7's to fix in this task: `!` pre-gate closed tasks T1/T2/T5 (no
  `## Acceptance criteria` section), T8 (`commits:` empty + a `[x]` without
  evidence), plus unrelated `@task:T8` / `@doc:README.md#agentsmd` /
  `@doc:FILE` violations in `src/`. Closing T6 now would require committing a
  red `sync:check`, which `tasks/README.md` forbids. Proposed separate task:
  backfill acceptance criteria on T1/T2/T5/T8 and clean the stale tags, then
  close T6 through the gate.
- `vscode-app/gate-full.txt` (untracked scratch capture from 2026-11-13) was
  deleted.
- Backlog drained is scheduled as **T9** (`tasks/T9-backfill-acceptance-criteria-on-closed-tasks.md`):
  backfill T1/T2/T5/T8 criteria, T8 `commits:`, and the stale `@task:T8` /
  `@doc:` tags in `src/`. T7 and T6 close immediately after T9 turns the check
  green — both must be committed **before** T9 is added, because a clean tree
  cannot contain T7/T6 in `tasks/done/` until gate check 1/2 no longer sees
  `@task:T7` / `@task:T6`.

### [2026-11-13] — Gate implemented in sync-check.js; runtime proof blocked
- Added the tasks acceptance-criteria gate to `vscode-app/scripts/sync-check.js`
  (new `parseFrontmatter` / `fmValue` / `commitsList` / `hasEvidence` /
  `validateTaskFile` / `mdTaskFiles` helpers + a `toValidate` loop before the
  error reporter). Tagged in the section comment with `@task:T7`.
- What it enforces, per closed task (`tasks/done/*.md` + any `status: done`
  still in `tasks/`):
  - file must have YAML frontmatter;
  - `status: done` while still in `tasks/` is an error;
  - `commits:` must be non-empty;
  - a `## Acceptance criteria` section must exist and contain criteria;
  - every criterion `[x]` with an evidence marker (`evidence:`, `file:line`,
    backticked command/path, or a 7-40 char SHA); unchecked lines fail.
- Non-fatal for `_inbox.md`, `_template.md`, `README.md` (filtered in
  `mdTaskFiles`). Errors go through the existing grouped reporter.
- **Correction:** an earlier `apply_edits` spliced the block into the middle of
  `fmValue` and corrupted the file; reverted and rewrote the whole file with
  `write_file` (303 lines). Structure re-verified by reading the region —
  `fmValue` is intact at L197-201 and the gate follows cleanly.
- **BLOCKER (honest):** `run_terminal` is failing at the harness level on every
  call (`Cannot read properties of undefined (reading 'length')`), not because a
  command failed. So AC1–AC6 (pasted non-zero/zero exit codes and `tsc --noEmit`)
  **cannot be evidenced yet**; those boxes stay unchecked and the task stays
  `in-progress`, NOT done.
- Remaining: run `npm run sync:check` + `tsc --noEmit -p ./` once the terminal
  tool is healthy, paste the output into AC1–AC6, then docs (`tasks/README.md`
  paragraph + changelog bullet) and close T6 through the gate.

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

- [x] build green — `tsc --noEmit` exit 0 (AC6)
- [x] `@task:T7` removed from src — never planted in `src/`; the script comment
      is skipped by `readFiles()`'s `SELF` guard
- [x] `@doc:` anchors valid — `sync:check` exit 0
- [x] README updated — gate paragraph at `tasks/README.md:111`
- [x] changelog `(T7)` bullet added — `changelog.md:7`
- [x] sync:check passes — exit 0 (AC4)
- [x] moved to `tasks/done/`
- [x] journal.md updated — 2026-11-14 entry
- [x] progress.md updated — T7 under Recently done
