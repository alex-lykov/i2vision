/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * `smart_search` orchestrator — Search Everywhere for the agent.
 *
 * Combines the three primitives (symbols from the language-server index, text
 * occurrences from the workspace search engine, file names from a maintained
 * index), ranks them IntelliJ-style, compresses to a token budget and formats a
 * compact result the model can act on directly.
 *
 * Scope decision: the result cache and the file index are **global per
 * workspace** (one `SearchService`), because a result is a pure function of
 * workspace content + query + options. Session-only concerns (active-file
 * boost, "already shown" suppression, remaining turn budget) are applied by the
 * caller after the read and are never stored in a cache entry.
 *
 * (`@anchor:smart-search-pipeline`)
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { FileIndex } from './fileIndex';
import { fuzzyScore } from './fuzzyMatch';
import { ResultCache } from './resultCache';
import { InvalidRegexError, searchTextOccurrences, supportsTextIndex } from './textSearch';
import { searchSymbols } from './symbolSearch';
import type {
  FileSearchResult,
  RankedSearchResult,
  SearchCategory,
  SmartSearchOptions,
  SmartSearchResponse,
  SymbolSearchResult,
  TextSearchOutcome,
  TextSearchResult,
} from './types';

/** Category base weights: a symbol beats a text hit, which beats a filename. */
export const CATEGORY_WEIGHT = { symbol: 0.95, text: 0.8, file: 0.65 } as const;

const DEFAULT_LIMIT = 15;
const DEFAULT_BUDGET = 2000;
const MAX_SNIPPETS_PER_FILE = 3;
const MAX_SNIPPET_LENGTH = 120;

// Per-primitive ceiling. The symbol provider (`executeWorkspaceSymbolProvider`)
// is the usual culprit: a language server that is still warming up — or absent,
// as for Kotlin/Java here — can leave the command pending indefinitely, which
// would block the whole agent loop until the 60s tool timeout. Bounding each
// primitive lets a hung provider degrade to "no hits in this category" instead.
const PRIMITIVE_TIMEOUT_MS = 15000;

/**
 * Race a promise against a timeout. On timeout (or rejection) the fallback is
 * returned so one stuck provider never blocks the search. `onTimeout` is called
 * once when the bound is hit.
 */
function withTimeout<T>(
  promise: Promise<T>,
  fallback: T,
  onTimeout?: () => void,
  ms: number = PRIMITIVE_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      onTimeout?.();
      resolve(fallback);
    }, ms);
    timer.unref?.();
  });
  return Promise.race([
    promise.catch((error) => {
      // Preserve the invalid-regex tool error; only swallow other failures.
      if (error instanceof InvalidRegexError) throw error;
      return fallback;
    }),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Merge the three categories into one ranked list.
 *
 * Dedupe is by `file:line` for symbol/text rows and by `file` for file rows, so
 * a file that already shows a concrete hit is not repeated as "filename match".
 */
export function mergeAndRank(
  symbols: SymbolSearchResult[],
  texts: TextSearchResult[],
  files: FileSearchResult[],
  limit: number,
  query: string,
  options: { caseSensitive?: boolean; activeFile?: string } = {},
): RankedSearchResult[] {
  const rows: RankedSearchResult[] = [];
  const seenLines = new Set<string>();
  const seenFiles = new Set<string>();
  const activeFile = options.activeFile;

  // Small enough that it can never lift a row across a category tier
  // (tiers are 0.95 / 0.80 / 0.65 apart).
  const boostActive = (file: string): number => (activeFile && file === activeFile ? 0.04 : 0);

  for (const symbol of symbols) {
    const key = `${symbol.file}:${symbol.line}`;
    if (seenLines.has(key)) continue;
    seenLines.add(key);
    seenFiles.add(symbol.file);
    const fuzzy = fuzzyScore(query, symbol.name, { caseSensitive: options.caseSensitive });
    rows.push({
      type: 'symbol',
      file: symbol.file,
      line: symbol.line,
      name: symbol.name,
      kind: symbol.kind,
      container: symbol.container,
      // Category tiers are ordered by construction (a symbol always outranks a
      // text hit of the same quality); fuzzy closeness orders within a tier.
      score: CATEGORY_WEIGHT.symbol + 0.05 * fuzzy + boostActive(symbol.file),
    });
  }

  for (const text of texts) {
    const key = `${text.file}:${text.line}`;
    if (seenLines.has(key)) continue;
    seenLines.add(key);
    seenFiles.add(text.file);
    const literal = query.trim().toLowerCase();
    const contains = text.text.toLowerCase().includes(literal) ? 0.05 : 0;
    rows.push({
      type: 'text',
      file: text.file,
      line: text.line,
      text: text.text,
      snippet: text.snippet,
      score: CATEGORY_WEIGHT.text + contains + boostActive(text.file),
    });
  }

  for (const file of files) {
    if (seenFiles.has(file.file)) continue;
    seenFiles.add(file.file);
    rows.push({
      type: 'file',
      file: file.file,
      score: CATEGORY_WEIGHT.file + 0.05 * clamp(file.score, 0, 1) + boostActive(file.file),
    });
  }

  rows.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0);
  });

  return rows.slice(0, limit);
}

