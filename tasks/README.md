# Task tracker (tasks-as-code)

Every task under development lives in this folder as a Markdown file.
The file **is** the source of truth: status, progress, links to docs and the
append-only log all live in git next to the code.

No external tracker is required. If a visual board is wanted later, tools such
as Backlog.md or MarkDeck can render these files without conversion.

## Layout

```
tasks/
  README.md        # this file
  _template.md     # copy this to start a new task
  TNNN-slug.md     # active tasks
  done/
    TNNN-slug.md   # closed tasks (git mv, history preserved)
```

## Task file format

Frontmatter (YAML):

```yaml
---
id: T4
title: "read_file: no silent truncation by default"
type: feat              # spike | feat | fix | chore
status: in-progress      # pending | in-progress | blocked | done
priority: P1
progress: 40             # 0..100
docs:                    # global doc sections this task touches
  - README.md#tool-calling
  - changelog.md#unreleased
tags:                    # code tags this task plants
  - "@task:T4"
  - "@stage:formatter"
created: 2026-10-29
commits:                 # appended at close (DoD #6); oldest first
  - "<sha>"
closed: YYYY-MM-DD       # set together with status: done
---
```

Body sections: `## Goal`, `## Plan`, `## Acceptance criteria` (required; see
below), `## Log` (append-only, newest on top), `## Definition of Done`
(checked off at close).

## Lifecycle

### Triage (does this become a task?)

Not every question is a task. Capture candidates in `tasks/_inbox.md` (one line
each), then promote at a checkpoint. Promote only when **both** hold:

1. it needs more than one turn, and
2. an artifact will exist at the end (a decision, a diff, a doc section).

Otherwise answer it in the conversation and drop it. Two kinds of task:

| type | deliverable | typical DoD |
|---|---|---|
| `spike` | a decision | `## Outcome` + link to the durable doc where it landed |
| `feat` / `fix` / `chore` | a diff | full DoD below |

### Start

1. `npm run task:new -- "Short imperative title" --type spike|feat|fix|chore`
   — allocates the next free `TNNN` by scanning `tasks/` + `tasks/done/`, stamps
   `created:`, and writes `tasks/TNNN-slug.md` from `_template.md`. Never
   hand-copy the template: that is how duplicate ids happen.
2. Add `@task:TNNN` comments at every code touch point.
3. Add `@doc:` tags where behaviour must stay in sync with README/changelog.

### Checkpoint (partly done)

- Bump `progress:` in frontmatter.
- Prepend a `## Log` entry: date, what changed, what remains.
- Keep `@task:` tags in code.
- Commit as `wip(TNNN): ...`.

### Close (done)

Run the Definition of Done below **before** setting `status: done`.

## Acceptance criteria (required before close)

Every task file MUST contain a `## Acceptance criteria` section. A criterion is a
checkable, evidenced statement about an observable outcome of *this* task — not
the generic DoD below.

```markdown
## Acceptance criteria
- [x] AC1 — <observable outcome> (evidence: <file:line | command output | commit SHA>)
- [ ] AC2 —
```

Rules:

- A box is `[x]` **only** when it carries evidence (line cite, pasted command
  output, test name, or commit SHA). A tick without evidence is a bug.
- **Gate:** `status: done` requires (a) **every** acceptance criterion `[x]`
  **and** (b) at least one passing verification recorded in `## Log`
  (`tsc --noEmit` exit 0, `sync:check` exit 0, or a green test run).
- The generic DoD below is necessary but **not sufficient** — the acceptance
  criteria define what "done for this task" means.
- If a criterion cannot be met, the task stays `blocked`/`in-progress` with the
  reason in `## Log`. It does not move to `tasks/done/`.

The gate is executable: `npm run sync:check` (see `vscode-app/scripts/sync-check.js`)
validates every closed task — each `tasks/done/*.md`, plus any `tasks/TNNN-*.md`
that still says `status: done` — and exits non-zero, listing `file:line — reason`,
when the file has no `## Acceptance criteria` section, when any box is still
`- [ ]`, when a `- [x]` box carries no evidence marker (`evidence:`, `file:line`,
backticked command/path, or a commit SHA), or when `commits:` is empty. A task
marked `status: done` while still in `tasks/` is also an error — it must be
moved to `tasks/done/`. `_inbox.md`, `_template.md` and this file are never
checked.

## Definition of Done

1. **Build green** — `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./`.
2. **Tags removed** — `search_files("@task:TNNN", "vscode-app/src")` returns 0.
   Long-lived anchors may be converted `@task:TNNN` → `@anchor:<name>` instead
   of deleted.
3. **Doc anchors valid** — every `@doc:FILE#anchor` resolves to an existing
   `##` / `###` heading in the target file.
4. **README updated** — tools, commands, agents, config keys, requirements
   match the code.
5. **Changelog updated** — bullet under `## [Unreleased]`, prefixed with the
   task id: `- (TNNN) ...`.
6. **Task file closed** — `status: done`, `progress: 100`, `commits:` list
   appended with the SHAs, `closed: YYYY-MM-DD` set, final `## Log` entry
   with touched files, doc refs, removed tags.
7. **Moved** — `git mv tasks/TNNN-*.md tasks/done/`.
8. **Journal** — prepend one entry to `vscode-app/journal.md`.
9. **Progress** — update `vscode-app/progress.md` (table + Mermaid).
10. **Sync check** — `npm run sync:check` exits 0.
11. **Commit** — `feat(TNNN): ...` (code + docs together; `docs(TNNN): ...`
    may be a second commit in the same PR).

### Definition of Done — `type: spike`

A spike ships a decision, not code. Its DoD replaces items 1–3, 5 and 7 above:

1. **Outcome written** — `## Outcome` section states the decision in one paragraph.
2. **Promoted** — the decision links to where it now lives durably: an ADR
   (`docs/adr/NNNN-*.md`), a README section, or a journal entry. A spike whose
   answer exists only inside the task file is **not** done — that is a dead
   conversation in `tasks/done/`.
3. **Journal** — entry prepended to `vscode-app/journal.md`.
4. **Commit** — `docs(TNNN): ...`, listing the task file and the promoted doc.

Never mark a task done with a red `sync:check` or a failing `tsc`.

## Objectives (what this procedure buys us)

| # | Objective | Verified by |
|---|---|---|
| O1 | No orphan `@task:` tags | `sync:check` |
| O2 | `@doc:` anchors exist | `sync:check` |
| O3 | Docs don't lag the code | README diff in same commit |
| O4 | Changelog complete | `search_files("TNNN", "vscode-app/changelog.md")` |
| O5 | Progress is honest | frontmatter vs `progress.md` |
| O6 | Traceability task ↔ commit | SHA in task file, id in commit msg |
| O7 | Build green | `tsc --noEmit` |
| O8 | Journal append-only | `git log --follow journal.md` |

## Ids

`T1`, `T2`, ... — plain integers. Reference them in code as `@task:T4` and in
changelog as `(T4)`. Keep ids stable even if the title changes.
