---
id: T9
title: "Backfill acceptance criteria on pre-gate closed tasks and clear stale tags"
type: chore
status: done
priority: P1
progress: 100
docs:
  - README.md#acceptance-criteria-required-before-close
  - changelog.md#unreleased
tags:
  - "@task:T9"
created: 2026-11-14
commits:
  - ccc2cdd              # chore(T9): drain pre-gate backlog, fix sync-check source scope
closed: 2026-11-14
---

## Goal

The gate added by T7 (`vscode-app/scripts/sync-check.js`, rules in
`tasks/README.md#acceptance-criteria-required-before-close`) is enforced, but the
real tree still fails it on files closed *before* it existed. Because of that,
T6 — which is itself gate-clean — cannot be closed without committing a red
`sync:check`, so T6 and T7 are both held open. This task drains the backlog the
gate exposed so `npm run sync:check` exits 0 and both can close through it.

Current failures (`node vscode-app/scripts/sync-check.js`, 2026-11-14, exit 1):

```
tasks/done/T1-sync-check-root-resolution.md:1 - missing "## Acceptance criteria" section
tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md:1 - missing "## Acceptance criteria" section
tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md:1 - missing "## Acceptance criteria" section
tasks/done/T8-agent-task-tracking-architecture.md:1 - commits: is empty (append the closing SHA)
tasks/done/T8-agent-task-tracking-architecture.md:96 - checked criterion has no evidence marker (...)
vscode-app/src/agent/AgentTabManager.ts: @task:T8 - task is already done (x13)
vscode-app/src/agent/TaskTracker.ts: @task:T8 - task is already done (x2)
vscode-app/src/extension.ts: @doc:README.md#agentsmd - heading not found (x2)
vscode-app/src/providers/AgentsMdGenerator.ts: @doc:README.md#agentsmd - heading not found
vscode-app/src/providers/AgentsMdGenerator.ts: @doc:FILE - file not found
vscode-app/src/providers/AgentsMdGenerator.ts: @doc:README.md#tool-calling - heading not found
```

## Plan

- [x] T1: add a `## Acceptance criteria` section with the outcomes it actually
      delivered (`.git`-first root resolution, code-only scan, self-exclusion),
      each with `evidence:` (`@task:T9`).
- [x] T2: same for the triage gate + scripted id allocation.
- [x] T5: same for the blank-SVG fix (the three causes are enumerated in
      `changelog.md`; cite the `svg.agent-icon` rule and the `xmlns` change).
- [x] T8: append the closing SHA to `commits:` and give line 96's `[x]` an
      evidence marker.
- [x] Replace the 15 `@task:T8` tags in `src/agent/` with `@anchor:` names (or
      delete them) — T8 is done, so carried tags are an error.
- [x] Fix the 5 `@doc:` violations: retarget `README.md#agentsmd` and
      `README.md#tool-calling` to real headings, and remove the literal
      `@doc:FILE` placeholder in `AgentsMdGenerator.ts`.
- [x] `node vscode-app/scripts/sync-check.js` exits 0.
- [x] Then close T6 and T7 through the gate (separate commits).
      Evidence: T6 → `b1ba539`; T7 closed in this same commit after the gate
      went green.

## Acceptance criteria

- [x] AC1 — `node vscode-app/scripts/sync-check.js` exits 0 with no
      `tasks/done/` violations.
      Evidence 2026-11-14: `sync:check ok (root=D:\proj\AI\i2-vision,
      src=D:\proj\AI\i2-vision\vscode-app\src, 8 tasks known)`, exit 0.
- [x] AC2 — no source file carries `@task:T8`.
      Evidence: `src/agent/AgentTabManager.ts` + `src/agent/TaskTracker.ts`
      now use `@anchor:task-tracker` (15 tags converted).
- [x] AC3 — every `@doc:` anchor in `src/` resolves to a real heading.
      Evidence: the check's `@doc:` pass is silent; `## AGENTS.md` added at
      `README.md:136`, `@doc:FILE` placeholder replaced with
      `@doc:<file>#<anchor>`.
