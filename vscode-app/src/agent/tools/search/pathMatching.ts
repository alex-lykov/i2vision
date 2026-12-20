/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Workspace-relative glob matching for the `smart_search` primitives.
 *
 * The file-name index is shared by every query, so `include` / `exclude` are
 * applied per query here rather than baked into the index. Patterns match the
 * same way the search engine sees paths: forward slashes, relative to the
 * owning workspace folder.
 *
 * Pure module: no `vscode` import, so it is unit-testable without the host.
 *
 * (`@anchor:smart-search-pipeline`)
 */

/** Forward-slash form used everywhere in results and globs. */
export function normalizeSlashes(filePath: string): string {
  return String(filePath ?? '').split('\\').join('/');
}

/** Expand the flat `{a,b}` brace form used by the `include`/`exclude` lists. */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  const close = pattern.indexOf('}', open + 1);
  if (close === -1) return [pattern];
  const before = pattern.slice(0, open);
  const after = pattern.slice(close + 1);
  const options = pattern.slice(open + 1, close).split(',');
  const out: string[] = [];
  for (const option of options) {
    out.push(...expandBraces(before + option + after));
  }
  return out;
}

/**
 * Normalize a user glob to the form the matcher expects:
 * a directory path (`src/`) means its whole subtree, and a slash-less glob
 * (`*.ts`) matches the file name at any depth.
 */
export function normalizeGlob(pattern: string): string {
  let glob = normalizeSlashes(pattern).trim();
  while (glob.startsWith('./')) glob = glob.slice(2);
  if (!glob) return glob;
  if (glob.endsWith('/')) glob += '**';
  if (!glob.includes('/') && !glob.startsWith('**')) glob = `**/${glob}`;
  return glob;
}

/** Compile one glob to an anchored RegExp, or `null` when it is unusable. */
export function globToRegExp(pattern: string): RegExp | null {
  const normalized = normalizeGlob(pattern);
  if (!normalized) return null;

  const alternatives = expandBraces(normalized).map((alternative) => {
    let source = '';
    for (let i = 0; i < alternative.length; i++) {
      const char = alternative[i];
      if (char === '*') {
        if (alternative[i + 1] === '*') {
          if (alternative[i + 2] === '/') {
            source += '(?:.*/)?';
            i += 2;
          } else {
            source += '.*';
            i += 1;
          }
        } else {
          source += '[^/]*';
        }
      } else if (char === '?') {
        source += '[^/]';
      } else if ('+^$.()|[]{}'.includes(char)) {
        source += `\\${char}`;
      } else {
        source += char;
      }
    }
    return source;
  });

  try {
    return new RegExp(`^(?:${alternatives.join('|')})$`);
  } catch {
    return null;
  }
}

/** True when the workspace-relative `filePath` matches `pattern`. */
export function matchesGlob(filePath: string, pattern: string): boolean {
  const regex = globToRegExp(pattern);
  if (!regex) return false;
  return regex.test(normalizeSlashes(filePath).replace(/^\.\//, ''));
}

/**
 * True when `filePath` matches at least one of `patterns`.
 * An empty list matches nothing; callers treat "no patterns" as "no filter".
 */
export function matchesAnyGlob(filePath: string, patterns: string[] | undefined): boolean {
  return (patterns ?? []).some((pattern) => matchesGlob(filePath, pattern));
}
