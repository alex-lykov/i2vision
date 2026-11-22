---
id: T25
title: "Implement smart_search as IntelliJ-style Search Everywhere"
type: feat
status: in-progress         # pending | in-progress | blocked | done
priority: P1
progress: 10
docs:
  - README.md#smart_search
  - changelog.md#unreleased
tags:
  - "@task:T25"
created: 2026-11-21
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

`smart_search` is wired into the agent tool list, but only its **symbol** half
uses a VS Code index: `searchText()` scans whatever first 100 files
`workspace.findFiles('**/*')` returns (`openTextDocument` + in-process regex),
so on a real repo it reports "No results found" for strings that are plainly in
the source tree, and a literal query containing regex metacharacters
(`getTools(`, `a*b`, `[tooling]`) throws, is swallowed, and returns `[]`. The
cache invalidates only on **save** — file create / delete / rename / branch
switch are invisible — and its keys omit the `limit`, the workspace root, so
results are both stale and cross-contaminated in a multi-root workspace.

Turn the tool into a real **Search Everywhere** for the agent: one query that
returns ranked *symbols + files + text occurrences* the way IntelliJ's Search
Everywhere does, backed by VS Code's own index
(`workspace.findTextInFiles` — ripgrep, `search.exclude` / `.gitignore` aware)
and a maintained file-name index, with IntelliJ-style fuzzy scoring
(camelCase humps, path segments, word boundaries), correct 1-based line
numbers, incremental cache invalidation on every filesystem event, and the
option to search only one category.

Outcome: an agent on any provider can ask "where is X" and get a precise,
token-bounded answer in one call — and the tool is genuinely integrated:
available on native providers (`tools[]`) and prompt providers (catalog), with
the `getTools()` filtering path made consistent so no state-dependent branch can
silently drop or bypass it.

## Facts verified before planning (do not re-derive)

**Current implementation** (`vscode-app/src/searchProvider.ts`, 583 lines, no
test file exists anywhere for it):

- `searchSymbols()` calls `vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', query)`
  (`:176`) — the only real index in the tool.
- `searchText()` is a naive scan: `workspace.findFiles(include, exclude, 100)`
  (`:238-242`) then `workspace.openTextDocument(uri)` per file (`:253`) and a
  per-line regex (`:257-274`). **`workspace.findTextInFiles` is called nowhere in
  `src/`** (grep returns only docs).
- `const regex = new RegExp(pattern, options.isRegex ? undefined : 'i')`
  (`:246`): `isRegex: false` only changes the flags, so the pattern is still
  compiled as a regex. A literal query with `(` `[` `*` throws, the outer
  `try/catch` (`:283-286`) returns `[]`, and the tool answers "No results
  found".
- `searchFiles()` builds `**/*${query}*` unescaped (`:308`); its cache key is
  `provider:query:version` with **no `limit`** (`:300`) and no workspace root.
- Cache: module-level `LRUCache(100)` (`:113`), key
  `` `${provider}:${query}:${lastWorkspaceVersion}` `` (`:115`), invalidated by
  `onDidSaveTextDocument` (debounced 1 s, `:126-134`) and
  `onDidChangeWorkspaceFolders` (`:149`). No listener for
  `onDidCreateFiles` / `onDidDeleteFiles` / `onDidRenameFiles`.
- `mergeAndRank()` dedupes symbols/text by `file:line` (`:370`, `:388`) but file
  hits by `file` (`:405`), so the same file can be listed twice.
- `compressResults()` mutates the ranked objects (`:464-469`) and truncates
  snippets to 120 chars, discarding the ±1 line of context collected at
  `:263-265`.
- `SmartSearchOptions.kind` exists (`:56`) and `searchSymbols` honours it, but
  the tool schema (`FileTools.ts:426-436`) never exposes it.
- `initializeSearchProvider` is imported in `FileTools.ts:4` and never used
  there (it is called from `extension.ts:101`).
- Answer formats: `formatSmartSearchResults()` (`:543-582`) prints
  `📄 path` / `🔷 kind: name (Lline)` / `Lline: text` / `📁 filename match`.

**Integration points**

- Tool definition: `src/agent/tools/builtin/FileTools.ts:421-469`
  (`name: 'smart_search'`, `category: 'search'`, `isReadOnly: true`), exported
  via `builtin/index.ts:7`, registered by `AgentBridge.ts:516`.
