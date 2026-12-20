/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Text occurrences: the VS Code search index (`findTextInFiles`) is used when
 * available, real 1-based line numbers and ±1 line context are resolved, and the
 * bounded scan fallback never pretends to be complete.
 * (`@anchor:smart-search-pipeline`)
 */

jest.mock(
  'vscode',
  () => ({
    workspace: {},
    SymbolKind: {},
  }),
  { virtual: true }
);

import * as vscode from 'vscode';
import {
  InvalidRegexError,
  searchTextOccurrences,
  supportsTextIndex,
} from '../textSearch';

const ws = vscode.workspace as any;

const FILE_TEXT = ['line1', 'line2', 'line3', 'line4', 'const x = getTools(1);', 'line6'].join('\n');

function mockDocument(text: string) {
  return { getText: () => text };
}

describe('searchTextOccurrences - index path', () => {
  beforeEach(() => {
    ws.findTextInFiles = jest.fn(async (_query: any, _options: any, callback: (r: any) => void) => {
      callback({
        uri: { fsPath: '/ws/src/a.ts' },
        matches: [{ range: { start: { line: 4 } }, preview: [{ text: 'const x = getTools(1);' }] }],
      });
    });
    ws.openTextDocument = jest.fn(async () => mockDocument(FILE_TEXT));
    ws.findFiles = jest.fn(async () => []);
  });

  afterEach(() => {
    delete ws.findTextInFiles;
  });

  it('uses the workspace text index when it is available', async () => {
    expect(supportsTextIndex()).toBe(true);
    const outcome = await searchTextOccurrences('getTools(', { limit: 5 });

    expect(ws.findTextInFiles).toHaveBeenCalledTimes(1);
    const [query, options] = ws.findTextInFiles.mock.calls[0];
    // Literal query: escaped once, engine told it is not a regex.
    expect(query).toMatchObject({ pattern: 'getTools\\(', isRegExp: false, isCaseSensitive: false });
    expect(options.maxResults).toBe(5);
    expect(options.useIgnoreFiles).toEqual({ local: true, global: true, dynamic: true });
    expect(options.includes).toBeUndefined();

    expect(outcome.usedIndex).toBe(true);
    expect(outcome.hits).toHaveLength(1);
    // The index reports a 0-based line; the hit carries the real 1-based one.
    expect(outcome.hits[0].line).toBe(5);
    expect(outcome.hits[0].file).toBe('/ws/src/a.ts');
    expect(outcome.hits[0].text).toBe('const x = getTools(1);');
    // ±1 line of context, so the hit can go straight to apply_edits.
    expect(outcome.hits[0].snippet).toContain('line4');
    expect(outcome.hits[0].snippet).toContain('line6');
  });

  it('forwards include/exclude globs and the case/word switches', async () => {
    await searchTextOccurrences('agent', {
      include: ['**/*.ts'],
      exclude: ['**/out/**'],
      caseSensitive: true,
      isWordMatch: true,
      limit: 3,
    });

    const [query, options] = ws.findTextInFiles.mock.calls[0];
    expect(query).toMatchObject({ isCaseSensitive: true, isWordMatch: true });
    expect(options.includes).toBe('**/*.ts');
    expect(options.excludes).toBe('**/out/**');
  });

  it('throws InvalidRegexError for an invalid regex instead of returning no results', async () => {
    await expect(searchTextOccurrences('(', { isRegex: true })).rejects.toBeInstanceOf(InvalidRegexError);
    expect(ws.findTextInFiles).not.toHaveBeenCalled();
  });

  it('falls back to the bounded scan when the index is missing', async () => {
    await searchTextOccurrences('warm', { limit: 1 }); // warm the module state
    ws.findTextInFiles = undefined;
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/a.ts' }]);

    const outcome = await searchTextOccurrences('getTools(', { limit: 5 });

    expect(outcome.usedIndex).toBe(false);
    expect(outcome.hits).toHaveLength(1);
    expect(outcome.hits[0].line).toBe(5);
    expect(ws.findFiles).toHaveBeenCalledTimes(1);
    // The literal query still matches; it was escaped, not treated as a regex.
    expect(outcome.hits[0].text).toBe('const x = getTools(1);');
  });

  it('narrows the fallback scan to the include glob', async () => {
    ws.findTextInFiles = undefined;
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/a.ts' }]);

    await searchTextOccurrences('getTools(', { limit: 5, include: ['src/**/*.ts'] });

    const [include, exclude] = ws.findFiles.mock.calls[0];
    expect(include).toBe('src/**/*.ts');
    // The default excludes still apply when the caller gave none.
    expect(exclude).toContain('node_modules');
  });

  it('reports truncation when the scan hits its file cap', async () => {
    ws.findTextInFiles = undefined;
    const uris = Array.from({ length: 2000 }, (_, i) => ({ fsPath: `/ws/f${i}.ts` }));
    ws.findFiles = jest.fn(async () => uris);

    const outcome = await searchTextOccurrences('nothing-here', { limit: 2 });

    expect(outcome.usedIndex).toBe(false);
    expect(outcome.truncated).toBe(true);
  });
});
