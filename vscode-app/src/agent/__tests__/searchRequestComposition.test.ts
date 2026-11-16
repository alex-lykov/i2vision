/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Aligned web-search capability: the provider PROFILE decides the search shape,
 * never a provider-name branch. `CLI.callLLM` composes it once:
 *
 *   - `server-tools` (official DeepSeek) — the API declares/executes
 *     `deepseek_web_search`; the provider receives `search: true` + the
 *     `serverTools` names and drops function tools.
 *   - `proxy-sources` (free-deepseek / 3dllm) — the proxy searches; it receives
 *     the boolean `search_enabled` and keeps function tools.
 *   - `none` — the toggle is ignored entirely.
 *
 * And the client `web_search` function tool is never offered, because no
 * supported backend performs search client-side (`@task:T13`).
 * (`@anchor:server-side-search`) (`@task:T12`)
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
import { getProviderProfile, getSearchBackend } from '../../providers/ProviderProfile';

const READ_FILE_TOOL = { type: 'function', function: { name: 'read_file', parameters: {} } } as any;

describe('search capability is provider-profile data', () => {
  it('declares a backend for every search-capable provider and none for the rest', () => {
    expect(getSearchBackend(getProviderProfile('free-deepseek'))).toBe('proxy-sources');
    expect(getSearchBackend(getProviderProfile('3dllm'))).toBe('proxy-sources');
    expect(getSearchBackend(getProviderProfile('deepseek'))).toBe('server-tools');
    expect(getSearchBackend(getProviderProfile('ollama'))).toBe('none');
    expect(getSearchBackend(getProviderProfile('mistral'))).toBe('none');
  });

  it('gives the server-tools backend an explicit server-tool list', () => {
    const tools = getProviderProfile('deepseek').search?.serverTools ?? [];
    expect(tools).toEqual(expect.arrayContaining(['deepseek_web_search', 'deepseek_read_url']));
  });
});

describe('CLI.callLLM composes the search request from the profile', () => {
  let cli: CLI;
  let seen: any[];

  beforeEach(() => {
    cli = new CLI('C:/ws', { appendLine: logSpy });
    seen = [];
    // Capture exactly what would reach the provider; no network.
    (cli as any).getProvider = async () => ({
      getProviderName: () => 'stub',
      callAPI: async (req: any) => {
        seen.push(req);
        return { text: 'ok', tool_calls: [] };
      },
    });
  });

  async function run(provider: string, searchEnabled: boolean) {
    await cli.callLLM(
      'some-model',
      [{ role: 'user', content: 'weather in Brussels?' }] as any,
      { search_enabled: searchEnabled } as any,
      [READ_FILE_TOOL],
      false,
      provider
    );
    return seen[0];
  }

  it('proxy-sources: search turn marker + boolean flag, function tools kept', async () => {
    const req = await run('free-deepseek', true);
    expect(req.search_enabled).toBe(true);
    expect(req.search).toBe(true);
    expect(req.serverTools).toBeUndefined();
    expect(req.tools).toEqual([READ_FILE_TOOL]);
  });

  it('server-tools: declares server tools and marks the turn as a search turn', async () => {
    const req = await run('deepseek', true);
    expect(req.search).toBe(true);
    expect(req.serverTools).toEqual(
      expect.arrayContaining(['deepseek_web_search', 'deepseek_read_url'])
    );
  });

  it('none: the search toggle is not forwarded at all', async () => {
    const req = await run('ollama', true);
    expect(req.search_enabled).toBe(false);
    expect(req.search).toBeUndefined();
    expect(req.serverTools).toBeUndefined();
  });

  it('search off: no backend gets a search turn', async () => {
    for (const provider of ['free-deepseek', 'deepseek']) {
      seen = [];
      const req = await run(provider, false);
      expect(req.search_enabled).toBe(false);
      expect(req.search).toBeUndefined();
      expect(req.serverTools).toBeUndefined();
    }
  });
});
