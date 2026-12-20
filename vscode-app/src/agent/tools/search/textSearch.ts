/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Text-occurrence primitive for `smart_search`.
 *
 * Uses VS Code's own search engine through `workspace.findTextInFiles`
 * (ripgrep-backed, `search.exclude` / `.gitignore` aware), then resolves **real
 * 1-based line numbers** and one line of context around each match so a hit can
 * be handed to `read_file` / `apply_edits` directly.
 *
 * The local `@types/vscode` is a trimmed stub without `findTextInFiles`, so the
 * call is routed through one typed adapter with runtime feature detection. When
 * the API is absent the primitive falls back to a *bounded* file scan and
 * reports `usedIndex: false` + `truncated` — it never silently samples the
 * first hundred files like the old implementation did.
 *
 * (`@anchor:smart-search-pipeline`)
 */

import * as vscode from 'vscode';
import { buildTextQuery, safeRegExp, toExcludeGlob, toIncludeGlob } from './patternEscaping';
import type { TextSearchOutcome, TextSearchResult } from './types';

/** Raised for `isRegex: true` with an invalid pattern; surfaced as a tool error. */
export class InvalidRegexError extends Error {
  constructor(pattern: string) {
    super(`Invalid regular expression: ${pattern}`);
    this.name = 'InvalidRegexError';
  }
}

export interface TextSearchOptions {
  isRegex?: boolean;
  isWordMatch?: boolean;
  caseSensitive?: boolean;
  include?: string[];
  exclude?: string[];
  /** Max hits. Default: 50. */
  limit?: number;
}

/** Files opened to resolve line context; keeps a huge result set cheap. */
const MAX_DOCS_FOR_CONTEXT = 40;
/** Bound for the no-index fallback scan. */
const FALLBACK_SCAN_FILE_CAP = 2000;

interface FindTextInFilesFn {
  (query: any, options: any, callback: (result: any) => void, token?: any): Thenable<any>;
}

/** True when the runtime workspace search API is available. */
export function supportsTextIndex(): boolean {
  return typeof (vscode.workspace as any)?.findTextInFiles === 'function';
}

interface UriLike {
  fsPath: string;
}

/** Per-call cache of opened documents, so each file is read at most once. */
class DocumentCache {
  private readonly docs = new Map<string, string[]>();

  constructor(private readonly budget: number) {}

  /** Number of documents opened so far. */
  get opened(): number {
    return this.docs.size;
  }

  async lines(uri: UriLike): Promise<string[] | null> {
    const key = uri.fsPath;
    const existing = this.docs.get(key);
    if (existing) return existing;
    if (this.docs.size >= this.budget) return null;
    try {
      const document = await vscode.workspace.openTextDocument(uri as any);
      const lines = document.getText().split(/\r?\n/);
      this.docs.set(key, lines);
      return lines;
    } catch {
      return null;
    }
  }

  peek(uri: UriLike): string[] | undefined {
    return this.docs.get(uri.fsPath);
  }
}

function snippetAt(lines: string[], lineIndex: number): string {
  const start = Math.max(0, lineIndex - 1);
  const end = Math.min(lines.length, lineIndex + 2);
  return lines.slice(start, end).join('\n');
}

function toHit(file: string, lineNumber: number, text: string, snippet?: string): TextSearchResult {
  return { file, line: lineNumber, text, snippet };
}

/**
 * Search text occurrences across the workspace.
 *
 * @throws InvalidRegexError when `isRegex` is on and the pattern does not compile.
 */
export async function searchTextOccurrences(
  query: string,
  options: TextSearchOptions = {},
): Promise<TextSearchOutcome> {
  const raw = String(query ?? '');
  if (!raw.trim()) return { hits: [], truncated: false, usedIndex: false };

  const isRegex = options.isRegex === true;
  const built = buildTextQuery(raw, isRegex);
  if (isRegex && safeRegExp(raw) === null) {
    throw new InvalidRegexError(raw);
  }

  const limit = options.limit ?? 50;
  const includeGlob = toIncludeGlob(options.include);
  const excludeGlob = toExcludeGlob(options.exclude);

  const findTextInFiles = (vscode.workspace as any)?.findTextInFiles as FindTextInFilesFn | undefined;
  if (typeof findTextInFiles === 'function') {
    return searchWithIndex(findTextInFiles, built.pattern, built.isRegExp, options, limit, includeGlob, excludeGlob);
  }
  return searchWithScan(built.pattern, built.isRegExp, options, limit, excludeGlob);
}

