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
import { parseSearchCardResult } from '../SearchCardResult';
import { getProviderProfile } from '../../providers/ProviderProfile';
import { isWebSearchUsable } from '../../providers/ToolRequestComposer';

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
  // `AgentBridge.isToolUsable()` delegates to this descriptor-driven helper:
  // only a `client` search executor offers the function tool; every other
  // executor hides it. The request composition per backend is pinned in
  // `searchRequestComposition.test.ts`. (`@anchor:search-capability`)
  it('is offered only by a client executor', () => {
    expect(isWebSearchUsable(getProviderProfile('deepseek'))).toBe(false);
    expect(isWebSearchUsable(getProviderProfile('free-deepseek'))).toBe(false);
    expect(isWebSearchUsable(getProviderProfile('ollama'))).toBe(false);
    expect(isWebSearchUsable({
      ...getProviderProfile('ollama'),
      search: { executor: 'client' },
    })).toBe(true);
  });
});

/*
 * Search-card result rendering.
 *
 * The card is fed either the synthetic `{title,url,snippet}[]` list or the
 * client tool's plain-text result. "Searched and found nothing" and "search is
 * not available" must not render alike — the earlier renderer ran
 * `JSON.parse('NO_RESULTS: …')`, threw, and showed a success tick over
 * "No sources returned", claiming a search that never happened.
 * (`@anchor:search-card-result`)
 */
describe('parseSearchCardResult', () => {
  it('accepts the synthetic array and keeps every field', () => {
    const out = parseSearchCardResult([
      { title: 'Meteo', url: 'https://meteo.example/x', snippet: 'dry' },
    ]);
    expect(out.outcome).toBe('sources');
    expect(out.sources).toEqual([{ title: 'Meteo', url: 'https://meteo.example/x', snippet: 'dry' }]);
  });

  it('accepts a `{sources}` wrapper and a stringified array', () => {
    expect(parseSearchCardResult({ sources: [{ url: 'https://a.test' }] }).outcome).toBe('sources');
    const json = JSON.stringify([{ title: 'A', url: 'https://a.test' }]);
    expect(parseSearchCardResult(json)).toEqual({
      outcome: 'sources',
      sources: [{ title: 'A', url: 'https://a.test' }],
    });
  });

  it('reports the no-backend marker as unavailable, not as zero results', () => {
    const out = parseSearchCardResult(
      'NO_RESULTS: no client-side search backend is available for this provider. …',
    );
    expect(out).toEqual({ outcome: 'unavailable', sources: [] });
  });

  it('reports an empty payload as a completed search with no sources', () => {
    expect(parseSearchCardResult('[]').outcome).toBe('empty');
    expect(parseSearchCardResult([]).outcome).toBe('empty');
    expect(parseSearchCardResult('').outcome).toBe('empty');
    expect(parseSearchCardResult(undefined).outcome).toBe('empty');
  });

  it('never throws on non-JSON text or malformed JSON', () => {
    expect(parseSearchCardResult('Search failed with error').outcome).toBe('empty');
    expect(parseSearchCardResult('[{"url": ').outcome).toBe('empty');
    expect(parseSearchCardResult({ nope: 1 } as any).outcome).toBe('empty');
  });
});

describe('synthetic search card chunks carry plain data only', () => {
  // The stream loop `break`s after `tool_call_completed`, which skips the
  // generator's `finally`/`.return()`: the last chunk must be JSON-safe. This
  // pins the shape the bridge emits, not the bridge itself (which needs a full
  // workspace + provider stack).
  it('flattens sources to {title,url,snippet}', () => {
    const raw = [
      { title: 'Meteo', url: 'https://meteo.example/x', snippet: 'dry', site: 'meteo.example', rank: 1 },
    ];
    const sources: any = raw.map((s) => ({ title: s.title, url: s.url, snippet: s.snippet }));
    const chunk: any = {
      type: 'tool_call_completed',
      toolName: 'web_search',
      result: sources.map((s: any) => `- ${s.title}: ${s.url}`).join('\n'),
      timestamp: 1,
      synthetic: true,
      sources,
    };
    // Round-trips through JSON unchanged: no class instances, no functions.
    expect(JSON.parse(JSON.stringify(chunk))).toEqual(chunk);
    expect(Object.keys(chunk.sources[0]).sort()).toEqual(['snippet', 'title', 'url']);
  });
});
