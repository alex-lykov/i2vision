---
id: T6
title: "Design & implement Agent Tasks window with live registry"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#agent-tasks
  - changelog.md#unreleased
tags:
  - "@task:T6"
created: 2026-11-01
commits:
  - 96ad518              # wip(T6): window + live registry, reopened as verifying
  - b8e26b3              # wip(T6): registry persistence, toolbar glyphs, first-paint push
closed: 2026-11-14
---

## Goal

Give the user a live "Agent Tasks" window in the agent tab that shows every
agent execution (user input processing, tool calls, their progress and outcome),
with per-task Focus/Cancel/Retry actions and filters. Before this task the modal
shell and message protocol existed but nothing populated the `agentTasks`
registry, so the window was always empty. This task adds the producer that
registers tasks from the real execution lifecycle in `AgentTabManager`.

## Plan

- [x] Modal shell + toolbar + CSS + renderer in `resources/agent-tab.html`
      Evidence: `resources/agent-tab.html:414-416` (toolbar), `:582`
      (`renderAgentTasks`), `:660-690` (`tasks_list` consumer).
- [x] Message handlers (`fetch_tasks`, `clear_completed_tasks`, `task_action`)
      in `AgentTabManager.ts`
      Evidence: `src/agent/AgentTabManager.ts:813,820,821`.
- [x] Producer helpers on `AgentTabManager` keep the live card current
      Evidence: `src/agent/AgentTabManager.ts:888` (`updateTask`).
- [x] Track the turn in the live overlay for the whole `processUserInput`
      lifecycle: start → running; each tool call → `tool`/progress;
      done → completed; error → failed; cancel → cancelled
      Evidence: `src/agent/AgentTabManager.ts:148,192,194` (start / rebind),
      `:569` (tool call), `:674,683,702,705` (terminal states).
- [x] Push `tasks_list` on every transition
      Evidence: `src/agent/AgentTabManager.ts:100` (`broadcastTasks`), called
      from `updateTask` (`:918`), the `fetch_tasks` handler (`:815`) and every
      public task command (`:956,961,974,999,1026`).
- [x] Verify typecheck + sync:check
      Evidence: `## Log` 2026-11-14.

## Log

### [2026-11-14] — Closed through the T7 gate
- Reconciled before closing, not just flipped: the plan steps and AC1–AC7 were
  rewritten against the code as it ships. The old criteria cited
  `registerTask` / `sendTasksToWebview` and `agentTasks` lines
  (`AgentTabManager.ts:391`, `:439`, `:544-575`), all removed by T8 — the
  disk-backed `TaskTracker` + `liveActivity` overlay supersedes them.
- Every new cite was checked against the file content, not assumed:
  `AgentTabManager.ts:100,148,192,194,521,569,674,683,702,705,888,916,918`
  and `agent-tab.html:406-419,526-548,573-690`.
- Verification: `tsc --noEmit` exit 0; `sync:check` exit 0 (8 tasks known);
  T6 itself produced zero gate violations before the move.
- The gate that T6 was waiting on now exists (T7) and was satisfied, which was
  the only remaining blocker. `b8e26b3` plus the T8 work are recorded below.

### [2026-11-01] — Follow-up commit `b8e26b3`, still `verifying`
- Committed the remaining T6 work: registry rehydration from
  `workspaceState` on init, `persistTasks()` on every transition, and
  `sendTasksToWebview()` after HTML reassignment in `showWebview()` so the
  panel is populated on first paint. Plus the toolbar glyph fixes in
  `resources/agent-tab.html` (explicit codicon masks + text labels).
- Corrected the stale DoD line: the `moved to tasks/done/` box blamed a
  missing commit, but `96ad518` was already recorded. The real blocker is
  T7's gate.
- `tsc --noEmit` → `Build successful`; `npm run sync:check` → exit 0
  (`root=D:\proj\AI\i2-vision, 6 tasks known`).

### [2026-11-01] — Committed, still `verifying`
- Commit `96ad518` — `wip(T6): Agent Tasks window live registry; reopen T6 as
  verifying with acceptance criteria`. Recorded in `commits:`.
- Deliberately **not** closed: this task is the one that exposed the missing
  criteria gate, so it will be closed *through* that gate (T7) rather than by
  hand. Reaching `done` by assertion is precisely the defect being fixed.

### [2026-11-01] — Reopened as `verifying`
- T6 had been marked `done` by assertion: no task-specific acceptance
  criteria, no evidence, `commits: []` empty, DoD boxes ticked without proof.
- Reopened: `status: verifying`, `progress: 90`, `closed:` removed.
- Added `## Acceptance criteria` AC1–AC7 with cited evidence; all met, but the
  task stays `verifying` until the commit SHA exists.