/**
 * Compress ranked rows into the token budget.
 *
 * Does not mutate its input; keeps the ±1 line of context a text hit carries.
 */
export function compressResults(
  results: RankedSearchResult[],
  budget: number = DEFAULT_BUDGET,
  maxSnippetsPerFile: number = MAX_SNIPPETS_PER_FILE,
  maxSnippetLength: number = MAX_SNIPPET_LENGTH,
): { compressed: RankedSearchResult[]; truncated: boolean; narrowingHint?: string } {
  const byFile = new Map<string, RankedSearchResult[]>();
  const order: string[] = [];
  for (const result of results) {
    if (!byFile.has(result.file)) order.push(result.file);
    const bucket = byFile.get(result.file) ?? [];
    bucket.push(result);
    byFile.set(result.file, bucket);
  }

  const compressed: RankedSearchResult[] = [];
  let totalTokens = 0;
  let truncated = false;

  for (const file of order) {
    if (totalTokens >= budget) {
      truncated = true;
      break;
    }
    const bucket = (byFile.get(file) ?? []).slice(0, maxSnippetsPerFile);
    for (const original of bucket) {
      const row: RankedSearchResult = { ...original };
      let tokens = 20; // formatting overhead
      if (row.text) tokens += Math.ceil(row.text.length / 4);
      if (row.snippet) tokens += Math.ceil(row.snippet.length / 4);
      if (row.name) tokens += Math.ceil(row.name.length / 4);

      if (totalTokens + tokens > budget) {
        truncated = true;
        break;
      }
      // Truncate only when the budget demands it, and never mutate the input.
      if (row.text && row.text.length > maxSnippetLength) {
        row.text = row.text.substring(0, maxSnippetLength) + '...';
      }
      if (row.snippet && row.snippet.length > maxSnippetLength) {
        row.snippet = row.snippet.substring(0, maxSnippetLength) + '...';
      }
      compressed.push(row);
      totalTokens += tokens;
    }
    if (truncated) break;
  }

  return {
    compressed,
    truncated,
    narrowingHint: truncated
      ? 'Too many results. Use a more specific query, add `include` globs, or set `category` to symbols/files/text.'
      : undefined,
  };
}

/** Workspace folder roots, forward-slashed and without a trailing slash. */
function workspaceRoots(): string[] {
  const folders = (vscode.workspace.workspaceFolders ?? []) as ReadonlyArray<{ uri?: { fsPath?: string } }>;
  const roots = folders
    .map((folder) => folder?.uri?.fsPath)
    .filter((root): root is string => typeof root === 'string' && root.length > 0);
  if (roots.length === 0) {
    const root = currentRoot();
    if (root) roots.push(root);
  }
  return roots.map((root) => root.split(path.sep).join('/').split('\\').join('/').replace(/\/+$/, ''));
}

