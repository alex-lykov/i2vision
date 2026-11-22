/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Result shapes shared by the `smart_search` primitives, the orchestrator, the
 * tool definition and the formatter. Pure types only — no runtime dependency on
 * `vscode`, so tests can build fixtures freely.
 *
 * (`@anchor:smart-search-pipeline`)
 */

/** Which part of Search Everywhere a call should look at. */
export type SearchCategory = 'all' | 'symbols' | 'files' | 'text';

export interface SymbolSearchResult {
  name: string;
  /** Symbol kind name, e.g. `Class`, `Method`, `Field`. */
  kind: string;
  file: string;
  /** 1-based line number. */
  line: number;
  container?: string;
}

export interface TextSearchResult {
  file: string;
  /** 1-based line number. */
  line: number;
  text: string;
  /** Match line plus one line of context on each side. */
  snippet?: string;
}

export interface FileSearchResult {
  file: string;
  /** Fuzzy match score in 0..1. */
  score: number;
}

export interface RankedSearchResult {
  type: 'symbol' | 'text' | 'file';
  file: string;
  /** 1-based line number; absent for a file-name match. */
  line?: number;
  text?: string;
  snippet?: string;
  name?: string;
  /** Symbol kind name (`Class`, `Method`, ...). */
  kind?: string;
  container?: string;
  /** Final 0..1 score after category weight and fuzzy matching. */
  score: number;
}

export interface SmartSearchOptions {
  /** Max results to return. Default: 15. */
  limit?: number;
  /** Approximate token budget. Default: 2000. */
  budget?: number;
  /** Glob patterns to include. */
  include?: string[];
  /** Glob patterns to exclude. */
  exclude?: string[];
  /** Treat the query as a regular expression for text search. */
  isRegex?: boolean;
  /** Whole-word text matches only. */
  isWordMatch?: boolean;
  /** Case-sensitive matching. Default: false. */
  caseSensitive?: boolean;
  /** Symbol kind filter (`Class`, `Method`, ... or its numeric value). */
  kind?: string | number;
  /** Which categories to search. Default: `all`. */
  category?: SearchCategory;
}

export interface SmartSearchResponse {
  results: RankedSearchResult[];
  truncated: boolean;
  narrowingHint?: string;
  /** Total matches found before ranking/compression. */
  totalFound: number;
  /** Per-category match counts before compression. */
  perCategory: { symbols: number; text: number; files: number };
  /** True when the response was served from the result cache. */
  cached?: boolean;
  /** True when the VS Code text index was used (false on the scan fallback). */
  usedIndex?: boolean;
  /**
   * True when the text category stopped early (bounded scan file cap or the
   * per-category hit cap), so `perCategory.text` / `totalFound` are lower
   * bounds rather than exact totals.
   */
  textTruncated?: boolean;
}

/** Result of one text-search primitive call. */
export interface TextSearchOutcome {
  hits: TextSearchResult[];
  truncated: boolean;
  usedIndex: boolean;
}
