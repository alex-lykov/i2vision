---
id: T6
title: "Design & implement Agent Tasks window with live registry"
type: feat
status: verifying
priority: P2
progress: 90
docs:
  - README.md#agent-tasks
  - changelog.md#unreleased
tags:
  - "@task:T6"
created: 2026-11-01
commits:
  - 96ad518              # wip(T6): window + live registry, reopened as verifying
  - b8e26b3              # wip(T6): registry persistence, toolbar glyphs, first-paint push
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
- [x] Message handlers (`fetch_tasks`, `clear_completed_tasks`, `task_action`)
      and `sendTasksToWebview()` in `AgentTabManager.ts`
- [x] Add `registerTask()` / `updateTask()` producer helpers to `AgentTabManager`
- [x] Hook producer into `processUserInput` lifecycle:
      start → running; each tool call → update `tool`/`progress`;
      done → completed; error → failed; cancel → cancelled
- [x] Push `tasks_list` on every transition via `sendTasksToWebview()`
- [x] Verify typecheck + sync:check

## Log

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

- [x] AC1 — `registerTask` fires at the start of `processUserInput`, so every
      execution appears in the registry.
      Evidence: `src/agent/AgentTabManager.ts:391`
- [x] AC2 — Tool transitions update the live card (`tool`, `detail`, progress).
      Evidence: `src/agent/AgentTabManager.ts:439`
- [x] AC3 — Terminal states mapped: success→`completed` (L544), agent
      error→`failed` (L553), thrown error→`failed` (L572), cancel→`cancelled`
      (L575).
      Evidence: `src/agent/AgentTabManager.ts:544,553,572,575`
- [x] AC4 — Message protocol round-trips: `fetch_tasks`,
      `clear_completed_tasks`, `task_action`.
      Evidence: `src/agent/AgentTabManager.ts:676-678`
- [x] AC5 — Webview renders the window: sidebar shell (L396-412), filter +
      query state (L512-538), card renderer with HTML escaping (L562-637),
      per-task Focus/Cancel/Retry (L620-630), `tasks_list` consumer (L650).
      Evidence: `resources/agent-tab.html:396-412,512-647`
- [x] AC6 — TypeScript build clean.
      Evidence: `tsc --noEmit` → `Build successful`, exit 0 (2026-11-01)
- [x] AC7 — Repo consistency check clean.
      Evidence: `npm run sync:check` → `sync:check ok (root=D:\proj\AI\i2-vision,
      6 tasks known)`, exit 0 (2026-11-01)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `tsc --noEmit` exit 0 (see AC6)
- [x] `@task:T6` removed from src — code carries `@anchor:agent-tasks-registry`
- [x] `@doc:` anchors valid — `sync:check` exit 0
- [x] README updated — `## Agent Tasks` section present
- [x] changelog `(T6)` bullet added
- [x] sync:check passes — exit 0 (see AC7)
- [x] **commits:** list populated — `96ad518` (implementation + reopen)
- [ ] moved to `tasks/done/` — **held until T7's acceptance-criteria gate exists** (commit `b8e26b3` is in place; the remaining blocker is the gate, not the SHA)
- [x] journal.md updated
- [x] progress.md updated — T6 shown under Active as `verifying`
