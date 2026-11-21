/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Search Everywhere orchestration: category selection, ranking, dedupe,
 * compression, the global cache and generation-based invalidation.
 * (`@anchor:smart-search-pipeline`)
 */

jest.mock(
  'vscode',
  () => ({
    workspace: { workspaceFolders: [] },
    commands: { executeCommand: async () => [] },
    SymbolKind: { Class: 4, Method: 5, Field: 7, 4: 'Class', 5: 'Method', 7: 'Field' },
  }),
  { virtual: true }
);

import * as vscode from 'vscode';
import { SearchService, mergeAndRank, compressResults } from '../smartSearch';
import { InvalidRegexError } from '../textSearch';
import type { RankedSearchResult } from '../types';

const ws = vscode.workspace as any;
const commands = vscode.commands as any;

function symbol(name: string, line: number, kind = 4) {
  return {
    name,
    kind,
    location: { uri: { fsPath: `/ws/src/${name}.ts` }, range: { start: { line: line - 1 } } },
    containerName: undefined,
  };
}

describe('mergeAndRank / compressResults', () => {
  it('ranks symbols above text above file names', () => {
    const rows = mergeAndRank(
      [{ name: 'AgentBridge', kind: 'Class', file: '/ws/a.ts', line: 1 }],
      [{ file: '/ws/b.ts', line: 2, text: 'AgentBridge' }],
      [{ file: '/ws/c/AgentBridge.ts', score: 1 }],
      10,
      'AgentBridge',
    );
    expect(rows.map((r) => r.type)).toEqual(['symbol', 'text', 'file']);
  });

  it('does not repeat a file that already has a concrete hit', () => {
    const rows = mergeAndRank(
      [{ name: 'AgentBridge', kind: 'Class', file: '/ws/a.ts', line: 1 }],
      [],
      [{ file: '/ws/a.ts', score: 1 }],
      10,
      'AgentBridge',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe('symbol');
  });

  it('coalesces symbol and text hits on the same line', () => {
    const rows = mergeAndRank(
      [{ name: 'AgentBridge', kind: 'Class', file: '/ws/a.ts', line: 3 }],
      [{ file: '/ws/a.ts', line: 3, text: 'class AgentBridge' }],
      [],
      10,
      'AgentBridge',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe('symbol');
  });

  it('compresses into the token budget without mutating the input', () => {
    const input: RankedSearchResult[] = [
      { type: 'text', file: '/ws/a.ts', line: 1, text: 'x'.repeat(400), score: 0.8 },
    ];
    const { compressed, truncated, narrowingHint } = compressResults(input, 100);

    expect(truncated).toBe(true);
    expect(narrowingHint).toBeDefined();
    expect(input[0].text).toHaveLength(400);      // input untouched
    expect(compressed.length).toBeLessThanOrEqual(1);
  });

  it('keeps ±1 line context when the budget allows it', () => {
    const { compressed } = compressResults([
      { type: 'text', file: '/ws/a.ts', line: 5, text: 'hit', snippet: 'l4\nhit\nl6', score: 0.8 },
    ], 2000);
    expect(compressed[0].snippet).toBe('l4\nhit\nl6');
  });
});

describe('SearchService', () => {
  let service: SearchService;

  beforeEach(() => {
    ws.workspaceFolders = [{ uri: { fsPath: '/ws' } }];
    ws.findFiles = jest.fn(async () => [
      { fsPath: '/ws/src/AgentBridge.ts' },
      { fsPath: '/ws/src/other.ts' },
    ]);
    ws.openTextDocument = jest.fn(async () => ({
      getText: () => 'l1\nl2\nclass AgentBridge {}\nl4',
    }));
    ws.findTextInFiles = jest.fn(async (_q: any, _o: any, cb: (r: any) => void) => {
      cb({
        uri: { fsPath: '/ws/src/other.ts' },
        matches: [{ range: { start: { line: 2 } }, preview: [{ text: 'class AgentBridge {}' }] }],
      });
    });
    commands.executeCommand = jest.fn(async () => [symbol('AgentBridge', 3)]);
    service = new SearchService({ root: '/ws' });
  });

  afterEach(() => {
    delete ws.findTextInFiles;
  });

  it('searches only the requested category', async () => {
    const symbolsOnly = await service.smartSearch('AgentBridge', { category: 'symbols' });
    expect(symbolsOnly.results.every((r) => r.type === 'symbol')).toBe(true);
    expect(symbolsOnly.perCategory.text).toBe(0);
    expect(ws.findTextInFiles).not.toHaveBeenCalled();

    ws.findTextInFiles.mockClear();
    const filesOnly = await service.smartSearch('agentbridge', { category: 'files' });
    expect(filesOnly.results.every((r) => r.type === 'file')).toBe(true);
    expect(ws.findTextInFiles).not.toHaveBeenCalled();
    expect(commands.executeCommand).toHaveBeenCalledTimes(1); // the symbols call above
  });

  it('reports real 1-based line numbers from both the symbol and text categories', async () => {
    const all = await service.smartSearch('AgentBridge', {});
    const symbolRow = all.results.find((r) => r.type === 'symbol')!;
    const textRow = all.results.find((r) => r.type === 'text')!;
    expect(symbolRow.line).toBe(3);
    expect(textRow.line).toBe(3);
    expect(all.usedIndex).toBe(true);
  });

  it('serves a repeated query from the cache', async () => {
    await service.smartSearch('AgentBridge', {});
    await service.smartSearch('AgentBridge', {});

    expect(commands.executeCommand).toHaveBeenCalledTimes(1);
    expect(ws.findTextInFiles).toHaveBeenCalledTimes(1);
  });

  it('recomputes after a file is created', async () => {
    await service.smartSearch('AgentBridge', {});
    service.onFilesCreated([{ fsPath: '/ws/src/AgentBridgeNew.ts' }]);
    await service.smartSearch('AgentBridge', {});

    expect(commands.executeCommand).toHaveBeenCalledTimes(2);
    // The incrementally updated index knows the new file without a rebuild.
    expect(ws.findFiles).toHaveBeenCalledTimes(1);
  });

  it('keeps limit in the key, so a wider request is not served a narrow cached answer', async () => {
    const narrow = await service.smartSearch('AgentBridge', { limit: 1 });
    const wide = await service.smartSearch('AgentBridge', { limit: 10 });

    expect(narrow.results).toHaveLength(1);
    expect(wide.results.length).toBeGreaterThan(1);
    expect(commands.executeCommand).toHaveBeenCalledTimes(2);
  });

  it('surfaces an invalid regex instead of an empty result set', async () => {
    await expect(service.smartSearch('(', { isRegex: true })).rejects.toBeInstanceOf(InvalidRegexError);
  });

  it('reports per-category counts so an empty symbol list is visible', async () => {
    commands.executeCommand = jest.fn(async () => []);
    const response = await service.smartSearch('AgentBridge', {});

    expect(response.perCategory.symbols).toBe(0);
    expect(response.perCategory.text).toBe(1);
    expect(response.perCategory.files).toBeGreaterThanOrEqual(0);
  });

  it('returns an empty response for a blank query without touching the primitives', async () => {
    const response = await service.smartSearch('   ', {});
    expect(response.results).toHaveLength(0);
    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(ws.findTextInFiles).not.toHaveBeenCalled();
  });
});