/**
 * Normalize one result path to workspace-relative form.
 *
 * One rule for every hit: strip the owning workspace folder and keep the rest,
 * so a single response never mixes `src/x.ts`, `x.ts` and a bare basename. If
 * the path is not under any workspace folder it is returned normalized but
 * unchanged — never reduced to a basename.
 */
export function workspaceRelativePath(file: string, roots: string[] = workspaceRoots()): string {
  const normalized = String(file ?? '').split(path.sep).join('/').split('\\').join('/');
  const caseInsensitive = process.platform === 'win32';
  const haystack = caseInsensitive ? normalized.toLowerCase() : normalized;

  let best: string | undefined;
  for (const root of roots) {
    if (!root) continue;
    const needle = caseInsensitive ? root.toLowerCase() : root;
    if (haystack === needle || !haystack.startsWith(`${needle}/`)) continue;
    if (!best || root.length > best.length) best = root;
  }
  if (!best) return normalized;

  const relative = normalized.slice(best.length + 1);
  // With several folders `a/src/x.ts` and `b/src/x.ts` would collide, so the
  // folder name is kept in front.
  if (roots.length > 1) {
    const folder = best.split('/').filter(Boolean).pop();
    return folder ? `${folder}/${relative}` : relative;
  }
  return relative;
}

/**
 * Format results for the model: grouped by file, workspace-relative paths, real
 * 1-based line numbers, and one header line naming the per-category counts so
 * "no symbols but 3 text hits" is distinguishable from "nothing found".
 */
export function formatSmartSearchResults(response: SmartSearchResponse): string {
  const counts = response.perCategory ?? { symbols: 0, text: 0, files: 0 };
  // When the text category stopped early, its count (and therefore the total)
  // is a lower bound; never present it as an exhaustive "N of N".
  const textCount = response.textTruncated ? `≥${counts.text}` : `${counts.text}`;
  const header = `Search: ${counts.symbols} symbol(s), ${textCount} text hit(s), ${counts.files} file(s)`
    + (response.usedIndex === false ? ' [text index unavailable — bounded scan]' : '')
    + (response.cached ? ' [cached]' : '');

  if (response.results.length === 0) {
    return `${header}\nNo results found. Try a different query or widen \`category\`/\`include\`.`;
  }

  const roots = workspaceRoots();
  const relative = (file: string): string => workspaceRelativePath(file, roots);

  const total = response.textTruncated ? `≥${response.totalFound}` : `${response.totalFound}`;
  const countNote: string[] = [];
  if (response.textTruncated) {
    countNote.push(response.usedIndex === false ? 'text scan incomplete' : 'text results capped');
  }

  const lines: string[] = [];
  lines.push(`${header}`);
  lines.push(
    `Showing ${response.results.length} of ${total} matches`
    + (countNote.length ? ` (${countNote.join('; ')})` : '')
    + ':',
  );
  lines.push('');

  const byFile = new Map<string, RankedSearchResult[]>();
  const order: string[] = [];
  for (const result of response.results) {
    if (!byFile.has(result.file)) order.push(result.file);
    const bucket = byFile.get(result.file) ?? [];
    bucket.push(result);
    byFile.set(result.file, bucket);
  }

  for (const file of order) {
    lines.push(relative(file));
    for (const result of byFile.get(file) ?? []) {
      const where = result.line ? `L${result.line}` : '';
      if (result.type === 'symbol') {
        const container = result.container ? ` in ${result.container}` : '';
        lines.push(`  ${where}  ${result.kind ?? 'symbol'} ${result.name}${container}`);
      } else if (result.type === 'text') {
        lines.push(`  ${where}  ${result.text ?? '(match)'}`);
      } else {
        lines.push(`  file name match`);
      }
    }
    lines.push('');
  }

  if (response.truncated && response.narrowingHint) {
    lines.push(`! ${response.narrowingHint}`);
  }
  lines.push('Tip: use `apply_edits` on the listed line numbers, or `read_file` with offset for more context.');

  return lines.join('\n');
}

