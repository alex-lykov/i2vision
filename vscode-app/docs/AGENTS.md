# vscode-app/docs — AGENTS.md

Operational notes for agents working **inside this docs tree**. The docs
**workflow** (how to work with docs, code tags, task lifecycle, root
resolution) is defined once in the repo-root [`AGENTS.md`](../../AGENTS.md) —
read that first. This file only maps *what lives here*.

## Tree map

`vscode-app/docs/` is the documentation hub for the VSCode extension subproject:

- `index.md` — entry point / navigation hub
- `architecture.md` — system design and data flow
- `guides/` — task-oriented how-tos (`ollama-setup.md`, `adding-a-tool.md`, `agent-system.md`, `agent-tasks.md`)
- `journal.md` — append-only chronological log of work
- `progress.md` — current status snapshot
- `sync-map.json` — machine map of code ↔ doc anchors
- `sync-report.md` — latest generated drift report (do not hand-edit)
- `tasks/` — task lifecycle (`done/` holds completed tasks; `TEMPLATE.md` is the template)
- `README.md` — docs entry point

## Tree-specific rules

- **Never** invent features that do not exist in `vscode-app/src/`.
- `sync-report.md` is generated — regenerate, never hand-edit.
- Anchor IDs are stable contracts: renaming a heading breaks `@doc:` refs — update `sync-map.json` and the code reference together.
- `journal.md` — append only, newest on top. `progress.md` — snapshot, overwrite.

## Related

- Repo-root contract: [`../../AGENTS.md`](../../AGENTS.md) — docs workflow, code tags, task lifecycle, root resolution.
- Subproject guide: [`../AGENTS.md`](../AGENTS.md)