- `AgentBridge.getTools()` applies `isToolUsable()` + layer filter only on the
  `all` path (`AgentBridge.ts:918-919`). The `fix_only` (`:922-926`),
  `read_only` (`:928-932`) and `action_only` (`:934-940`) branches return
  registry lists directly and bypass both. Today every state maps to
  `undefined`, so this is latent, not active.
- `ToolConfigLoader` `disabled:` entries only log (`ToolConfigLoader.ts:132-137`);
  only `overrides.<tool>.enabledPerLayer` is applied (`:153-156`).
- `ToolCategory` already includes `'search'` (`src/agent/tools/ToolTypes.ts:7`).
- After T24, visibility is `isToolUsable()` (`AgentBridge.ts:947`) and request
  shape is `composeToolRequest()` (`src/providers/ToolRequestComposer.ts`):
  native providers get `tools[]`, prompt providers get the JSON catalog. No
  provider-specific work is needed for a new client-side tool.

**Toolchain constraints (verified, do not fight them)**

- `node_modules/@types/vscode/index.d.ts` is a **trimmed VS Code 1.120 stub**:
  it has `findFiles` (`:14100`), `createFileSystemWatcher` (`:14081`),
  `onDidCreateFiles`/`onDidDeleteFiles`/`onDidRenameFiles`
  (`:14427`/`:14451`/`:14475`), `SymbolInformation` (`:3533`), `SymbolKind`
  (`:3411`), `executeCommand` (`:11025`) and `RelativePattern` (`:2295`), but
  **no `findTextInFiles` and no `TextSearchQuery` / `TextSearchOptions` /
  `TextSearchResult`**. `engines.vscode` is `^1.90.0` and the runtime API exists
  (since 1.42), so this is a typings gap, not a runtime gap.
- Never patch `node_modules`. Add one typed adapter with runtime feature
  detection, e.g.
  `const ws = vscode.workspace as unknown as { findTextInFiles?: (...) => Thenable<...> }`
  (or a `src/types/vscode-text-search.d.ts` module augmentation with local names).
- Tests: `jest.config.js` uses `ts-jest`, `roots: src`,
  `testMatch: **/__tests__/**/*.test.ts`. `tsconfig.json` excludes
  `src/**/__tests__/` from the build. Tests that touch `vscode` use
  `jest.mock('vscode', () => ({...}), { virtual: true })` (see
  `src/agent/__tests__/searchRequestComposition.test.ts:26-54`).
- Canonical checks: `node ./node_modules/typescript/bin/tsc --noEmit -p ./`,
  `node ./node_modules/jest/bin/jest.js <path> --verbose`,
  `npm run sync:check`.

## Decisions

### [2026-11-21] Cache scope: global per workspace root, session overlays

`smart_search` results are a pure function of `(workspace content, query,
options)`, so the cache is **not** session-scoped. One `SearchService` instance
per workspace root owns the file index, the query cache and the in-flight
promises; it is created in `initializeSearchProvider(context)` and disposed with
the context.

Why not per session: `AgentTabManager` keeps one `AgentBridge` per tab
(`AgentTabManager.ts:444`, tabs in a `Map` at `:107`), and the tool registry is
per bridge — a session-scoped cache would duplicate the file index N times, miss
on the same query asked from another tab, and cannot dedupe concurrent
identical queries. Why not persisted across restarts: no reliable invalidation
for external writers / branch switches, so a stale "No results found" is worse
than a cold index.

What stays session-scoped and is applied **after** the cache read (never stored
in the cached entry):

| Layer | Scope |
|---|---|
| file-name index, query → ranked results, in-flight promises | global per root |
| active-file boost, "recently surfaced" suppression | session |
| remaining token budget / per-turn caps | session (`AgentBridge` state) |

Invalidation is generation-based: the key is
`` `${root}|${generation}|${category}|${query}|${optionsDigest}` `` and an fs
event bumps `generation`, so stale entries become unreachable and die by LRU —
no O(n) `clear()` during an in-flight query. Sources: save (debounced, external
editors), `onDidCreateFiles` / `onDidDeleteFiles` / `onDidRenameFiles`,
`createFileSystemWatcher('**/*')`, a direct `invalidate()` call from
`AgentBridge` when its own `apply_edits` / `write_file` touched a path, folder
changes, and `files.exclude` / `search.exclude` / `.gitignore` edits.

