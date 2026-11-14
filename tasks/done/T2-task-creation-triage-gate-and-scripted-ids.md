---
id: T2
title: "task creation: triage gate and scripted ids"
type: spike
status: done
priority: P2
progress: 100
docs:
  - tasks/README.md#triage-does-this-become-a-task
  - tasks/README.md#definition-of-done--type-spike
tags:
  - "@task:T2"
created: 2026-10-29
commits:
  - "45ac754"
closed: 2026-10-29
---

## Goal

Define how a new task comes into existence when the input is a free-form conversation. Today `tasks/README.md` says "copy `_template.md`" but never says who assigns `TNNN`, and it treats analysis questions the same as code changes — so a spike inherits a DoD ("remove `@task:TNNN` from src") that cannot apply to it. Result: either duplicate ids from hand-copying, or analysis work that gets no record at all.

## Plan

- [x] Append-only capture surface: `tasks/_inbox.md`.
- [x] Explicit promotion rule (multi-turn **and** artifact).
- [x] Scripted id allocation: `npm run task:new -- "title" --type ...`.
- [x] `type:` field in template + README, with a spike-specific DoD.
- [x] Prove it by creating this task with the script.

## Acceptance criteria

- [x] Append-only capture surface exists for unstructured input.
      Evidence: `tasks/_inbox.md`.
- [x] Promotion rule is explicit (multi-turn **and** artifact) and lives in the
      durable doc.
      Evidence: `tasks/README.md#triage-does-this-become-a-task`.
- [x] Task ids are allocated by script, never hand-copied.
      Evidence: `scripts/task-new.js` (`npm run task:new`), which computes
      `max(TNNN)+1` across `tasks/` and `tasks/done/`.
- [x] Spike tasks have their own DoD without the `@task:`-removal item.
      Evidence: `tasks/README.md#definition-of-done--type-spike`.
- [x] Proven by creating a task with the allocator.
      Evidence: `## Log` 2026-10-29 — "Created by `npm run task:new` — first
      real use of the allocator; it correctly took `max(T1)+1 = T2`".

## Log

### [2026-10-29] — Started
- Created by `npm run task:new` — first real use of the allocator; it correctly
  took `max(T1)+1 = T2` with T1 sitting in `tasks/done/`.
- Found and fixed a script defect on first run: the global `YYYY-MM-DD` replace
  stamped today's date into the commented `# closed:` placeholder.
- Remaining: journal entry, commit. ...

## Outcome

**Not every question becomes a task, and no task is created by hand.**

A question is captured in `tasks/_inbox.md` and promoted only when it needs more
than one turn **and** produces an artifact (a decision, a diff, a doc section);
otherwise it is answered and dropped. Promoted tasks are created with
`npm run task:new -- "title" --type spike|feat|fix|chore`, which allocates
`max(TNNN)+1` across `tasks/` + `tasks/done/`, so hand-copying cannot produce
duplicate ids. Analysis work gets `type: spike`, whose DoD is a written
`## Outcome` **plus** a link to where the decision now lives durably — a spike
whose answer exists only inside its own task file is not done.

Landed in `tasks/README.md`: *Triage (does this become a task?)*, *Start*, and
*Definition of Done — `type: spike`*.

## Definition of Done

Spike DoD — see `tasks/README.md#definition-of-done--type-spike`.

- [x] `## Outcome` states the decision
- [x] decision promoted to a durable doc (README section / ADR / journal)
- [x] journal.md updated
- [x] sync:check passes
- [x] moved to `tasks/done/`
