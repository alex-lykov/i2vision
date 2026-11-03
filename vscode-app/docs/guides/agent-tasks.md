# Agent Tasks window

> **Not to be confused with the `tasks/` tracker.** This document describes the
> **Agent Tasks** panel inside the agent tab — a live view of what the agent is
> doing in the current session. The `tasks/` folder is the unrelated
> tasks-as-code tracker documented in [`tasks/README.md`](../../../tasks/README.md).

## Purpose

The **Agent Tasks** window answers one question: *what has the agent done in this
session, and what is it doing right now?* It lists every execution as a card with
a status, the tool currently running, a progress percentage, and timestamps — and
lets the user focus, cancel or retry a single execution.

Before the registry existed the panel rendered "No active agent tasks" forever:
the modal shell, toolbar and renderer were all present, but nothing ever pushed
data into them. The feature is therefore two halves — a **producer** in the
extension host and a **consumer** in the webview — connected by a single message
(`tasks_list`).

## Architecture at a glance

```
processUserInput()                     AgentTabManager                 webview
──────────────────                     ────────────────                ───────
registerTask(running)  ─────────────▶  agentTasks[]  ──tasks_list──▶  renderAgentTasks()
tool_call_started      ─────────────▶  updateTask(tool, 50%)
turn complete          ─────────────▶  updateTask(completed, 100%)
agent error            ─────────────▶  updateTask(failed)
throw / cancellation   ─────────────▶  updateTask(failed | cancelled)
                                       │
                                       ├─▶ workspaceState('agentTasks')   (persistence)
                                       └─▶ constructor rehydration       (survives reload)

webview toolbar / per-task buttons ──fetch_tasks | clear_completed_tasks | task_action──▶ handlers
```

Everything lives in `vscode-app/src/agent/AgentTabManager.ts` (host) and
`vscode-app/resources/agent-tab.html` (webview). The registry is tagged
`// @anchor:agent-tasks-registry` at every touch point so it can be grepped:

```
search_files("@anchor:agent-tasks-registry", "vscode-app")
```

## The registry (extension host)

### Shape

```ts
private agentTasks: Array<{
  id: string;
  title: string;
  status: string;      // pending | running | completed | failed | cancelled
  detail?: string;
  tool?: string;
  progress?: number;   // 0..100
  startedAt?: number;  // ms epoch
  updatedAt?: number;  // ms epoch
}> = [];
```

