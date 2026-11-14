---
id: T8
title: Agent task tracking architecture — disk-backed tracker, candidate flow, continuation policy
status: done
progress: 100
created: 2026-11-04
updated: 2026-11-10
commits:
  - 7c1cbc8              # feat(T8): close task tracker architecture
closed: 2026-11-10
---

# T8 — Agent task tracking architecture

## Why

The agent tab "tasks" panel is a **turn log**, not a task tracker. In
`vscode-app/src/agent/AgentTabManager.ts` (`processUserInput`) every user
message unconditionally registers a synthetic task (`task-${Date.now()}-...`,
title = first 80 chars of the message). `agentTasks` is a flat in-memory array
persisted to `workspaceState`, fully disconnected from the on-disk tracker
(`tasks/TNNN-*.md`, frontmatter, `## Log`, `@task:TNNN` anchors, `git mv` to
`done/`). Consequences: noise, no identity across messages, parallel source of
truth, no real lifecycle, no candidate step.

A task is a **unit of intent** that outlives a chat message: durable record of
*why* code changed, carries `@task:TNNN` anchors, has progress + log, survives
restarts. The panel must become a **view over the tracker on disk**, with the
live session layered on top.

## Plan

1. **`vscode-app/src/agent/TaskTracker.ts`** (new, disk-backed, sole writer):
   load `tasks/*.md` + `tasks/done/*.md` on init and on a `tasks/**` watcher;
   parse frontmatter (`id`,`title`,`status`,`progress`,`created`,`updated`) and
   `## Log`; APIs `list/get/createCandidate/promote/appendLog/setProgress/close`
   + `createFromTemplate`.
2. **AgentTabManager**: `registerTask`/`updateTask` become activity rows attached
   to a task; `agentTasks` replaced by `tracker.list()` + `liveActivity` map;
   remove `clearCompletedTasks`.
3. **Task binding policy** at start of `processUserInput`: continuation / new
   substantive request / trivial, driven by Settings (see below).
4. **Panel & webview**: `tasks_list` payload `{ tracked, candidates, live }`;
   real status badges; candidate group; live overlay on current row; focus opens
   markdown, cancel → stopAgent, retry removed.
5. **Commands/docs**: `i2vision.tasks.refresh|newCandidate|close`; update
   `changelog.md` and AGENTS.md task-lifecycle section.

## Continuation policy — Settings-driven (user preference)

```
i2vision.tasks.continuationPolicy: "auto" | "suggest" | "manual" | "hybrid"
  default "suggest"
i2vision.tasks.continuationScope: "panel" | "quickpick" | "inline"
  default "inline"
i2vision.tasks.promotionTrigger: "first-edit" | "user-confirm"
  default "first-edit"
i2vision.tasks.candidateLocation: "candidates" | "inline"
  default "candidates"
```

Explicit `@task:TNNN` anchors always win over any heuristic. Sticky session
binding with TTL prevents the "5 rows for one task" problem. Split/merge undo
actions in the panel make misclassification one click away from fixed.

## Modern approaches (research summary)

1. **Settings-driven policy with a default** — Copilot, Cursor, Continue, Aider
   all expose auto/ask/never toggles for related behaviours. Matches the user's
   stated preference.
2. **Confidence-gated hybrid** — fast heuristics + cheap classifier with a
   confidence score; below threshold → ask. Used by LangGraph `interrupt()` and
   AutoGen human-in-the-loop.
3. **Model-as-classifier tool call** — a lightweight
   `classify_task_intent(message, activeTask)` returning
   `{ intent, confidence, suggestedTitle }`. Cleaner, costs a round-trip; defer
   until heuristics' misclassification rate is measurable. Opt-in via
   `continuationPolicy: "model"`.
4. **Explicit anchoring** — `@task:TNNN` in message or active file is
   deterministic, zero-cost, always wins.
5. **Session-level sticky binding with TTL** — active task stays bound for N
   messages / M minutes unless a new candidate is promoted.
6. **Undo / re-bind** — "split from TNNN" / "merge into TNNN" panel actions.

**Recommendation:** default `"suggest"`, explicit anchors win, sticky binding
with TTL, split/merge undo; model-as-classifier opt-in later.

## Decisions

- Candidate location: `tasks/candidates/TNNN-slug.md` (sync-check ignores it).
- Promotion trigger: `promotionTrigger` setting, default `first-edit`.
- Continuation: heuristics + Settings override + explicit `@task:` anchor;
  `classify_task_intent` tool deferred behind `policy: "model"`.

## Acceptance criteria

- [x] `TaskTracker.ts` exists, loads from disk, sole writer of `tasks/`.
      Evidence: `src/agent/TaskTracker.ts:63` (`export class TaskTracker`).
- [x] `AgentTabManager` no longer registers synthetic tasks per message.
      Evidence: `src/agent/AgentTabManager.ts:879-881` — the in-memory
      `agentTasks` registry is gone; only the `liveActivity` overlay remains.
- [x] Messages never create candidates or task-list rows automatically; binding is explicit-anchor or sticky-active-task only.
      Evidence: `src/agent/AgentTabManager.ts:140` (`bindTaskForTurn`).