export interface SearchServiceOptions {
  /** Cap on indexed files. Default: 20 000. */
  maxFiles?: number;
  /** Cache capacity. Default: 100. */
  cacheSize?: number;
  /** Workspace-root fingerprint for cache keys. Default: first folder. */
  root?: string;
}

function currentRoot(): string {
  const folder = (vscode.workspace.workspaceFolders ?? [])[0];
  return folder?.uri?.fsPath ?? '';
}

/**
 * One search service per workspace: owns the content cache and the file index.
 * Created by `initializeSearchProvider` (or lazily by the facade) and disposed
 * with the extension context.
 */
export class SearchService {
  readonly index: FileIndex;
  readonly cache: ResultCache<SmartSearchResponse>;
  private readonly log?: (msg: string) => void;

  constructor(options: SearchServiceOptions = {}, log?: (msg: string) => void) {
    const root = options.root ?? currentRoot();
    this.index = new FileIndex({ maxFiles: options.maxFiles });
    this.cache = new ResultCache<SmartSearchResponse>({ maxSize: options.cacheSize, root });
    this.log = log;
  }

  /** Re-index on the next query and make every cached result unreachable. */
  invalidate(): void {
    this.cache.invalidate();
  }

  /** Full reset: workspace folder set changed. */
  resetIndex(): void {
    this.cache.reset();
    this.index.reset();
  }

  /** Files appeared: update the index; cached answers may now be incomplete. */
  onFilesCreated(uris: Array<{ fsPath: string }>): void {
    if (this.index.isBuilt) {
      for (const uri of uris) this.index.add(uri);
    }
    this.cache.invalidate();
  }

  /** Files disappeared. */
  onFilesDeleted(uris: Array<{ fsPath: string }>): void {
    if (this.index.isBuilt) {
      for (const uri of uris) this.index.remove(uri);
    }
    this.cache.invalidate();
  }

  /** Files were renamed: the old path is gone, the new one exists. */
  onFilesRenamed(pairs: Array<{ oldUri: { fsPath: string }; newUri: { fsPath: string } }>): void {
    if (this.index.isBuilt) {
      for (const pair of pairs) this.index.rename(pair.oldUri, pair.newUri);
    }
    this.cache.invalidate();
  }

  /**
   * Run a Search Everywhere query.
   *
   * @param log optional per-call logger (the tool context supplies one).
   * @throws InvalidRegexError for `isRegex: true` with an invalid pattern.
   */
  async smartSearch(
    query: string,
    options: SmartSearchOptions = {},
    log?: (msg: string) => void,
  ): Promise<SmartSearchResponse> {
    const raw = String(query ?? '').trim();
    if (!raw) {
      return {
        results: [],
        truncated: false,
        totalFound: 0,
        perCategory: { symbols: 0, text: 0, files: 0 },
      };
    }

    const category: SearchCategory = options.category ?? 'all';
    const limit = clamp(Math.floor(options.limit ?? DEFAULT_LIMIT), 1, 100);
    const budget = clamp(Math.floor(options.budget ?? DEFAULT_BUDGET), 200, 20000);
    const caseSensitive = options.caseSensitive === true;

    const key = this.cache.key(
      category,
      raw,
      limit,
      budget,
      options.kind ?? '',
      options.include ?? [],
      options.exclude ?? [],
      options.isRegex === true,
      options.isWordMatch === true,
      caseSensitive,
    );

    // `get` (not `peek`) so a served answer refreshes its LRU position and is
    // counted as a hit in `cache.stats()`.
    const cached = this.cache.get(key);
    if (cached) {
      (log ?? this.log)?.(`[smart_search] q="${raw}" cat=${category} cached=true hits=${cached.results.length}`);
      return { ...cached, cached: true };
    }

    const started = Date.now();
    const response = await this.cache.getOrCompute(key, () => this.compute(raw, {
      category, limit, budget, caseSensitive, options,
    }));

    (log ?? this.log)?.(
      `[smart_search] q="${raw}" cat=${category} symbols=${response.perCategory.symbols}`
      + ` text=${response.perCategory.text} files=${response.perCategory.files}`
      + ` hits=${response.results.length} cached=false ms=${Date.now() - started}`,
    );
    return response;
  }

