/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Symbol search primitive for `smart_search` — the highest-confidence category.
 *
 * Backed by `vscode.executeWorkspaceSymbolProvider`, i.e. the language servers'
 * real workspace index. Results are normalized to `{ name, kind, file, line }`
 * with a **1-based** line number so they can be handed to `read_file` /
 * `apply_edits` directly.
 *
 * (`@anchor:smart-search-pipeline`)
 */

import * as vscode from 'vscode';
import { fuzzyScore } from './fuzzyMatch';
import type { SymbolSearchResult } from './types';

export interface SymbolSearchOptions {
  /** Symbol kind name (`Class`, `Method`, …) or its numeric `SymbolKind`. */
  kind?: string | number;
  limit?: number;
  caseSensitive?: boolean;
}

/** Normalize either `SymbolInformation` (flat) or `DocumentSymbol` (nested). */
function kindName(kind: number): string {
  const name = (vscode.SymbolKind as any)?.[kind];
  return typeof name === 'string' ? name : String(kind);
}

function matchesKind(symbol: any, kind: string | number | undefined): boolean {
  if (kind === undefined) return true;
  if (typeof kind === 'number') return symbol.kind === kind;
  return kindName(symbol.kind).toLowerCase() === String(kind).toLowerCase();
}

/**
 * Search workspace symbols. Returns `[]` when the language has no symbol
 * provider — the caller must report per-category counts so an empty symbol list
 * is never presented as "no such symbol" when text/file hits exist.
 */
export async function searchSymbols(
  query: string,
  options: SymbolSearchOptions = {},
): Promise<SymbolSearchResult[]> {
  const trimmed = (query || '').trim();
  if (!trimmed) return [];

  let raw: any[];
  try {
    raw = await vscode.commands.executeCommand<any[]>(
      'vscode.executeWorkspaceSymbolProvider',
      trimmed,
    ) as any[];
  } catch {
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const limit = options.limit ?? 20;
  const seen = new Set<string>();
  const out: SymbolSearchResult[] = [];

  for (const symbol of raw) {
    if (!symbol || !symbol.name || !matchesKind(symbol, options.kind)) continue;

    // `SymbolInformation.location` is the flat shape the workspace provider
    // returns. A nested `DocumentSymbol` has no location and cannot name a
    // file here, so it is skipped rather than reported with a wrong path.
    const location = symbol.location;
    const uri = location?.uri;
    const fsPath = uri?.fsPath;
    if (!fsPath) continue;

    const line = (location.range?.start?.line ?? 0) + 1;
    const key = `${fsPath}:${line}:${symbol.name}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      name: String(symbol.name),
      kind: kindName(symbol.kind),
      file: fsPath,
      line,
      container: symbol.containerName || undefined,
    });
  }

  // Rank by fuzzy closeness to the query, then by kind priority.
  const kindPriority = (kind: string): number => {
    switch (kind) {
      case 'Class':
      case 'Interface':
      case 'Struct':
      case 'Enum':
        return 2;
      case 'Function':
      case 'Method':
      case 'Constructor':
        return 1;
      default:
        return 0;
    }
  };

  out.sort((a, b) => {
    const sa = fuzzyScore(trimmed, a.name, { caseSensitive: options.caseSensitive });
    const sb = fuzzyScore(trimmed, b.name, { caseSensitive: options.caseSensitive });
    if (sb !== sa) return sb - sa;
    const ka = kindPriority(a.kind);
    const kb = kindPriority(b.kind);
    if (kb !== ka) return kb - ka;
    return a.name.localeCompare(b.name);
  });

  return out.slice(0, limit);
}