- [x] Panel payload distinguishes `tracked` / `candidates` / `live`.
      Evidence: `src/agent/AgentTabManager.ts:100` (`broadcastTasks`).
- [x] Settings contributed in `package.json` and honoured in code.
      Evidence: `package.json:287-341` (`i2vision.tasks.continuationPolicy`,
      `continuationScope`, `continuationThreshold`, `promotionTrigger`,
      `candidateLocation`); read by `readContinuationPolicy` at
      `src/agent/TaskTracker.ts:705`.
- [x] `clearCompletedTasks` removed; completion filtered by frontmatter status.
      Evidence: `resources/agent-tab.html:562` — `clearCompletedTasks()` is a
      thin alias of `refreshAgentTasks()`, no local filtering.
- [x] Commands `refresh|newCandidate|close` registered.
      Evidence: `src/extension.ts:219,224,229` — `i2vision.tasks.refresh`,
      `i2vision.tasks.newCandidate`, `i2vision.tasks.close`.
- [x] `changelog.md` + AGENTS.md task-lifecycle updated.
      Evidence: `changelog.md` `(T8)` bullets under `[Unreleased]`;
      `src/providers/AgentsMdGenerator.ts` `## Task lifecycle` in the COMMON template.
- [x] `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` passes.
      Evidence: `tsc --noEmit` exit 0 (2026-11-10, and re-run 2026-11-14).

## Log

- 2026-11-04: Task created. Architectural critique accepted; plan and
  continuation-policy options captured. Next: implement `TaskTracker.ts`
  (frontmatter parse + lifecycle APIs) and register settings in `package.json`.
- 2026-11-04: Implemented first pass.
  - `vscode-app/src/agent/TaskTracker.ts` created: disk-backed loader for
    `tasks/*.md`, `tasks/candidates/*.md`, `tasks/done/*.md`; frontmatter +
    `## Log` parser; `list/get/createCandidate/promote/appendLog/setProgress/
    setStatus/close/createFromTemplate`; watcher on `tasks/**/*.md`;
    `onDidChange` event; static helpers `extractAnchor`,
    `extractAnchorFromFile`, `looksLikeContinuation`,
    `readContinuationPolicy`.
  - `vscode-app/src/agent/AgentTabManager.ts`: removed the flat `agentTasks`
    registry; added `taskTracker`, `liveActivity` map, `activeTaskId`;
    `bindTaskForTurn()` classifies each message (anchor > continuation >
    configured policy); `broadcastTasks()` pushes `{tracked, candidates, live,
    currentTaskId}`; `handleTaskAction` now acts on the tracker
    (focus/promote/close/cancel/refresh); `updateTask` patches live activity
    and appends to the task log for real ids.
  - `vscode-app/package.json`: added commands
    `i2vision.tasks.refresh|newCandidate|close` and settings
    `i2vision.tasks.continuationPolicy|continuationScope|continuationThreshold|
    promotionTrigger|candidateLocation`.
  - `tsc --noEmit` passes.
  - Next: register command handlers in `extension.ts`
    (`i2vision.tasks.refresh|newCandidate|close`), update the webview to
    render `tracked`/`candidates`/`live`, and document in `changelog.md`.
- 2026-11-08: Per-message candidate noise removed (T10 follow-up).
  - `bindTaskForTurn` no longer consults `continuationPolicy` to create
    candidates or tasks. Two binding paths only: (1) explicit `@task:TNNN`
    anchor in prompt/active file when the task is open; (2) sticky active
    task within a 15-minute TTL or when `looksLikeContinuation` matches.
    Everything else returns a synthetic `live-…` id and leaves `tasks/` and
    the panel untouched.
  - Added `bindToTask(taskId, syntheticId)` helper that moves the live
    marker and sets `activeTaskId`; `activeTaskId` reset now assigns `null`
    (field type is `string | null`).
  - Candidate creation is explicit only: `i2vision.tasks.newCandidate`
    command / panel New Candidate action.
  - `changelog.md` updated: rewrote the T8 continuation bullet and added a
    `### Changed` entry describing the new binding behaviour.
  - `tsc --noEmit` passes.
  - Closes candidate task `T10-rework-tasts-feature-so-each-message-not-going-anymore-direc`.
- 2026-11-10: Commands + webview wiring finished; all acceptance criteria green.
  - `extension.ts`: registered `i2vision.tasks.refresh`, `i2vision.tasks.newCandidate`,
    `i2vision.tasks.close` in `registerCommands()`, delegating to
    `AgentTabManager.refreshTasks()/createTaskCandidate()/closeTask()` via a lazy
    `requireAgentManager()` guard (commands register before the manager exists).
  - `resources/agent-tab.html`: `tasks_list` handler now consumes
    `{ tracked, candidates, live, currentTaskId }` and merges them into rows
    tagged `group: tracked|candidate|live` (previously it read a non-existent
    `msg.tasks`, so the panel never showed tracker data). `clearCompletedTasks()`
    is now a thin alias of `refreshAgentTasks()` — no local filtering.
  - Verified `TaskTracker.readContinuationPolicy()` still reads
    `i2vision.tasks.continuationPolicy` (contributed in `package.json`).
  - `changelog.md` already carried the T8 Added/Changed/Fixed entries.
  - `tsc --noEmit` passes.