- [x] AC4 — T6 and T7 are moved to `tasks/done/` and the check stays green.
      Evidence 2026-11-14: T6 → `tasks/done/` in `b1ba539`, T7 → `tasks/done/`
      in this commit; `sync:check ok (..., 8 tasks known)`, exit 0 with both
      present.

## Log

### [2026-11-14] — Closed through the gate
- T6 closed in `b1ba539` (after its ACs were reconciled with the shipped
  code), T7 closed in the same commit as this task.
- Final verification: `sync:check`, exit 0 from `vscode-app/` and from the
  repo root; `PROOF OK`; `tsc --noEmit` exit 0.
- Review corrections made before closing: T8's `AgentTabManager.ts:881`
  evidence cite pointed at a comment line; the real range is `:879-881`.
  The root-cause wording above was also corrected — the npm path did scan
  `vscode-app/src`, it was the repo-root invocation that scanned
  `<repo>/src`.

### [2026-11-14] — Backlog drained; `sync:check` green
- Found a second defect while proving the cleanup: `sync-check.js` never
  scanned `vscode-app/src`. `SRC` fell back to `<repo root>/src` whenever the
  script ran from the repo root (it only worked from `vscode-app/`, where
  `nearestRoot()` returned the repo root *and* `<repo>/src` still did not
  exist), so both `npm run sync:check` (from `vscode-app/`) and
  `node vscode-app/scripts/sync-check.js` (from the repo root) scanned
  `<repo>/src`, which does not exist — every `@task:`/`@doc:` violation in
  `vscode-app/src` was invisible. That is why T8's carried tags and the
  `@doc:README.md#agentsmd` lines only surfaced once T7's gate ran. Fixes:
  - `SRC` now defaults to `path.resolve(__dirname, '..', 'src')` — the
    subproject that owns the script — and only falls back to `<root>` when that
    does not exist. Explicit `--src` / `SYNC_SRC` still wins.
  - `@doc:` targets are resolved against **both** `<root>` and that subproject,
    with the heading sets unioned, so `README.md#agent-tasks` finds
    `vscode-app/README.md`.
  - `<FILE>`-style placeholders (e.g. `@doc:<file>#<anchor>` in generated
    AGENTS.md guidance) are skipped instead of reported as missing files.
- Converted 15 `@task:T8` tags to `@anchor:task-tracker`
  (`AgentTabManager.ts` ×13, `TaskTracker.ts` ×2).
- `@doc:` fixes: new `## AGENTS.md` section in `vscode-app/README.md:136`
  (the anchor `#agentsmd` now exists; `#tool-calling` already did, it was just
  being looked up in the wrong file), and the prose placeholder
  `@doc:FILE#anchor` replaced with `@doc:<file>#<anchor>` in
  `AgentsMdGenerator.ts:76`.
- Backfilled `## Acceptance criteria` with line-cited evidence for T1, T2, T5
  and T8; T5 `commits:` filled with its real SHAs (`b3b465d`, `d13f2e1`), T8
  with `7c1cbc8`.
- `t7-gate-proof.js` now passes an explicit `--src <fixture>/src`, since the
  new default would otherwise make the fixture scan the real tree. `PROOF OK`
  for all five cases.
- Result: `sync:check ok (..., 8 tasks known)`, exit 0; `tsc --noEmit` exit 0.
- Remaining: T6 + T7 moved to `tasks/done/` through the gate.

### [2026-11-14] — Created
- spawned from T7: the gate works and is proven, but flipping T6 to done would
  land a red `sync:check`, which `tasks/README.md#definition-of-done` forbids.
- T7's own gate violations: 0. T6's: 0. Everything left is pre-gate debt.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `tsc --noEmit` exit 0
- [x] `@task:T9` removed from src — never planted; the fix lives in `scripts/`
- [x] `@doc:` anchors valid — `sync:check` exit 0
- [x] README updated — `## AGENTS.md` added; `sync-check.js` header corrected
- [x] changelog `(T9)` bullet added — `changelog.md:6`
- [x] sync:check passes — exit 0 (AC1)
- [x] moved to `tasks/done/`
- [x] journal.md updated — 2026-11-14 entry
- [x] progress.md updated — T9 under Recently done
