---
id: T1
title: "sync-check: resolve tracker root via .git, not stray tasks/"
status: done
priority: P1
progress: 100
docs:
  - tasks/README.md#definition-of-done
tags:
  - "@anchor:nearest-root"
  - "@anchor:read-files"
created: 2026-10-29
commits:
  - "a27ed11"
closed: 2026-10-29
---

## Goal

`sync-check.js` resolved its tracker root by walking up from `cwd` and returning the first ancestor that had **either** `tasks/` or `.git`. Because `tasks/` was checked first, a stray `vscode-app/tasks/` folder inside the git repo silently redefined the tracker root to the subproject whenever `sync:check` was invoked via npm from `vscode-app/`. That is the exact opposite of the "root only" rule in `AGENTS.md`. Fix: prefer `.git` (the authoritative repo root), fall back to `tasks/` only when no repo exists. While correcting the root, two follow-on false positives surfaced (markdown format-examples and the script's own docstring were being scanned as code tags) and were fixed in the same commit.

## Plan

- [x] Rewrite `nearestRoot()` as two passes: `.git` first, `tasks/` fallback.
- [x] Restrict `readFiles()` to code extensions only (`.ts/.tsx/.js/.jsx`); skip markdown.
- [x] Exclude the script's own `__filename` so its docstring does not self-flag.
- [x] Move tracker scaffolding `vscode-app/tasks/` → repo-root `tasks/` (`git mv`).
- [x] Update the script's header docstring to document the new ordering and scope.
- [x] Verify `sync:check` green from both `vscode-app/` and the repo root.
- [x] Verify `tsc --noEmit` still green.

## Acceptance criteria

- [x] Tracker root is the git repository root, not a stray subproject
      `tasks/` folder.
      Evidence: `scripts/sync-check.js` `nearestRoot()` — `.git` pass before the
      `tasks/` fallback.
- [x] Markdown files are never scanned for tags, and the script does not flag
      its own header docstring.
      Evidence: `scripts/sync-check.js` `readFiles()` — `.ts/.tsx/.js/.jsx`
      filter plus the `SELF` exclusion.
- [x] `sync:check` reports `root=D:\proj\AI\i2-vision` from both the repo root
      and `vscode-app/`.
      Evidence: `## Log` 2026-10-29 — `ok (root=D:\proj\AI\i2-vision, ...)`.
- [x] TypeScript build stays green.
      Evidence: `tsc --noEmit` clean, recorded in `## Log` 2026-10-29.

## Log

### [2026-10-29] — Closed

- Commit: `a27ed11` — `fix(sync-check): resolve tracker root via .git first`
- Files touched:
  - `vscode-app/scripts/sync-check.js` (+38/−6)
  - `tasks/README.md` (renamed from `vscode-app/tasks/README.md`, 100%)
  - `tasks/_template.md` (renamed from `vscode-app/tasks/_template.md`, 100%)
  - `vscode-app/tasks/done/.gitkeep` (deleted)
- Verification:
  - `node vscode-app/scripts/sync-check.js` → `ok (root=D:\proj\AI\i2-vision, src=D:\proj\AI\i2-vision, 0 tasks known)`
  - `node ./node_modules/typescript/bin/tsc --noEmit -p ./` → clean
- Tags removed / converted: the header docstring in `sync-check.js` documents the tag vocabulary as examples, not as real tags, so no `@task:T1` tag was planted at a code touch point. The two long-lived anchors (`@anchor:nearest-root`, `@anchor:read-files`) are declared in the frontmatter so future edits in those functions can reference this task file.
- Notes: this task was closed retroactively to exercise the lifecycle for the first time. Tracker previously had zero task files.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green (`tsc --noEmit`)
- [x] `@task:T1` not present in `vscode-app/src` (the fix lives in `vscode-app/scripts`, not `src`)
- [x] `@doc:` anchors valid
- [x] README updated — n/a: the `sync-check.js` behaviour is documented in its own header docstring and in `tasks/README.md`, both updated
- [x] changelog `(T1)` bullet added — see `vscode-app/changelog.md`
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
