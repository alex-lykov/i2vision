---
id: T50
title: "Guard BELIEF_REVISION text-only completion (nudge instead of silent COMPLETE)"
type: fix
status: done
priority: P2
progress: 100
docs:
  - changelog.md#unreleased
tags:
  - "@task:T50"
created: 2026-12-14
commits: []              # append SHAs at close
closed: 2026-12-14
---

## Goal

A text-only reply in `BELIEF_REVISION` silently ended the turn as COMPLETE
even mid-task with force-action active (`BELIEF_REVISION --TEXT_ONLY-->
COMPLETE` had no guard; the bridge's `text-only-global` nudge never fired
because `consecutiveTextOnly` was 0 and the state was already COMPLETE).

Fix, mirroring the guarded `EXPLORING` pattern (`AgentStateMachine.ts:705`):

- `BELIEF_REVISION --TEXT_ONLY--> COMPLETE` gets a guard: complete only when
  a `FINAL ANSWER` marker is present **or** force-action is not active
  (`!ctx.forceActionMode`) — normal summarization is unchanged.
- New self-loop `BELIEF_REVISION --TEXT_ONLY--> BELIEF_REVISION` when
  `forceActionMode && !marker`: increments `consecutiveTextOnly` and stays,
  so the bridge falls through to its existing default text-only nudge
  ("You already called X… call a tool to act on them now, or provide a
  FINAL ANSWER") instead of the COMPLETE natural exit. Repeats escalate
  through the existing global hard-stop at `MAX_CONSECUTIVE_TEXT_ONLY` (4).

Length alone is deliberately *not* a completion signal here: the triggering
run's off-task identity prose was 630 chars. Trade-off (accepted): a model
that acts via mutating tools and then summarizes without the marker while
force-action is still active gets one corrective nudge turn before the
marker path completes it.

## Plan

- [x] Reproduce path from logs: BELIEF_REVISION + forceActionMode + markerless text → COMPLETE
- [x] Guard + self-loop transitions in `AgentStateMachine.ts`
- [x] Tests: (a) force off, no marker → COMPLETE (unchanged); (b) force on, no marker → stays, counter+1; (c) force on, marker → COMPLETE
- [x] Verify: `tsc --noEmit`, targeted jest, `sync:check`; close task

## Log

### [2026-12-14] — Started
- created task file (from live kilo/free run analysis: iter8 `BELIEF_REVISION───TEXT_ONLY───> COMPLETE` ended a refactor the model had not acted on)

### [2026-12-14] — Done
- Guarded `BELIEF_REVISION --TEXT_ONLY--> COMPLETE` (`!forceActionMode || FINAL ANSWER marker`) and added the holding self-loop (increments `consecutiveTextOnly`) so the bridge's default text-only nudge fires; repeats escalate via the existing global hard-stop.
- Tests: T50 suite (3 cases) added to `AgentStateMachine.test.ts`. Suite is mocha/TDD and jest-excluded (pre-existing; its happy-path INTENT→PLAN assertions are also stale vs current source — untouched). Verified the 3 cases directly against the compiled `out/agent/AgentStateMachine.js`: (a) COMPLETE, (b) holds + counts, (c) COMPLETE — all as expected.
- Verified: `tsc --noEmit` 0; targeted jest suites green (29 tests); `sync:check` ok.
- Known bounded side-effect (accepted): acted-then-summarized without marker while force-action active → one corrective nudge turn, then marker completes.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T50` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T50)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
- [ ] committed (owner commits after review — implementation left uncommitted)

## Acceptance criteria

- [x] `BELIEF_REVISION` + `forceActionMode` + markerless text-only → stays in BELIEF_REVISION with `consecutiveTextOnly` incremented (bridge nudge path), instead of COMPLETE.
- [x] Same state + `FINAL ANSWER` marker → COMPLETE (unchanged outcome).
- [x] `forceActionMode` off → markerless text-only still completes (no behaviour change for normal turns).
- [x] `tsc --noEmit` passes; state-machine behaviour verified; `sync:check` passes.
