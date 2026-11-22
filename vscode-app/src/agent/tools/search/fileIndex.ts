/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * File-name index for `smart_search` — the "files" category of Search
 * Everywhere.
 *
 * Scope decision: one index per workspace (owned by `SearchService`), not per
 * agent session. It is a function of the folder contents only; a per-session
 * copy would rebuild the same list for every agent tab and break in-flight
 * de-duplication of identical queries.
 *
 * The index is built once with `workspace.findFiles` (default `files.exclude`
 * applies) and then updated **incrementally** from create/delete/rename events,
 * so a new file is visible on the next query without a full rebuild. A full
 * rebuild is reserved for a workspace-folder change.
 *
 * (`@anchor:smart-search-pipeline`)
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { fuzzyMatch } from './fuzzyMatch';
import { matchesAnyGlob } from './pathMatching';
import type { FileSearchResult } from './types';

export interface IndexedFile {
  /** Absolute path on disk. */
  fsPath: string;
  /** Path relative to its workspace folder (forward slashes). */
  relativePath: string;
  fileName: string;
  /** Absolute path of the containing workspace folder. */
  folder: string;
  /** Lowercased `fileName` / `relativePath`, used for the cheap prefilter. */
  lowerFileName: string;
  lowerRelativePath: string;
}

export interface FileIndexOptions {
  /** Cap on indexed files. Default: 20 000. */
  maxFiles?: number;
}

/** Cheap subsequence test used to skip the DP for obviously non-matching files. */
function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

interface UriLike {
  fsPath: string;
  scheme?: string;
}

export class FileIndex {
  private readonly files = new Map<string, IndexedFile>();
  private readonly maxFiles: number;
  private built = false;
  private buildPromise: Promise<void> | null = null;
  private truncated = false;

  constructor(options: FileIndexOptions = {}) {
    this.maxFiles = options.maxFiles ?? 20000;
  }

  get size(): number {
    return this.files.size;
  }

  /** True when the file cap was hit, so results may be incomplete. */
  get isTruncated(): boolean {
    return this.truncated;
  }

  get isBuilt(): boolean {
    return this.built;
  }

  /** Build the index on first use. Concurrent callers share one build. */
  async ensureBuilt(): Promise<void> {
    if (this.built) return;
    if (this.buildPromise) return this.buildPromise;
    this.buildPromise = this.build().finally(() => {
      this.buildPromise = null;
    });
    return this.buildPromise;
  }

  private async build(): Promise<void> {
    let uris: readonly UriLike[] = [];
    try {
      uris = await vscode.workspace.findFiles('**/*', undefined, this.maxFiles) as readonly UriLike[];
    } catch {
      uris = [];
    }
    this.files.clear();
    this.truncated = uris.length >= this.maxFiles;
    for (const uri of uris) this.add(uri);
    this.built = true;
  }

  /** Add or replace one file. Safe to call before the index is built. */
  add(uri: UriLike | undefined): void {
    if (!uri || typeof uri.fsPath !== 'string') return;
    if (uri.scheme && uri.scheme !== 'file') return;
    const entry = this.toEntry(uri.fsPath);
    if (!entry) return;
    if (!this.files.has(entry.fsPath) && this.files.size >= this.maxFiles) {
      this.truncated = true;
      return;
    }
    this.files.set(entry.fsPath, entry);
  }

  /** Remove one file from the index. */
  remove(uri: UriLike | string | undefined): void {
    const fsPath = typeof uri === 'string' ? uri : uri?.fsPath;
    if (!fsPath) return;
    this.files.delete(path.resolve(fsPath));
  }

  /** Apply a rename: the old path disappears, the new one appears. */
  rename(from: UriLike | string | undefined, to: UriLike | string | undefined): void {
    this.remove(from);
    const next = typeof to === 'string' ? { fsPath: to } : to;
    if (next) this.add(next);
  }

  /** Drop everything and rebuild on the next query (folder set changed). */
  reset(): void {
    this.files.clear();
    this.built = false;
    this.truncated = false;
    this.buildPromise = null;
  }

  /** All indexed files (for diagnostics/tests). */
  all(): IndexedFile[] {
    return Array.from(this.files.values());
  }

  /**
   * Fuzzy file-name search. Matches the file name first and the full relative
   * path second, so `agent/bridge` finds `AgentBridge.ts` while `bridge` finds
   * it too.
   *
   * `include` / `exclude` are workspace-relative globs applied **per query**
   * (the index itself is shared by every caller). `include` limits the result
   * set; `exclude` removes matches.
   */
  search(
    query: string,
    options: { limit?: number; caseSensitive?: boolean; include?: string[]; exclude?: string[] } = {},
  ): FileSearchResult[] {
    const raw = (query || '').trim();
    if (!raw || this.files.size === 0) return [];

    const limit = options.limit ?? 30;
    const caseSensitive = options.caseSensitive === true;
    const needle = caseSensitive ? raw : raw.toLowerCase();
    const include = (options.include ?? []).filter(Boolean);
    const exclude = (options.exclude ?? []).filter(Boolean);
    const scored: FileSearchResult[] = [];

    for (const entry of this.files.values()) {
      // The index is shared, so filters are applied per query and compared
      // case-insensitively on Windows-style drives via the matcher's own rules.
      if (include.length > 0 && !matchesAnyGlob(entry.relativePath, include)) continue;
      if (exclude.length > 0 && matchesAnyGlob(entry.relativePath, exclude)) continue;

      const nameHaystack = caseSensitive ? entry.fileName : entry.lowerFileName;
      const pathHaystack = caseSensitive ? entry.relativePath : entry.lowerRelativePath;

      // Cheap reject before the DP: the query must appear as a subsequence.
      if (!isSubsequence(needle, nameHaystack) && !isSubsequence(needle, pathHaystack)) continue;

      const byName = fuzzyMatch(raw, entry.fileName, { caseSensitive });
      const byPath = fuzzyMatch(raw, entry.relativePath, { caseSensitive });
      const score = Math.max(byName ? byName.score : 0, byPath ? byPath.score * 0.85 : 0);
      if (score <= 0) continue;

      // Prefer the shortest path among equally good matches.
      const tieBreak = Math.min(0.05, 1 / (entry.relativePath.length + 10));
      scored.push({ file: entry.fsPath, score: score + tieBreak });
    }

    scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    return scored.slice(0, limit);
  }

  private toEntry(fsPath: string): IndexedFile | null {
    const absolute = path.resolve(fsPath);
    const folder = this.owningFolder(absolute);
    if (!folder) return null;
    const relative = path.relative(folder, absolute).split(path.sep).join('/');
    const fileName = path.basename(absolute);
    return {
      fsPath: absolute,
      relativePath: relative,
      fileName,
      folder,
      lowerFileName: fileName.toLowerCase(),
      lowerRelativePath: relative.toLowerCase(),
    };
  }

  private owningFolder(fsPath: string): string | undefined {
    const folders = (vscode.workspace.workspaceFolders ?? []) as ReadonlyArray<{ uri?: { fsPath?: string } }>;
    const roots = folders
      .map((folder) => folder?.uri?.fsPath)
      .filter((root): root is string => typeof root === 'string' && root.length > 0)
      .map((root) => path.resolve(root));

    if (roots.length === 0) {
      // No workspace folder (single-file mode): fall back to the file's
      // directory so the index still works.
      return path.dirname(fsPath);
    }

    let best: string | undefined;
    for (const root of roots) {
      const rel = path.relative(root, fsPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (!best || root.length > best.length) best = root;
    }
    return best;
  }
}
