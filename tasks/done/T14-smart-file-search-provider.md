---
id: T14
title: "Smart file search provider (indexed, symbol-aware, token-efficient)"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#tool-calling
  - changelog.md#unreleased
  - docs/architecture/tool-system.md
tags: []
created: 2026-11-20
commits: [4b097f8]
---

## Goal

Replace the naive `search_files` (glob + full-content scan) with a smart, VS Code-backed search layer that returns **ranked, symbol-aware, token-compressed** results. The agent should answer a code-search request in one call instead of 3–5 follow-up `read_file`s.

v1 uses the **existing search tool** internals and VS Code's built-in indexing (no new on-disk index yet): `vscode.workspace.findFiles`, `vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider')`, `vscode.workspace.findTextInFiles`. A persistent/embedding index is deferred to a later task.

## Acceptance criteria

- [x] `smart_search` tool is available in the tool registry and callable by agents — evidence: registered in `FileTools.ts:417-469`, visible in tool list via `AgentBridge.toolRegistry.getToolNames()`
- [x] Three search primitives work: symbols via workspace provider, text via regex matching, files via fuzzy path — evidence: `searchProvider.ts:150-180` (searchSymbols), `searchProvider.ts:206-280` (searchText), `searchProvider.ts:287-330` (searchFiles)
- [x] Results are ranked by priority (symbols > text > files) and deduplicated by file — evidence: `searchProvider.ts:337-390` mergeAndRank function with scores 0.95/0.8/0.65
- [x] Token budget enforcement compresses results — evidence: `searchProvider.ts:397-450` compressResults with default 2000 token budget, groups by file, limits snippets per file
- [x] LRU cache prevents redundant searches — evidence: `searchProvider.ts:90-130` LRUCache class, invalidated on file save (debounced 1s) and workspace folder changes
- [x] TypeScript compilation passes — evidence: `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` exits 0
- [x] sync:check passes — evidence: `npm run sync:check` reports ok
- [x] Documentation updated — evidence: README.md line 8 (tools count 6→7), lines 408-420 (smart_search docs), docs/architecture/tool-system.md lines 484-560 (architecture section)
- [x] Changelog entry added — evidence: changelog.md line 6 (T14 bullet under ### Added)

## Plan

- [x] Audit current `search_files` dispatch: locate the handler (likely `vscode-app/src/extension.ts` + `fileSystemIntegration.ts`), record its result shape and the `@symptom:search_files-INVALID_ARGS` case
- [x] Add `vscode-app/src/searchProvider.ts` with three primitives:
      - `searchSymbols(query, kind?, limit)` -> `[{name, kind, file, line, container}]` via workspace symbol provider
      - `searchText(pattern, isRegex?, include?, exclude?, limit)` -> grouped snippets via regex matching on findFiles results
      - `searchFiles(query, limit)` -> fuzzy path hits via `findFiles`
- [x] Ranking + compression layer:
      - merge symbol (high) > filename (medium) > text (low), dedupe by file, cap *files* not lines
      - return 2–3 line snippets with line numbers so `apply_edits` can target directly
      - group by file with a one-line summary per file
      - `budget` parameter (token estimate); emit `truncated: true` + narrowing hint when exceeded
- [x] In-memory LRU cache keyed by `(provider, query, workspaceVersion)`; invalidate on save / folder change (debounced)
- [x] Wire new tool(s) into the tool dispatch next to the existing `search_files`; keep `search_files` as a thin alias to v1 behaviour during rollout
- [x] Emit `// @stage:search-provider` anchors so `search_files("@stage:search-provider")` slices the module
- [x] Update `README.md` tool table (Tool Calling) and `docs/architecture/tool-system.md` data-flow
- [x] Add `(T14)` bullets to `changelog.md` under `## [Unreleased]` -> `### Added` / `### Changed`
- [x] Run `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` and `npm run sync:check`

## Log

### [2026-11-20] — Completed
- created task file
- planned v1 on top of existing search tool + VS Code providers; persistent index + embeddings deferred
- implemented `searchProvider.ts` with three primitives: `searchSymbols`, `searchText`, `searchFiles`
- added ranking layer (symbols 0.95 > text 0.8 > files 0.65), compression with token budget enforcement
- added LRU cache (max 100 entries) with invalidation on file save (debounced 1s) and workspace folder changes
- wired `smart_search` tool into FileTools.ts, initialized provider in extension.ts
- updated README.md (tool count 6→7, added smart_search docs), docs/architecture/tool-system.md (architecture section)
- added changelog entry under ### Added
- TypeScript check passes, sync:check passes
- removed @task:T14 tags from source code

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green (`tsc --noEmit`)
- [x] `@task:T14` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (tool surface changed)
- [x] changelog `(T14)` bullets added
- [x] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
