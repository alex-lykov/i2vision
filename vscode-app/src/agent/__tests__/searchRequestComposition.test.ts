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
 * supported backend performs search client-side (`@anchor:client-search-deferred`).
 * (`@anchor:server-side-search`) (`@anchor:search-capability`)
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
import { LLMAdapter } from '../AgentBridge.LLMAdapter';
import {
  getProviderProfile,
  getSearchBackend,
  SEARCH_TURN_RULE_BEGIN,
  SEARCH_TURN_RULE_END,
  stripSearchTurnRule,
  wrapSearchTurnRule,
} from '../../providers/ProviderProfile';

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

/**
 * A declared server tool is invisible in the function-tool catalog, so on a
 * search turn the prompt must say "web access is ON" — otherwise the model
 * answers "none of my tools can fetch it" and never triggers the search.
 * (`@anchor:search-capability`)
 */
describe('prepareMessages injects the search-turn capability block', () => {
  const diag = { log: () => undefined } as any;
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }] as any;

  function configFor(providerId: string, searchEnabled: boolean) {
    return {
      modelId: 'deepseek-flash',
      provider: providerId,
      contextLength: 100000,
      maxOutputTokens: 1024,
      temperature: 0,
      topP: 1,
      thinkingEnabled: false,
      searchEnabled,
      providerProfile: getProviderProfile(providerId),
      // Exactly what AgentBridge passes from settings; the catalog part is off
      // by default, so without it there is no `tool-protocol` part to scope.
      prompt: { coreRulesEnabled: true, projectContextEnabled: true, toolProtocolEnabled: true, coreRulesText: '', projectContextText: '' },
    } as any;
  }

  async function prepared(adapter: LLMAdapter, providerId: string, searchEnabled: boolean) {
    const msgs = await (adapter as any).prepareMessages(
      configFor(providerId, searchEnabled),
      [
        { role: 'system', content: 'You are a coding assistant.' },
        { role: 'user', content: 'weather in Brussels?' },
      ],
      tools
    );
    return msgs as Array<{ role: string; content: string }>;
  }

  function systemText(msgs: Array<{ role: string; content: string }>) {
    return msgs.filter(m => m.role === 'system').map(m => m.content).join('\n');
  }

  it('server-tools: states that web search is on this turn', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const system = systemText(await prepared(adapter, 'deepseek', true));
    expect(system).toContain(SEARCH_TURN_RULE_BEGIN);
    expect(system).toContain('deepseek_web_search');
    expect(system.toLowerCase()).toContain('web search is on');
    // The rule must not read as "the tool exists somewhere but you cannot call
    // it" — that is what made a thinking-on turn answer "no mechanism to emit
    // search calls". (`@anchor:search-capability`)
    expect(system).not.toContain('must not be emitted as function calls');
  });

  it('scopes the tool-call protocol to the listed function tools on a search turn', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const msgs = await prepared(adapter, 'deepseek', true);
    const all = msgs.map(m => m.content).join('\n');
    // The catalog is a session-level part placed in the first user message.
    expect(all).toContain('Web search is separate and needs no function call');
  });

  it('proxy-sources: states the same capability for the proxy backend', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const system = systemText(await prepared(adapter, 'free-deepseek', true));
    expect(system).toContain(SEARCH_TURN_RULE_BEGIN);
    expect(system.toLowerCase()).toContain('web search is on');
  });

  it('none: a provider without a backend never claims web access', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const system = systemText(await prepared(adapter, 'ollama', true));
    expect(system).not.toContain(SEARCH_TURN_RULE_BEGIN);
    expect(system.toLowerCase()).not.toContain('web access is on');
  });

  it('re-injects once per call and strips it again when Search is turned off', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const on = systemText(await prepared(adapter, 'deepseek', true));
    expect(on.split(SEARCH_TURN_RULE_BEGIN)).toHaveLength(2);
    const off = systemText(await prepared(adapter, 'deepseek', false));
    expect(off).not.toContain(SEARCH_TURN_RULE_BEGIN);
    expect(off).toContain('You are a coding assistant.');
  });
});

describe('search-turn block helpers', () => {
  it('strip is idempotent and keeps surrounding text', () => {
    const text = `before\n\n${wrapSearchTurnRule('RULE')}\n\nafter`;
    const stripped = stripSearchTurnRule(text);
    expect(stripped).toBe('before\n\nafter');
    expect(stripSearchTurnRule(stripped)).toBe(stripped);
    expect(stripped).not.toContain(SEARCH_TURN_RULE_END);
  });

  it('strip leaves text without a block untouched', () => {
    expect(stripSearchTurnRule('plain')).toBe('plain');
  });
});
