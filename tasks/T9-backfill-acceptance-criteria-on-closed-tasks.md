---
id: T9
title: "Backfill acceptance criteria on pre-gate closed tasks and clear stale tags"
type: chore
status: pending         # pending | in-progress | blocked | done
priority: P1
progress: 0
docs:
  - README.md#acceptance-criteria-required-before-close
  - changelog.md#unreleased
tags:
  - "@task:T9"
created: 2026-11-14
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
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

- [ ] T1: add a `## Acceptance criteria` section with the outcomes it actually
      delivered (`.git`-first root resolution, code-only scan, self-exclusion),
      each with `evidence:` (`@task:T9`).
- [ ] T2: same for the triage gate + scripted id allocation.
- [ ] T5: same for the blank-SVG fix (the three causes are enumerated in
      `changelog.md`; cite the `svg.agent-icon` rule and the `xmlns` change).
- [ ] T8: append the closing SHA to `commits:` and give line 96's `[x]` an
      evidence marker.
- [ ] Replace the 15 `@task:T8` tags in `src/agent/` with `@anchor:` names (or
      delete them) — T8 is done, so carried tags are an error.
- [ ] Fix the 5 `@doc:` violations: retarget `README.md#agentsmd` and
      `README.md#tool-calling` to real headings, and remove the literal
      `@doc:FILE` placeholder in `AgentsMdGenerator.ts`.
- [ ] `node vscode-app/scripts/sync-check.js` exits 0.
- [ ] Then close T6 and T7 through the gate (separate commits).

## Acceptance criteria

- [ ] AC1 — `node vscode-app/scripts/sync-check.js` exits 0 with no
      `tasks/done/` violations.
- [ ] AC2 — no source file carries `@task:T8`.
- [ ] AC3 — every `@doc:` anchor in `src/` resolves to a real heading.
- [ ] AC4 — T6 and T7 are moved to `tasks/done/` and the check stays green.

## Log

### [2026-11-14] — Created
- spawned from T7: the gate works and is proven, but flipping T6 to done would
  land a red `sync:check`, which `tasks/README.md#definition-of-done` forbids.
- T7's own gate violations: 0. T6's: 0. Everything left is pre-gate debt.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T9` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T9)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