async function searchWithIndex(
  findTextInFiles: FindTextInFilesFn,
  pattern: string,
  isRegExp: boolean,
  options: TextSearchOptions,
  limit: number,
  includeGlob: string | undefined,
  excludeGlob: string | undefined,
): Promise<TextSearchOutcome> {
  const collectLimit = Math.max(limit, 1);
  const matchesByFile = new Map<string, { uri: UriLike; ranges: Array<{ line: number; preview?: string }> }>();
  let received = 0;
  let truncated = false;

  const searchOptions: any = {
    maxResults: collectLimit,
    previewOptions: { matchLines: 1, charsPerLine: 200 },
    useIgnoreFiles: { local: true, global: true, dynamic: true },
  };
  if (includeGlob) searchOptions.includes = includeGlob;
  if (excludeGlob) searchOptions.excludes = excludeGlob;

  try {
    await findTextInFiles.call(
      vscode.workspace,
      {
        pattern,
        isRegExp,
        isCaseSensitive: options.caseSensitive === true,
        isWordMatch: options.isWordMatch === true,
      },
      searchOptions,
      (result: any) => {
        const uri = result?.uri as UriLike | undefined;
        if (!uri?.fsPath) return;
        let bucket = matchesByFile.get(uri.fsPath);
        if (!bucket) {
          bucket = { uri, ranges: [] };
          matchesByFile.set(uri.fsPath, bucket);
        }
        for (const match of result?.matches ?? []) {
          const range = match?.range ?? match;
          const line = (range?.start?.line ?? 0) + 1;
          const previewText = match?.preview?.[0]?.text as string | undefined;
          bucket.ranges.push({ line, preview: previewText });
          received++;
          if (received >= collectLimit) truncated = true;
        }
      },
    );
  } catch {
    // Engine failure (e.g. no workspace folder): fall through to the scan.
    return searchWithScan(pattern, isRegExp, options, limit, excludeGlob);
  }

  const docs = new DocumentCache(Math.min(MAX_DOCS_FOR_CONTEXT, Math.max(1, limit)));
  const hits: TextSearchResult[] = [];

  for (const bucket of matchesByFile.values()) {
    if (hits.length >= limit) break;
    bucket.ranges.sort((a, b) => a.line - b.line);
    for (const range of bucket.ranges) {
      if (hits.length >= limit) {
        truncated = true;
        break;
      }
      const lineIndex = Math.max(0, range.line - 1);
      const lines = await docs.lines(bucket.uri);
      const text = range.preview ?? lines?.[lineIndex]?.trim() ?? '';
      const snippet = lines ? snippetAt(lines, lineIndex) : undefined;
      hits.push(toHit(bucket.uri.fsPath, range.line, text, snippet));
    }
  }

  return { hits, truncated, usedIndex: true };
}

/**
 * Fallback when the search API is unavailable.
 *
 * Scans a bounded file set (never "the first hundred files") and reports
 * truncation explicitly, so an incomplete answer is visible instead of being
 * presented as "No results found".
 */
async function searchWithScan(
  pattern: string,
  isRegExp: boolean,
  options: TextSearchOptions,
  limit: number,
  excludeGlob: string | undefined,
): Promise<TextSearchOutcome> {
  const regex = safeRegExp(pattern, options.caseSensitive ? undefined : 'i');
  if (!regex) throw new InvalidRegexError(pattern);
  const wordRegex = options.isWordMatch === true
    ? safeRegExp(`\\b${pattern}\\b`, options.caseSensitive ? undefined : 'i')
    : null;

  let uris: UriLike[] = [];
  try {
    const exclude = excludeGlob
      ?? '**/{node_modules,.git,build,dist,out,bin,target,.gradle,.idea}/**';
    // The fallback has no engine to apply `include` for it, so the glob has to
    // narrow the file set here — otherwise a scoped query reports hits outside
    // the requested paths.
    const include = toIncludeGlob(options.include) ?? '**/*';
    uris = await vscode.workspace.findFiles(include, exclude, FALLBACK_SCAN_FILE_CAP) as unknown as UriLike[];
  } catch {
    return { hits: [], truncated: false, usedIndex: false };
  }

  const hits: TextSearchResult[] = [];
  let truncated = uris.length >= FALLBACK_SCAN_FILE_CAP;

  for (const uri of uris) {
    if (hits.length >= limit) {
      truncated = true;
      break;
    }
    let lines: string[];
    try {
      const document = await vscode.workspace.openTextDocument(uri as any);
      lines = document.getText().split(/\r?\n/);
    } catch {
      continue; // binary or unreadable
    }
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      const line = lines[i];
      if (!regex.test(line)) continue;
      if (wordRegex && !wordRegex.test(line)) continue;
      hits.push(toHit(uri.fsPath, i + 1, line.trim(), snippetAt(lines, i)));
    }
  }

  return { hits, truncated, usedIndex: false };
}
