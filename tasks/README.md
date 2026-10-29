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

Body sections: `## Goal`, `## Plan`, `## Log` (append-only, newest on top),
`## Definition of Done` (checked off at close).

## Lifecycle

### Start

1. Copy `_template.md` to `tasks/TNNN-slug.md`, fill frontmatter.
2. Add `@task:TNNN` comments at every code touch point.
3. Add `@doc:` tags where behaviour must stay in sync with README/changelog.

### Checkpoint (partly done)

- Bump `progress:` in frontmatter.
- Prepend a `## Log` entry: date, what changed, what remains.
- Keep `@task:` tags in code.
- Commit as `wip(TNNN): ...`.

### Close (done)

Run the Definition of Done below **before** setting `status: done`.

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
