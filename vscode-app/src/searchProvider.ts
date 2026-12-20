/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Facade for the `smart_search` pipeline.
 *
 * The implementation lives in `src/agent/tools/search/` as a pure core plus
 * thin VS Code adapters:
 *
 *   fuzzyMatch          IntelliJ-style scoring (pure)
 *   resultCache         generation-based LRU cache (pure)
 *   patternEscaping     literal/regex/glob escaping (pure)
 *   fileIndex           file-name index, updated from fs events
 *   symbolSearch        language-server workspace symbols
 *   textSearch          workspace text search (`findTextInFiles`) + fallback
 *   smartSearch         orchestrator, ranking, compression, formatting
 *
 * This module keeps the historical exports (`smartSearch`,
 * `formatSmartSearchResults`, `initializeSearchProvider`, …) so existing
 * importers keep working, and owns the cache invalidation watchers:
 * save (debounced), create / delete / rename (immediate) and workspace-folder
 * changes (full reset). A change the extension makes itself can call
 * `invalidateSearchCache()` directly instead of waiting for the debounce.
 *
 * (`@anchor:smart-search-pipeline`) (`@doc:README.md#smart_search`)
 *
 */

import * as vscode from 'vscode';
import {
  getSearchService,
  SearchService,
} from './agent/tools/search/smartSearch';
import type { SmartSearchOptions, SmartSearchResponse } from './agent/tools/search/types';

export {
  CATEGORY_WEIGHT,
  compressResults,
  formatSmartSearchResults,
  getSearchService,
  mergeAndRank,
  SearchService,
  setSearchService,
} from './agent/tools/search/smartSearch';
export { fuzzyMatch, fuzzyScore } from './agent/tools/search/fuzzyMatch';
export { escapeGlob, escapeRegExp, safeRegExp } from './agent/tools/search/patternEscaping';
export { InvalidRegexError, searchTextOccurrences, supportsTextIndex } from './agent/tools/search/textSearch';
export { ResultCache } from './agent/tools/search/resultCache';
export { FileIndex } from './agent/tools/search/fileIndex';
export { searchSymbols } from './agent/tools/search/symbolSearch';
export type {
  FileSearchResult,
  RankedSearchResult,
  SearchCategory,
  SmartSearchOptions,
  SmartSearchResponse,
  SymbolSearchResult,
  TextSearchOutcome,
  TextSearchResult,
} from './agent/tools/search/types';

const SAVE_DEBOUNCE_MS = 500;

let invalidationTimer: NodeJS.Timeout | null = null;

/** Mark every cached result stale and re-index on the next query. */
export function invalidateSearchCache(service: SearchService = getSearchService()): void {
  if (invalidationTimer) {
    clearTimeout(invalidationTimer);
    invalidationTimer = null;
  }
  service.invalidate();
}

function scheduleInvalidation(): void {
  if (invalidationTimer) clearTimeout(invalidationTimer);
  invalidationTimer = setTimeout(() => {
    invalidationTimer = null;
    getSearchService().invalidate();
  }, SAVE_DEBOUNCE_MS);
  // Never keep the extension host alive for a cache timer.
  if (typeof invalidationTimer.unref === 'function') invalidationTimer.unref();
}

/**
 * Wire cache/index invalidation to the editor lifecycle.
 * Call once during extension activation; listeners are disposed with `context`.
 */
export function initializeSearchProvider(context: vscode.ExtensionContext): void {
  const service = getSearchService();

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(() => scheduleInvalidation()),
  );

  context.subscriptions.push(
    vscode.workspace.onDidCreateFiles?.((event: any) => service.onFilesCreated(event?.files ?? [])),
  );

  context.subscriptions.push(
    vscode.workspace.onDidDeleteFiles?.((event: any) => service.onFilesDeleted(event?.files ?? [])),
  );

  context.subscriptions.push(
    vscode.workspace.onDidRenameFiles?.((event: any) => service.onFilesRenamed(event?.files ?? [])),
  );

  // A change that bypasses the editor APIs (external tool, git checkout) still
  // has to be visible; the watcher covers it with a debounced invalidation.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate((uri: any) => service.onFilesCreated([uri])),
    watcher.onDidDelete((uri: any) => service.onFilesDeleted([uri])),
    watcher.onDidChange(() => scheduleInvalidation()),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => service.resetIndex()),
  );

  // Exclude patterns change what `findFiles` returns, so the file index and
  // every cached answer are stale even though no file was touched.
  // (`@anchor:smart-search-pipeline`)
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event: any) => {
      const keys = ['files.exclude', 'search.exclude', 'search.useIgnoreFiles'];
      if (keys.some((key) => event?.affectsConfiguration?.(key))) {
        service.resetIndex();
      }
    }),
  );

  context.subscriptions.push({
    dispose: () => {
      if (invalidationTimer) {
        clearTimeout(invalidationTimer);
        invalidationTimer = null;
      }
    },
  });
}

/** Run a Search Everywhere query against the shared service. */
export async function smartSearch(
  query: string,
  options: SmartSearchOptions = {},
  log?: (msg: string) => void,
): Promise<SmartSearchResponse> {
  return getSearchService().smartSearch(query, options, log);
}