  private async compute(
    query: string,
    ctx: {
      category: SearchCategory;
      limit: number;
      budget: number;
      caseSensitive: boolean;
      options: SmartSearchOptions;
    },
  ): Promise<SmartSearchResponse> {
    const { category, limit, caseSensitive, options } = ctx;
    const wantsSymbols = category === 'all' || category === 'symbols';
    const wantsText = category === 'all' || category === 'text';
    const wantsFiles = category === 'all' || category === 'files';

    const symbolLimit = Math.max(1, Math.ceil(limit * 0.4));
    const textLimit = Math.max(1, Math.ceil(limit * 0.4));
    const fileLimit = Math.max(1, Math.ceil(limit * 0.2));

    if (wantsFiles) await this.index.ensureBuilt();

    const emptyText = { hits: [] as TextSearchResult[], truncated: false, usedIndex: supportsTextIndex() };

    const [symbols, textOutcome, files] = await Promise.all([
      wantsSymbols
        ? withTimeout<SymbolSearchResult[]>(
          searchSymbols(query, { kind: options.kind, limit: symbolLimit, caseSensitive }).catch(() => []),
          [],
          () => this.log?.(`[smart_search] symbol provider timed out after ${PRIMITIVE_TIMEOUT_MS}ms — continuing without symbols`),
        )
        : Promise.resolve([] as SymbolSearchResult[]),
      wantsText
        ? withTimeout<TextSearchOutcome>(
          searchTextOccurrences(query, {
            isRegex: options.isRegex,
            isWordMatch: options.isWordMatch,
            caseSensitive,
            include: options.include,
            exclude: options.exclude,
            limit: textLimit,
          }).catch((error) => {
            if (error instanceof InvalidRegexError) throw error;
            return emptyText;
          }),
          emptyText,
          () => this.log?.(`[smart_search] text search timed out after ${PRIMITIVE_TIMEOUT_MS}ms — continuing without text hits`),
        )
        : Promise.resolve(emptyText),
      wantsFiles
        ? withTimeout<FileSearchResult[]>(
          this.index.ensureBuilt().then(() => this.index.search(query, {
            limit: fileLimit,
            caseSensitive,
            include: options.include,
            exclude: options.exclude,
          })),
          [],
          () => this.log?.(`[smart_search] file index timed out after ${PRIMITIVE_TIMEOUT_MS}ms — continuing without file hits`),
        )
        : Promise.resolve([] as FileSearchResult[]),
    ]);

    const merged = mergeAndRank(symbols, textOutcome.hits, files, limit * 2, query, { caseSensitive });
    const { compressed, truncated, narrowingHint } = compressResults(merged, ctx.budget);

    return {
      results: compressed.slice(0, limit),
      truncated: truncated || merged.length > limit,
      narrowingHint: narrowedHint(truncated, narrowingHint),
      totalFound: symbols.length + textOutcome.hits.length + files.length,
      perCategory: {
        symbols: symbols.length,
        text: textOutcome.hits.length,
        files: files.length,
      },
      // Only meaningful when the text category actually ran; a symbols-only
      // call must not claim the text index was unavailable.
      usedIndex: wantsText ? textOutcome.usedIndex : true,
      // A capped hit list (index or fallback) means the text count is a floor.
      textTruncated: wantsText ? textOutcome.truncated : false,
    };
  }
}

function narrowedHint(truncated: boolean, hint: string | undefined): string | undefined {
  if (!truncated) return undefined;
  return hint ?? 'Too many results. Use a more specific query.';
}

/** One process-wide service; created lazily by the facade. */
let sharedService: SearchService | undefined;

export function getSearchService(): SearchService {
  if (!sharedService) sharedService = new SearchService();
  return sharedService;
}

/** Test hook: install an explicit service (or clear it with `undefined`). */
export function setSearchService(service: SearchService | undefined): void {
  sharedService = service;
}
