/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * `SearchService` ownership: the result cache and the file index are global per
 * workspace, so every consumer (each tab's `AgentBridge`) shares one instance
 * and one cache. A second query — as if issued from another tab — must be a
 * cache hit, and `setSearchService(undefined)` must give the next consumer a
 * fresh instance instead of leaking state between tests.
 * (`@anchor:smart-search-pipeline`)
 */

jest.mock(
  'vscode',
  () => ({
    workspace: { workspaceFolders: [] },
    commands: { executeCommand: async () => [] },
  }),
  { virtual: true }
);

import * as vscode from 'vscode';
import {
  getSearchService,
  setSearchService,
  SearchService,
} from '../smartSearch';
import { invalidateSearchCache, smartSearch as facadeSmartSearch } from '../../../../searchProvider';

const ws = vscode.workspace as any;

beforeEach(() => {
  ws.workspaceFolders = [{ uri: { fsPath: '/ws' } }];
  ws.findFiles = jest.fn(async () => [{ fsPath: '/ws/src/AgentBridge.ts' }]);
  ws.openTextDocument = jest.fn(async () => ({
    getText: () => 'l1\nclass AgentBridge {}\nl3',
  }));
  ws.findTextInFiles = jest.fn(async (_q: any, _o: any, cb: (r: any) => void) => {
    cb({
      uri: { fsPath: '/ws/src/AgentBridge.ts' },
      matches: [{ range: { start: { line: 1 } }, preview: [{ text: 'class AgentBridge {}' }] }],
    });
  });
  (vscode.commands as any).executeCommand = jest.fn(async () => []);
});

afterEach(() => {
  setSearchService(undefined);
  delete ws.findTextInFiles;
});

describe('shared SearchService', () => {
  it('getSearchService() returns one instance for every consumer', () => {
    const first = getSearchService();
    const second = getSearchService();

    expect(second).toBe(first);
  });

  it('serves a query issued by a second consumer from the shared cache', async () => {
    const service = getSearchService();

    // First tab.
    await facadeSmartSearch('AgentBridge', {});
    // Second tab: same facade, same service — must not re-run the primitives.
    const second = await facadeSmartSearch('AgentBridge', {});

    expect(ws.findTextInFiles).toHaveBeenCalledTimes(1);
    expect(second.cached).toBe(true);
    expect(service.cache.stats().hits).toBeGreaterThanOrEqual(1);
  });

  it('setSearchService(undefined) yields a fresh instance instead of leaking state', () => {
    const injected = new SearchService({ root: '/ws' });
    setSearchService(injected);
    expect(getSearchService()).toBe(injected);

    setSearchService(undefined);
    const replaced = getSearchService();
    expect(replaced).not.toBe(injected);
  });

  it('invalidateSearchCache() bumps the generation of the shared service', async () => {
    const service = getSearchService();
    await service.smartSearch('AgentBridge', {});
    const before = service.cache.generation;

    invalidateSearchCache();

    expect(service.cache.generation).toBe(before + 1);
  });
});
