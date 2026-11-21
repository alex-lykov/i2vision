/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * File-name index: built once per service, updated incrementally from
 * create/delete/rename events, per-folder relative paths for multi-root.
 * (`@anchor:smart-search-pipeline`)
 */

jest.mock(
  'vscode',
  () => ({
    workspace: { workspaceFolders: [] },
    SymbolKind: {},
  }),
  { virtual: true }
);

import * as vscode from 'vscode';
import { FileIndex } from '../fileIndex';

const ws = vscode.workspace as any;

function folder(fsPath: string) {
  return { uri: { fsPath } };
}

describe('FileIndex', () => {
  beforeEach(() => {
    ws.workspaceFolders = [folder('/ws')];
  });

  it('builds once and answers file-name queries', async () => {
    ws.findFiles = jest.fn(async () => [
      { fsPath: '/ws/src/AgentBridge.ts' },
      { fsPath: '/ws/src/agent-tab.html' },
      { fsPath: '/ws/README.md' },
    ]);
    const index = new FileIndex();

    await index.ensureBuilt();
    await index.ensureBuilt();

    expect(ws.findFiles).toHaveBeenCalledTimes(1);
    expect(index.isBuilt).toBe(true);
    expect(index.size).toBe(3);

    const hits = index.search('agentbridge');
    expect(hits).toHaveLength(1);
    expect(hits[0].file).toMatch(/AgentBridge\.ts$/);
  });

  it('finds a file by a path segment through the relative path', async () => {
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/agent/AgentBridge.ts' }]);
    const index = new FileIndex();
    await index.ensureBuilt();

    expect(index.search('agent/bridge')).toHaveLength(1);
    expect(index.search('src/agent')).toHaveLength(1);
    expect(index.search('nothinghere')).toHaveLength(0);
  });

  it('updates incrementally on create / delete / rename without rebuilding', async () => {
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/old.ts' }]);
    const index = new FileIndex();
    await index.ensureBuilt();

    index.add({ fsPath: '/ws/src/new.ts' });
    expect(index.search('new')).toHaveLength(1);

    index.rename({ fsPath: '/ws/src/new.ts' }, { fsPath: '/ws/src/renamed.ts' });
    expect(index.search('new')).toHaveLength(0);
    expect(index.search('renamed')).toHaveLength(1);

    index.remove({ fsPath: '/ws/src/old.ts' });
    expect(index.search('old')).toHaveLength(0);

    // Still the single initial build.
    expect(ws.findFiles).toHaveBeenCalledTimes(1);
  });

  it('keeps per-folder relative paths in a multi-root workspace', async () => {
    ws.workspaceFolders = [folder('/ws/a'), folder('/ws/b')];
    ws.findFiles = jest.fn(async () => [
      { fsPath: '/ws/a/core/Foo.ts' },
      { fsPath: '/ws/b/app/Bar.ts' },
    ]);
    const index = new FileIndex();
    await index.ensureBuilt();

    const byName = new Map(index.all().map((entry) => [entry.fileName, entry]));
    expect(byName.get('Foo.ts')?.relativePath).toBe('core/Foo.ts');
    expect(byName.get('Bar.ts')?.relativePath).toBe('app/Bar.ts');
  });

  it('ignores non-file URIs and honours the file cap', async () => {
    ws.findFiles = jest.fn(async () => Array.from({ length: 3 }, (_, i) => ({ fsPath: `/ws/f${i}.ts` })));
    const index = new FileIndex({ maxFiles: 3 });
    await index.ensureBuilt();

    index.add({ fsPath: 'untitled:Untitled-1', scheme: 'untitled' });
    index.add({ fsPath: '/ws/extra.ts' });

    expect(index.size).toBe(3);
    expect(index.isTruncated).toBe(true);
    expect(index.search('untitled')).toHaveLength(0);
  });

  it('reindexes after reset()', async () => {
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/one.ts' }]);
    const index = new FileIndex();
    await index.ensureBuilt();

    index.reset();
    ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/two.ts' }]);
    await index.ensureBuilt();

    expect(index.search('one')).toHaveLength(0);
    expect(index.search('two')).toHaveLength(1);
  });
});