- `tsc --noEmit` → `Build successful`, exit 0.
- `npm run sync:check` → `sync:check ok (6 tasks known)`, exit 0.
- `tasks/README.md` gained an **Acceptance criteria (required before close)**
  section defining the gate: every criterion `[x]` **with evidence** plus one
  passing verification before `status: done`.
- `progress.md`: T6 moved from *Recently done* back to *Active* (`verifying`,
  80%), gantt row `active`.
- Moved `tasks/done/T6-*.md` → `tasks/T6-*.md` (was untracked, so a plain move).

### [2026-11-01] — Implementation (earlier, mislabelled "Closed")
- Added `registerTask()` / `updateTask()` helpers to `AgentTabManager`.
- Wired the producer into `processUserInput`: register on start (`running`),
  update on `tool_call_started` (`Running <tool>`, progress 50), close on
  success (`completed`), error (`failed`) and cancellation (`cancelled`).
- `handleTaskAction('cancel')` now marks the registry entry `cancelled` and
  stops the running agent.
- Docs: README feature bullet + new `## Agent Tasks` section; changelog
  `Added` and `Fixed` bullets under `[Unreleased]`.
- Touched: `vscode-app/src/agent/AgentTabManager.ts`,
  `vscode-app/resources/agent-tab.html`, `vscode-app/README.md`,
  `vscode-app/changelog.md`.
- `tsc --noEmit` green; `sync:check` ok (6 tasks known).

### [2026-11-01] — Started
- created task file (via `npm run task:new`)
- retroactively capturing design+implementation of the Agent Tasks window,
  which was built in chat without a task file. Identified the real gap: the
  registry has no producer, so the window is always empty.
- planned: wire `registerTask`/`updateTask` into `processUserInput`.

## Acceptance criteria

AC1–AC7 were rewritten on 2026-11-14 against the code as it ships. The
original criteria cited the `agentTasks` registry and its
`registerTask`/`sendTasksToWebview` helpers, which T8 replaced with the
disk-backed `TaskTracker` plus a `liveActivity` overlay — the old line cites
pointed at code that no longer exists.

- [x] AC1 — Every execution is tracked from the moment `processUserInput`
      starts: a live entry is created up front and re-keyed onto the bound
      task id when the turn binds to one.
      Evidence: `src/agent/AgentTabManager.ts:148` (`liveActivity.set` for the
      synthetic id), `:192` + `:194` (delete + re-insert on bind), `:521`
      (`bindTaskForTurn` at turn start).
- [x] AC2 — Tool transitions update the live card (`tool`, `detail`, progress).
      Evidence: `src/agent/AgentTabManager.ts:569` (`Running ${toolName}`,
      progress 50) → `updateTask` at `:888`.
- [x] AC3 — Terminal states mapped: success→`completed` (`:674`), agent
      error→`failed` (`:683`), thrown error→`failed` (`:702`),
      cancel→`cancelled` (`:705`); the live entry is dropped at `:916`.
      Evidence: `src/agent/AgentTabManager.ts:674,683,702,705,916`
- [x] AC4 — Message protocol round-trips: `fetch_tasks`,
      `clear_completed_tasks`, `task_action`.
      Evidence: `src/agent/AgentTabManager.ts:813,820,821`
- [x] AC5 — Webview renders the window: sidebar shell + filter controls
      (`:406-419`), filter/query state (`:526-548`), HTML-escaped card
      renderer (`:573,582`), and the `tasks_list` consumer that merges
      tracked + candidates + live (`:660-690`).
      Evidence: `resources/agent-tab.html:406-419,526-548,573-690`
- [x] AC6 — TypeScript build clean.
      Evidence: `tsc --noEmit` exit 0 (2026-11-14)
- [x] AC7 — Repo consistency check clean.
      Evidence: `node vscode-app/scripts/sync-check.js` → `sync:check ok
      (root=D:\proj\AI\i2-vision, src=...\vscode-app\src, 8 tasks known)`,
      exit 0 (2026-11-14)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `tsc --noEmit` exit 0 (see AC6)
- [x] `@task:T6` removed from src — code carries `@anchor:agent-tasks-registry`
- [x] `@doc:` anchors valid — `sync:check` exit 0
- [x] README updated — `## Agent Tasks` section present
- [x] changelog `(T6)` bullet added
- [x] sync:check passes — exit 0 (see AC7)
- [x] **commits:** list populated — `96ad518` (implementation + reopen)
- [x] moved to `tasks/done/` — T7's gate exists and is satisfied (2026-11-14)
- [x] journal.md updated
- [x] progress.md updated — T6 shown under Active as `verifying`
