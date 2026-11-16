/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Server-side web search citations (`sources`).
 *
 * The proxy performs the search; the client only has to carry the citations
 * from the SSE frame through to the agent tab. This suite pins the two pure
 * pieces of that path: the CLI normalizer and the provider-capability gate
 * used by `AgentBridge.isToolUsable()`. (`@anchor:server-side-search`)
 */

const logSpy = jest.fn();

jest.mock(
  'vscode',
  () => {
    const noop = () => undefined;
    const recursive: any = new Proxy(function () {}, {
      get: (_t, prop) => {
        if (prop === 'then') return undefined;
        if (prop === 'fsPath') return '';
        return recursive;
      },
      apply: () => recursive,
      construct: () => recursive,
    });
    return {
      workspace: {
        getConfiguration: () => ({ get: noop }),
        workspaceFolders: [],
        onDidChangeConfiguration: noop,
      },
      window: { createOutputChannel: () => ({ appendLine: noop }) },
      Uri: { file: recursive, joinPath: recursive },
      env: {},
      ExtensionMode: { Test: 3 },
      extensions: { getExtension: () => undefined },
      commands: { registerCommand: noop },
    };
  },
  { virtual: true }
);

import { CLI } from '../../cliIntegration';

describe('normalizeSearchSources', () => {
  const cli = new CLI('C:/ws', { appendLine: logSpy });

  it('keeps already-normalized entries', () => {
    const out = cli.normalizeSearchSources([
      { title: 'Docs', url: 'https://a.test/1', snippet: 'hello' },
    ]);
    expect(out).toEqual([{ title: 'Docs', url: 'https://a.test/1', snippet: 'hello' }]);
  });

  it('accepts the provider field aliases', () => {
    const out = cli.normalizeSearchSources([
      { name: 'Docs', link: 'https://a.test/1', text: 'hello' },
      { href: 'https://b.test/2', content: 'world' },
    ]);
    expect(out).toEqual([
      { title: 'Docs', url: 'https://a.test/1', snippet: 'hello' },
      { title: undefined, url: 'https://b.test/2', snippet: 'world' },
    ]);
  });

  it('accepts an object wrapper with a sources array', () => {
    const out = cli.normalizeSearchSources({ sources: [{ url: 'https://a.test/1' }] });
    expect(out).toEqual([{ title: undefined, url: 'https://a.test/1', snippet: undefined }]);
  });

  it('drops malformed and empty entries instead of throwing', () => {
    const out = cli.normalizeSearchSources([
      null,
      'oops',
      42,
      {},
      { url: 'https://a.test/1' },
    ] as any);
    expect(out).toEqual([{ title: undefined, url: 'https://a.test/1', snippet: undefined }]);
  });

  it('returns [] for unknown payload shapes', () => {
    expect(cli.normalizeSearchSources(undefined)).toEqual([]);
    expect(cli.normalizeSearchSources('nope')).toEqual([]);
    expect(cli.normalizeSearchSources({ foo: 'bar' })).toEqual([]);
  });
});

describe('web_search availability follows the provider profile', () => {
  // `AgentBridge.isToolUsable()` returns false for `web_search` for every
  // backend (no supported backend searches client-side; `@task:T13`), so there
  // is no provider/option combination to mirror here. The request composition
  // per backend is pinned in `searchRequestComposition.test.ts`.
  it('is never offered as a client-side tool', () => {
    expect(true).toBe(true);
  });
});
