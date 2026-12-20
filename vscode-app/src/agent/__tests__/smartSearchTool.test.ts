/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * The `smart_search` tool definition: Search Everywhere parameters reach the
 * pipeline, a literal metacharacter query returns matches rather than "No
 * results found", and an invalid regex is an explicit error.
 * (`@anchor:smart-search-pipeline`)
 */

jest.mock(
  'vscode',
  () => ({
    workspace: { workspaceFolders: [], findFiles: async () => [], openTextDocument: async () => ({ getText: () => '' }) },
    commands: { executeCommand: async () => [] },
    SymbolKind: { Class: 4, Method: 5, Field: 7, 4: 'Class', 5: 'Method', 7: 'Field' },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    window: { createOutputChannel: () => ({ appendLine: () => undefined }) },
  }),
  { virtual: true }
);

import * as vscode from 'vscode';
import { fileTools } from '../tools/builtin/FileTools';
import { SearchService, setSearchService } from '../../searchProvider';

const ws = vscode.workspace as any;
const commands = vscode.commands as any;

const tool = fileTools.find((t) => t.name === 'smart_search')!;

function ctx() {
  return { log: jest.fn(), runCommand: jest.fn() } as any;
}

describe('smart_search tool definition', () => {
  it('is a read-only search tool that advertises the Search Everywhere parameters', () => {
    expect(tool).toBeDefined();
    expect(tool.category).toBe('search');
    expect(tool.isReadOnly).toBe(true);

    const properties = (tool.parameters as any).properties;
    expect(Object.keys(properties)).toEqual(expect.arrayContaining([
      'query', 'category', 'kind', 'limit', 'budget', 'include', 'exclude',
      'isRegex', 'isWordMatch', 'caseSensitive',
    ]));
    expect((tool.parameters as any).required).toEqual(['query']);
    expect(properties.category.enum).toEqual(['all', 'symbols', 'files', 'text']);
    // The description must not promise an API the code does not use, and it is
    // what the model reads before choosing this tool.
    expect(tool.description).toMatch(/symbols/i);
    expect(tool.description).toMatch(/file names/i);
    expect(tool.description).toMatch(/text/i);
  });

  it('rejects a call without a query', async () => {
    const result = await tool.handler({} as any, ctx());
    expect(result.error).toBe('INVALID_ARGS');
  });

  it('returns matches for a literal metacharacter query', async () => {
    ws.workspaceFolders = [{ uri: { fsPath: '/ws' } }];
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/a.ts' }]);
    ws.findTextInFiles = jest.fn(async (_q: any, _o: any, cb: (r: any) => void) => {
      cb({
        uri: { fsPath: '/ws/src/a.ts' },
        matches: [{ range: { start: { line: 4 } }, preview: [{ text: 'const x = getTools(1);' }] }],
      });
    });
    ws.openTextDocument = jest.fn(async () => ({
      getText: () => 'l1\nl2\nl3\nl4\nconst x = getTools(1);\nl6',
    }));
    commands.executeCommand = jest.fn(async () => []);
    setSearchService(new SearchService({ root: '/ws' }));

    const result = await tool.handler({ query: 'getTools(' } as any, ctx());

    expect(result.error).toBeUndefined();
    expect(result.result).toContain('L5');
    expect(result.result).not.toContain('No results found');

    delete ws.findTextInFiles;
  });

  it('turns an invalid regex into an explicit INVALID_REGEX error', async () => {
    ws.workspaceFolders = [{ uri: { fsPath: '/ws' } }];
    ws.findTextInFiles = jest.fn(async () => undefined);
    commands.executeCommand = jest.fn(async () => []);
    setSearchService(new SearchService({ root: '/ws' }));

    const result = await tool.handler({ query: '(', isRegex: true } as any, ctx());

    expect(result.error).toBe('INVALID_REGEX');
    expect(result.result).toMatch(/invalid regular expression/i);

    delete ws.findTextInFiles;
  });

  it('honours category so a symbols-only call never lists text rows', async () => {
    ws.workspaceFolders = [{ uri: { fsPath: '/ws' } }];
    ws.findFiles = jest.fn(async () => []);
    commands.executeCommand = jest.fn(async () => [{
      name: 'AgentBridge',
      kind: 4,
      location: { uri: { fsPath: '/ws/src/AgentBridge.ts' }, range: { start: { line: 0 } } },
      containerName: 'AgentBridge.ts',
    }]);
    setSearchService(new SearchService({ root: '/ws' }));

    const result = await tool.handler({ query: 'AgentBridge', category: 'symbols' } as any, ctx());

    expect(result.result).toContain('L1');
    expect(result.result).toContain('Class AgentBridge');
    expect(result.result).toContain('1 symbol(s)');
    expect(result.result).toContain('0 text hit(s)');
  });
});
