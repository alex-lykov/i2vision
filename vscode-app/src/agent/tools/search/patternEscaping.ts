/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Escaping helpers shared by the text and file-name search primitives.
 *
 * Why this module exists: `smart_search` used to compile every query with
 * `new RegExp(pattern, isRegex ? undefined : 'i')`, so a literal query such as
 * `getTools(`, `a*b` or `[tooling]` threw, was swallowed by the outer catch and
 * answered "No results found". A literal query must be escaped exactly once, in
 * one place, before it reaches a regex or a glob engine.
 *
 * Pure module: no `vscode` import. (`@anchor:smart-search-pipeline`)
 */

/** Escape a string so it can be used as a literal inside a RegExp. */
export function escapeRegExp(text: string): string {
  return String(text ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Escape a string so it can be used as a literal inside a VS Code glob.
 * `*`, `?`, `[`, `]`, `{`, `}`, `(`, `)`, `!` and `,` are glob syntax.
 */
export function escapeGlob(text: string): string {
  return String(text ?? '').replace(/([*?[\]{}()!,])/g, '\\$1');
}

export interface TextSearchQuery {
  /** Pattern handed to the search engine: escaped for literals, raw for regex. */
  pattern: string;
  /** Whether the engine must treat `pattern` as a regular expression. */
  isRegExp: boolean;
}

/**
 * Normalize a user query into an engine query.
 *
 * `isRegex: false` (the default) escapes metacharacters, so `getTools(`
 * searches for that literal text. `isRegex: true` keeps the pattern intact.
 */
export function buildTextQuery(query: string, isRegex: boolean): TextSearchQuery {
  const raw = String(query ?? '');
  return isRegex
    ? { pattern: raw, isRegExp: true }
    : { pattern: escapeRegExp(raw), isRegExp: false };
}

/**
 * Compile a regex, returning `null` instead of throwing when it is invalid.
 * Callers surface an explicit `INVALID_REGEX` tool error rather than an empty
 * result set.
 */
export function safeRegExp(pattern: string, flags?: string): RegExp | null {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** `include` list -> one brace glob, or `undefined` when empty. */
export function toIncludeGlob(include: string[] | undefined): string | undefined {
  const list = (include ?? []).filter(Boolean);
  if (list.length === 0) return undefined;
  return list.length === 1 ? list[0] : `{${list.join(',')}}`;
}

/** `exclude` list -> one brace glob, or `undefined` when empty. */
export function toExcludeGlob(exclude: string[] | undefined): string | undefined {
  const list = (exclude ?? []).filter(Boolean);
  if (list.length === 0) return undefined;
  return list.length === 1 ? list[0] : `{${list.join(',')}}`;
}