It is an **in-memory array**, not a persistent store of record. Its only durable
form is a serialised copy in `context.workspaceState` (see
[Persistence](#persistence)).

### Producer helpers

| Method | Behaviour |
|---|---|
| `registerTask(task)` | Insert, or `Object.assign` over an entry with the same `id`. Stamps `startedAt`/`updatedAt`, then persists and pushes. |
| `updateTask(id, patch)` | Patch an existing entry by id. **No-op if the id is unknown** — a task that was cleared or never registered is silently ignored rather than resurrected. Persists and pushes. |
| `clearCompletedTasks()` | Drops every entry whose status is *not* active (see below). Persists only — the caller pushes. |
| `persistTasks()` | Fire-and-forget `workspaceState.update('agentTasks', this.agentTasks)`. |
| `sendTasksToWebview()` | Posts `{ command: 'tasks_list', tasks }`. Errors are logged, never thrown. |

Both mutators persist **and** push, so a single call keeps the webview and the
stored copy in step. `clearCompletedTasks` deliberately splits the two so the
message handler can batch a clear + push.

### What counts as "active"

`isActiveTaskStatus()` treats a task as finished when its status (lower-cased)
is one of:

```
completed  done  failed  error  cancelled  stopped
```

Anything else — including the literal `pending` — is considered active. This is
deliberately permissive: an unrecognised status string keeps the task visible
rather than silently hiding it.

## Lifecycle hooks

All hooks fire from `processUserInput()` in the host. This is the single place
where a turn's real lifecycle is observable, so it is the only producer.

| Point in `processUserInput` | Transition | Status | Progress |
|---|---|---|---|
| After the user message is pushed | `registerTask` | `running` | 5 |
| `chunk.type === 'tool_call_started'` | `updateTask` with `tool`, `detail` | unchanged | 50 |
| Turn finished successfully | `updateTask` | `completed` | 100 |
| Agent reported an error (`hasAgentError`) | `updateTask` | `failed` | 100 |
| Exception thrown / non-cancellation | `updateTask` | `failed` (message as detail) | 100 |
| Exception thrown / cancellation | `updateTask` | `cancelled` | 100 |

Details worth knowing:

- **Task id** is `task-<Date.now()>-<5 random base36 chars>`, generated once per
  `processUserInput` call and captured in the closure. No two turns share an id.
- **Title** is the user input, truncated to 80 chars with a `…` suffix; an empty
  input falls back to `'Agent request'`.
- **Progress is coarse** — 5 / 50 / 100. It is a liveness indicator, not a
  measured percentage. Only the first tool call moves it to 50; subsequent tool
  calls keep it there.
- `tool_call_completed` does **not** touch the registry. The card continues to
  show the last-started tool until the turn ends. This is intentional (the
  turn-level status is what matters) but means the `tool` field is "most recently
  started", not "currently executing".
- The `finally` block does **not** patch the task. Every exit path already sets a
  terminal status in `catch` or in the success/error branches; adding a third
  write there would risk overwriting a deliberate `cancelled`.

## Persistence

The registry survives a window reload in two steps:

1. **Write** — `persistTasks()` runs on every mutation (register, update, clear,
   task action). `workspaceState` is scoped to the workspace, so each project
   keeps its own list.
2. **Read** — the constructor rehydrates:

   ```ts
   this.agentTasks = this.context.workspaceState.get<...>('agentTasks', []);
   ```

   The type parameter mirrors the in-memory shape. A missing key yields `[]`, so
   a fresh workspace starts empty.

Consequences:

- Finished tasks persist indefinitely until **Clear** is pressed or the user runs
  `clear_completed_tasks`. There is no TTL and no size cap.
- `workspaceState` is **not** synchronised across windows. Two VS Code windows on
  the same folder keep independent lists and the last writer wins on reload.
- The store is trusted on read: there is no schema validation, so a hand-edited
  or stale entry with a missing `status` is treated as active by the filter (see
  `isActiveTaskStatus`).

## Message protocol

All messages are plain `postMessage` objects handled in `handleWebviewMessage`.

### Host → webview

| Command | Payload | Meaning |
|---|---|---|
| `tasks_list` | `{ tasks: [...] }` | Full snapshot. Sent on every mutation, on `fetch_tasks`, and on first paint. There is no delta protocol — the webview re-renders the whole list. |

### Webview → host

| Command | Effect |
|---|---|
| `fetch_tasks` | Logs the registry size, then re-sends `tasks_list`. Used by the webview's `load` handler and by **Refresh**. |
| `clear_completed_tasks` | `clearCompletedTasks()` then pushes the pruned list. Bound to the **Clear** toolbar button. |
| `task_action` | `{ action, taskId }` → `handleTaskAction`. Bound to the per-card buttons. |

### First paint

The panel used to stay empty until the user pressed Refresh, because the webview
only asked for the list when the sidebar was toggled open. Two pushes close that
gap:

- the webview's `load` handler posts `fetch_tasks` alongside `fetch_history`;
- `showWebview()` calls `sendTasksToWebview()` **after** assigning the panel HTML
  — in both the existing-panel branch (where the HTML is re-assigned and the DOM
  rebuilt) and the newly-created-panel branch.

The second point matters because re-assigning `webview.html` destroys the DOM
including any list already rendered. Without the re-push, re-rendering the panel
would silently empty it.

## Per-task actions

`handleTaskAction(action, taskId)` looks the task up and switches:

| Action | Effect | Status after |
|---|---|---|
| `focus` | Re-sends the list. | unchanged |
| `cancel` | Marks the task, then `await stopAgent()` (cancels the in-flight turn via its `CancellationTokenSource`). | `cancelled` |
| `retry` | Resets the task for another attempt. | `pending` |

Notes and current limitations (documented as-is, not as intent):

- **`focus` is effectively a no-op** beyond re-pushing the list. It does not
  scroll to, highlight or expand the matching card. Any UI affordance implied by
  the word "Focus" is not implemented in the host.
- **`cancel` cancels the agent, not the card.** Because there is normally at most
  one in-flight turn (`isProcessing` guards re-entry), cancelling *any* running
  task stops *the* running turn.
- **`retry` does not re-run the request.** It flips the status to `pending` and
  leaves the title/detail intact; nothing re-submits the original user input.
  Treat it as a manual bookmark, not a replay.

All three end with `persistTasks()` + `sendTasksToWebview()`, so the card updates
immediately regardless of which branch ran.

## Webview

### Shell

```html
<div class="task-sidebar" id="taskSidebar">          <!-- whole panel -->
  <div class="task-sidebar-header">… Agent Tasks …</div>
  <div class="task-toolbar" id="taskToolbar">
    <input id="taskFilterInput" oninput="applyTaskFilter()">
    <button id="taskFilterAll">All tasks</button>
    <button id="taskFilterActive">Active only</button>
    <button id="taskRefreshBtn">Refresh</button>
    <button id="taskClearBtn">Clear</button>
  </div>
  <div class="task-summary" id="taskSummary">…</div>
  <div class="task-sidebar-body" id="taskSidebarBody">…cards…</div>
</div>
```

### Rendering pipeline

1. `tasks_list` arrives → the handler stores the array on `window.__agentTasks`
   and calls `renderAgentTasks()`.
2. `renderAgentTasks()` filters by `__taskFilterMode` (`all` / `active`) and the
   free-text `__taskQuery`, then writes the **summary line**
   (`N active • M finished • T total`) and the card list into `taskSidebarBody`.
3. Every interpolation goes through `escapeHtmlTask()`, which escapes `& < > " '`.
   Task titles are raw user input, so this is load-bearing: a request containing
   `<img onerror=…>` must not become markup.

Filter semantics: the text query is matched case-insensitively against
`title + detail + status` concatenated. The active filter uses the same
`isActiveStatus()` vocabulary as the host, duplicated in the webview so the
filter still works on a list rendered before any host round-trip.

### Card contents

- Status badge, colour-coded per status.
- Title (truncated host-side to 80 chars).
- Detail line (`Processing user input`, `Running read_file`, `Cancelled by user`, …).
- Tool name, when one has started.
- Progress percentage.
- Started time.
- Per-card **Focus** / **Cancel** / **Retry** buttons.

### Icons

The panel does **not** load the codicon font (it must work offline). Icons are
inline SVG data-URI masks. Because the generic fallback renders a small dot for
any unmapped `codicon-*` class, every icon the Tasks UI uses has an explicit mask:
`checklist`, `refresh`, `clear-all`, `go-to-file`, `stop-circle`,
`debug-restart`. The icon-only toolbar buttons also carry text labels
(`Refresh`, `Clear`) and the toggles read `All tasks` / `Active only`, so the
panel stays legible if a mask ever fails to apply.

## Known gaps

Recorded so the next reader does not assume more than the code delivers:

- `focus` does not highlight or navigate to anything.
- `retry` does not resubmit the original input.
- Cancelling one task stops the single in-flight turn; there is no per-task
  isolation because the agent itself is single-flight.
- Progress is a three-step indicator, not a measurement.
- Entries accumulate in `workspaceState` until manually cleared — there is no
  pruning or cap.

## Verification

Any change to the producer, the protocol or the renderer must keep the following
green:

```bash
cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./
npm run sync:check
```

And must be re-checked by hand in a real extension host:

1. Send a request that uses at least one tool → a card appears immediately as
   `running`, switches to `Running <tool>` at 50%, ends `completed` at 100%.
2. Toggle the sidebar closed and open again → the card is still there (first-paint
   push, not a stale DOM).
3. Reload the window → the card survives (rehydration from `workspaceState`).
4. **Clear** → finished cards disappear, running ones stay.
5. Cancel a running request → the card reads `cancelled` and the spinner stops.

## Related

- [`../architecture.md`](../architecture.md) — system design and data flow.
- [`../../README.md`](../../README.md#agent-tasks) — user-facing summary.
- [`../../CHANGELOG.md`](../../CHANGELOG.md) — `(T6)` entries for the window and
  its fixes.
