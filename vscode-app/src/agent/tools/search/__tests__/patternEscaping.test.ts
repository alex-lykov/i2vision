/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Literal queries must survive metacharacters. The old implementation compiled
 * every query as a regex, so `getTools(`, `a*b` and `[tooling]` threw, were
 * swallowed and answered "No results found". (`@anchor:smart-search-pipeline`)
 */

import {
  buildTextQuery,
  escapeGlob,
  escapeRegExp,
  safeRegExp,
  toExcludeGlob,
  toIncludeGlob,
} from '../patternEscaping';

describe('escapeRegExp', () => {
  it('escapes every regex metacharacter', () => {
    expect(escapeRegExp('getTools(')).toBe('getTools\\(');
    expect(escapeRegExp('a*b')).toBe('a\\*b');
    expect(escapeRegExp('[tooling]')).toBe('\\[tooling\\]');
    expect(escapeRegExp('a.b')).toBe('a\\.b');
    expect(escapeRegExp('x+?^$|{}\\')).toBe('x\\+\\?\\^\\$\\|\\{\\}\\\\');
  });

  it('leaves plain text untouched', () => {
    expect(escapeRegExp('AgentBridge')).toBe('AgentBridge');
    expect(escapeRegExp('')).toBe('');
  });
});

describe('buildTextQuery', () => {
  it('escapes a literal query and tells the engine it is not a regex', () => {
    expect(buildTextQuery('getTools(', false)).toEqual({ pattern: 'getTools\\(', isRegExp: false });
    expect(buildTextQuery('a*b', false)).toEqual({ pattern: 'a\\*b', isRegExp: false });
  });

  it('keeps a regex query intact', () => {
    expect(buildTextQuery('a.*b|c', true)).toEqual({ pattern: 'a.*b|c', isRegExp: true });
  });
});

describe('safeRegExp', () => {
  it('returns null for an invalid pattern instead of throwing', () => {
    expect(safeRegExp('(')).toBeNull();
    expect(safeRegExp('[a-')).toBeNull();
  });

  it('compiles a valid pattern with flags', () => {
    const regex = safeRegExp('abc', 'i');
    expect(regex).not.toBeNull();
    expect(regex!.test('ABC')).toBe(true);
  });
});

describe('glob helpers', () => {
  it('escapes glob metacharacters', () => {
    expect(escapeGlob('file[1].ts')).toBe('file\\[1\\].ts');
    expect(escapeGlob('a{b,c}')).toBe('a\\{b\\,c\\}');
  });

  it('folds include/exclude lists into one brace glob', () => {
    expect(toIncludeGlob(undefined)).toBeUndefined();
    expect(toIncludeGlob([])).toBeUndefined();
    expect(toIncludeGlob(['**/*.ts'])).toBe('**/*.ts');
    expect(toIncludeGlob(['**/*.ts', '**/*.kt'])).toBe('{**/*.ts,**/*.kt}');
    expect(toExcludeGlob(['**/node_modules/**'])).toBe('**/node_modules/**');
  });
});