The cache is **injectable**, not a module singleton like today
(`searchProvider.ts:113`): tests construct their own `SearchService` with a
mocked `vscode`, which removes the cross-test bleed the singleton causes.

## Plan

### 1. Split the module: pure core + VS Code adapters

Create `src/agent/tools/search/` so the ranking/scoring/formatting logic is
unit-testable without the extension host, and keep
`src/searchProvider.ts` as a thin re-export facade (so `FileTools.ts:4` and
`extension.ts:18` keep working).

> **Cache scope is decided — see [Decisions](#decisions):** global content cache
> + file index per workspace root, session state applied as an overlay after the
> read, generation-based invalidation. Do not re-open this while implementing.

- [x] `SearchService.ts` — one instance per workspace root, created by
      `initializeSearchProvider(context)` and disposed with the context; owns
      the index, the cache, the watchers and the in-flight map. Expose
      `getSearchService()` / `setSearchService(service | undefined)` for tests
      instead of the current module-level singleton (`searchProvider.ts:113`),
      which leaks state across test files and cannot be reset.
- [x] `fuzzyMatch.ts` — IntelliJ-style scorer:
      `fuzzyMatch(query, text, { caseSensitive }) -> { score, positions } | null`.
      Bonuses: exact match > prefix > camelCase/hump > word boundary
      (after `/ \ _ - .` space) > consecutive; penalties: longer text, deeper
      path, skipped leading segments. Must handle `AET` → `AgentBridgeEventTest`.
- [x] `resultCache.ts` — `LRUCache` (reuse the current implementation) plus a
      **generation counter**: the key is
      `` `${root}|${generation}|${category}|${query}|${optionsDigest}` `` and an
      fs event only bumps `generation` (old entries become unreachable and die
      by LRU). No `clear()` on the hot path, no race with an in-flight query —
      its result is written under the generation it started with. `optionsDigest`
      must cover `limit`, `kind`, `include`, `exclude`, `isRegex`,
      `caseSensitive`, `isWordMatch`.
- [x] `fileIndex.ts` — file-name index: build once with
      `workspace.findFiles('**/*', undefined, MAX_FILES)` (default excludes
      apply), keep `{ fsPath, relativePath, fileName }`; update incrementally
      from `onDidCreateFiles` / `onDidDeleteFiles` / `onDidRenameFiles` and a
      `createFileSystemWatcher('**/*')` (covers changes that bypass the editor);
      per-folder buckets for multi-root. Expose `searchFiles(query, limit)`.
- [x] `textSearch.ts` — feature-detected `findTextInFiles` adapter:
      normalized `TextSearchQuery` (`pattern`, `isRegExp`, `isCaseSensitive`,
      `isWordMatch`), options (`include`, `exclude`, `maxResults`,
      `useIgnoreFiles: { local: true, global: true, dynamic: true }`,
      `previewOptions`), collect matched URIs; then open only those files to
      compute real **1-based line numbers** and ±1 line snippets. Literal
      (non-regex) pattern is escaped once, in one helper.
      Fallback (API absent): `findFiles` + bounded scan with the same escaping,
      an explicit file cap and a `truncated` flag — never a silent 100-file sample.
- [x] `symbolSearch.ts` — `executeWorkspaceSymbolProvider`, normalizing both
      `SymbolInformation` and (nested) `DocumentSymbol` shapes to
      `{ name, kind, container, file, line }`; `kind` filter; cache per
      generation; optional merge of `executeDocumentSymbolProvider` for open
      dirty documents.
- [x] `smartSearch.ts` — orchestrator: run requested categories in parallel
      with per-category limits (symbols 40 %, text 40 %, files 20 %), rank with
      `fuzzyMatch`, dedupe by `file:line` and by `file` across categories,
      compress to the token budget, and produce a `SmartSearchResponse` that
      records `cached`, `truncated`, `perCategory` counts. Cache reads and
      writes go through `SearchService`; session boosts are an argument applied
      after the read, never part of the cached row.

### 2. Ranking, compression, formatting

- [x] Ranking: category base weights (symbol 0.95 / text 0.80 / file 0.65) ×
      `fuzzyMatch` score, plus boosts for the active file (if any), recently
      surfaced results (small LRU), and kind priority
      (class/interface/function > field/variable).
- [x] `compressResults()`: no mutation of inputs; keep the ±1 line of context;
      truncate only when the budget requires it; return `truncated` +
      `narrowingHint` (query with `include`/`isRegex` hint).
- [x] `formatSmartSearchResults()`: grouped by file, `relativePath`, real line
      numbers, symbol kind + container, and one line naming the category counts
      so the model can tell "no symbols but 3 text hits" from "nothing at all".

### 3. Tool definition and integration

- [x] `FileTools.ts` `smart_search` schema: add `category`
      (`all | symbols | files | text`), `kind` (symbol kind name), `isWordMatch`,
      `caseSensitive`; keep `query`, `limit`, `budget`, `include`, `exclude`,
      `isRegex`; description must say it searches symbols + file names + text
      occurrences via VS Code's index; drop the dead `initializeSearchProvider`
      import.
- [x] `extension.ts`: keep one `initializeSearchProvider(context)` call; it must
      set up the watchers (save debounced 500 ms; create/delete/rename
      immediate) and dispose them with the context.
- [x] `AgentBridge.getTools()`: apply `isToolUsable()` + the layer filter on
      **every** branch (`fix_only`, `read_only`, `action_only` too) by filtering
      once before the branch split. `smart_search` must appear for native and
      prompt providers alike; no provider-name branch is added.

### 4. Correctness

- [x] Escape literal patterns and globs; `isRegex: true` with an invalid regex
      returns an explicit `error: 'INVALID_REGEX'` result instead of `[]`.
- [x] Cache: bump the generation on save / create / delete / rename / folder
      change **and** on `files.exclude` / `search.exclude` / `.gitignore`
      changes; include the workspace root and `limit` in keys.
- [x] Precise invalidation on the extension's own writes: `apply_edits`,
      `write_file` and the build/terminal tools call
      `SearchService.invalidate(paths?)` directly instead of waiting up to 1 s
      for the save debounce, which then covers only external editors.
- [x] Multi-root: index and keys per folder; results carry paths relative to
      their own folder.
- [x] Observability: one log line per call —
      `[smart_search] q="…" cat=… symbols=N text=N files=N hits=N cached=… ms=…`.

### 5. Tests

- [x] `src/agent/tools/search/__tests__/fuzzyMatch.test.ts` — exact/prefix/hump/
      boundary/consecutive scoring, case sensitivity, positions, no-match.
- [x] `__tests__/resultCache.test.ts` — LRU eviction, generation bump makes old
      entries unreachable without clearing, key includes root/limit/options,
      an in-flight write under the previous generation is not served.
- [x] `__tests__/patternEscaping.test.ts` — `getTools(`, `a*b`, `[tooling]`,
      `a.b` match literally; `isRegex: true` keeps regex semantics.
- [x] `__tests__/textSearch.test.ts` (mocked `vscode`) —
      `findTextInFiles` is called with the expected query/options when present;
      fallback path used when absent; real 1-based line numbers from mocked
      document text; `maxResults` respected.
- [x] `__tests__/fileIndex.test.ts` (mocked `vscode`) — index built once for two
      queries; create/delete/rename events update it; multi-root buckets.
- [x] `__tests__/smartSearch.test.ts` (mocked primitives) — category filters,
      ranking order, dedupe across categories, budget/truncation, cache hit
      (spy call count 1) and invalidation after a simulated create event.
- [x] `__tests__/searchService.test.ts` (mocked `vscode`) — one service per
      workspace root: a query issued through the second consumer is a cache hit
      (spy count 1); `setSearchService(undefined)` resets state between tests;
      `dispose()` removes every watcher subscription.
- [x] `src/agent/__tests__/smartSearchTool.test.ts` — tool definition shape
      (new params, `category: 'search'`, `isReadOnly`), invalid args, and that a
      literal metacharacter query returns matches rather than "No results".
- [x] Guard: `getTools()` applies `isToolUsable` + layer filter on the
      `read_only` / `fix_only` branches (regression for the current bypass).

### 6. Docs

- [x] `README.md#smart_search` — parameters table incl. `category` / `kind` /
      `isWordMatch` / `caseSensitive`; state which APIs back it.
- [x] `docs/architecture/tool-system.md` "Smart Search Provider" — replace the
      `findTextInFiles` claim with the real pipeline (index → prefilter →
      per-file line resolution), document the cache/invalidation model and the
      module split. Add the new files to the module tree at the top of the file.
- [x] `changelog.md` `## [Unreleased]` — `(T25)` bullet describing the observable
      change (text search hits files beyond the first 100, literal queries work,
      file create/delete is visible immediately).
- [x] Code tags: `@task:T25` at every touch point while in progress; convert to
      `@anchor:smart-search-pipeline` / `@doc:README.md#smart_search` at close.

## Acceptance criteria

- [x] AC1 — IntelliJ-style matching: `fuzzyMatch` ranks camelCase humps
      (`AET` → `AgentBridgeEventTest`), path-segment and word-boundary matches
      above scattered substrings, and respects `caseSensitive`
      (evidence: `src/agent/tools/search/__tests__/fuzzyMatch.test.ts`).
- [x] AC2 — Text search uses the real VS Code index: with
      `workspace.findTextInFiles` present, a text query calls it with
      `include`/`exclude`/`maxResults`/`useIgnoreFiles` and does **not** fall
      back to the 100-file scan (evidence: `textSearch.test.ts` asserts
      `useIgnoreFiles`, `maxResults: 5` and `includes: '**/*.ts'`;
      `src/agent/tools/search/textSearch.ts:135-210`).
- [x] AC3 — Literal queries are safe: `smart_search("getTools(")`,
      `"a*b"`, `"[tooling]"` return matches instead of "No results found"; an
      invalid regex under `isRegex: true` returns an explicit error
      (evidence: `patternEscaping.test.ts`; `smartSearchTool.test.ts` →
      `INVALID_REGEX`; `searchProvider.ts` → `escapeRegExp`).
- [x] AC4 — Cache is correct and shared: one instance per workspace root
      (two consumers share one index and one query cache, so a query issued by
      the second consumer is a hit after the first asked it); save, create,
      delete and rename each bump the generation; the key includes the workspace
      root and `limit`; a repeated query is served from cache and a post-create
      query is not (evidence: `resultCache.test.ts`,
      `searchService.test.ts` ("serves a query issued by a second consumer from
      the shared cache"), `smartSearch.test.ts` spy counts + limit-in-key case).
- [x] AC5 — Results carry real 1-based line numbers and ±1 line context, so a
      text hit can be passed straight to `apply_edits`
      (evidence: `textSearch.test.ts` (`snippet` contains line4/line6 and the
      match line), `smartSearch.test.ts` → "reports real 1-based line numbers").
- [x] AC6 — Category and kind filtering work end to end: `category: 'symbols'`
      returns no text/file rows, and the `kind` filter reaches the symbol
      primitive (evidence: `smartSearch.test.ts` → "searches only the requested
      category"; `smartSearchTool.test.ts` → `category` enum + `kind`
      forwarded).
- [x] AC7 — Integration is provider-agnostic: `smart_search` appears in the tool
      list for a native profile (`deepseek` → `tools[]`) and a prompt profile
      (`free-deepseek` → catalog), and `getTools()` applies `isToolUsable()` +
      layer filter on the `read_only`/`fix_only` branches too
      (evidence: `src/agent/__tests__/toolVisibilityPipeline.test.ts`;
      `AgentBridge.ts` `pick()` / `readNames` branches; T24 composer helpers).
- [x] AC8 — Docs match code: no doc claims `findTextInFiles` unless the code
      calls it; README parameters and the architecture section describe the
      shipped pipeline (evidence: `vscode-app/README.md#smart_search`,
      `vscode-app/docs/architecture/tool-system.md` "Smart Search Provider",
      `vscode-app/changelog.md` `(T25)`).
- [x] AC9 — `tsc --noEmit`, the new suites and `sync:check` exit 0
      (evidence: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` exit 0;
      7 search suites + `smartSearchTool.test.ts` + `toolVisibilityPipeline.test.ts`
      green; `npm run sync:check` → `sync:check ok`. Note
      `no-provider-name-branches.test.ts` keeps its pre-existing
      `builtinSettings.ts` failure — out of scope, not masked).

## Risks and non-goals

- **Non-goal:** an IntelliJ *Actions* tab (running VS Code commands by name).
  The agent has no safe way to invoke arbitrary workbench commands; keep the
  categories to symbols / files / text.
- **Non-goal:** replacing `search_files`. Both stay; `smart_search` is the
  preferred tool per its description. Deprecation would be a separate task.
- **Non-goal:** a webview quick-pick UI. This is the agent-facing tool only.
- **Non-goal:** vendoring ripgrep or adding a runtime dependency. Use only the
  VS Code API plus Node's `fs` for the file index.
- **Non-goal:** persisting the cache across restarts. A branch switch or an
  external writer cannot be detected reliably, and a stale "No results found"
  costs more than a cold index build.
- **Risk:** the typings stub has no `findTextInFiles`. Do not patch
  `node_modules`; use one typed adapter with feature detection so `tsc` stays
  green and a future typings upgrade does not break the build.
- **Risk:** `executeWorkspaceSymbolProvider` only returns symbols for languages
  with a registered provider. Do not present an empty symbol result as "no such
  symbol" when text/file hits exist — the category counts line must say which
  categories were searched.
- **Risk:** opening matched documents to compute line numbers could be slow on a
  huge result set. Bound it by `limit`/`budget` and cache the normalized result
  per generation.
- **Risk:** the file index can be large (100 k+ files). Cap it (`MAX_FILES`,
  default 20 000), honour default excludes, and log when the cap is hit.
- **Risk:** tool availability must not regress on prompt-channel providers: the
  JSON catalog entry has to stay compact enough to fit the prompt budget.

## Log

### [2026-11-21] — Caching scope decided (planning)
- one global (per workspace root) content cache + file index, owned by a
  `SearchService` instance created in `initializeSearchProvider(context)` and
  injected for tests; session-only data (active-file boost, recently surfaced
  set, token budget) is applied after the cache read, never stored in entries
- invalidation by generation counter (no O(n) clear, no in-flight race), watchers
  for save/create/delete/rename/folders, direct invalidate on the extension’s
  own writes; no persistence across restarts
- no code yet

### [2026-11-21] — Created
- scaffolded with `scripts/task-new.js`
- recorded the current implementation's gaps (100-file text sample, unescaped
  patterns, save-only cache invalidation, missing `limit`/root in keys, no
  `kind` in the schema) so they are not re-derived
- recorded the toolchain constraint: `@types/vscode` is a trimmed 1.120 stub
  without `findTextInFiles`, so the adapter must feature-detect
- chose a module split (`agent/tools/search/*` pure core + adapters) so ranking,
  caching and escaping are unit-testable without the extension host
- no code changes yet; `@task:T25` tags will be planted at each touch point when
  implementation starts

### [2026-11-22] — Verified live, three result-shape defects fixed
- probe report from a real agent session found: (1) `files` category ignored
  `include`/`exclude`; (2) a bounded/capped text search printed `Showing N of N`
  as if exhaustive; (3) hit paths mixed `vscode-app/src/...`, `agent/...` and a
  bare basename in one response. Note `findTextInFiles` is absent in that host,
  so only the fallback path was exercised there.
- fix (3): `workspaceRelativePath()` in `smartSearch.ts` normalizes every row to
  the owning workspace folder (folder name prefixed in multi-root), replacing the
  longest-common-prefix rendering that produced basenames.
- fix (1): new `pathMatching.ts` (pure glob → RegExp, `src/` shorthand for the
  subtree); `FileIndex.search` takes `include`/`exclude` per query; the fallback
  scan passes `include` to `findFiles`.
- fix (2): `SmartSearchResponse.textTruncated` (from `TextSearchOutcome.truncated`)
  makes `formatSmartSearchResults` print `≥N` and `text scan incomplete`.
- tests: `fileIndex.test.ts` (include/exclude, single build), `textSearch.test.ts`
  (include forwarded to the fallback), `smartSearch.test.ts` (path normalization,
  multi-root prefix, lower-bound header). `tsc --noEmit` and the 3 suites green.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T25` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T25)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
