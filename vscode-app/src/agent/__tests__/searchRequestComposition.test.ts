/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider-matrix test for tool/search composition.
 *
 * The provider PROFILE declares facts (`tooling` + `search.executor`); one
 * composer turns them into the request shape. This file asserts, per profile:
 *   - what `bodyTools` carries (function tools, server tools, none);
 *   - whether the prompt catalog is present;
 *   - which search flags travel.
 *
 * (`@anchor:tooling-descriptor`) (`@anchor:search-capability`)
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
  getSearchExecutor,
  getTooling,
  NATIVE_TOOL_CHANNEL_RULE,
  SEARCH_TURN_RULE_BEGIN,
  SEARCH_TURN_RULE_END,
  SERVER_TOOL_NAMES,
  stripSearchTurnRule,
  wrapSearchTurnRule,
} from '../../providers/ProviderProfile';
import { composeToolRequest } from '../../providers/ToolRequestComposer';

const READ_FILE_TOOL = { type: 'function', function: { name: 'read_file', parameters: {} } } as any;

const SERVER_DECLARATIONS = [
  { type: 'deepseek_web_search', name: 'deepseek_web_search' },
  { type: 'deepseek_read_url', name: 'deepseek_read_url' },
];

describe('search capability is provider-profile data', () => {
  it('maps every executor onto its legacy backend view', () => {
    expect(getSearchBackend(getProviderProfile('free-deepseek'))).toBe('proxy-sources');
    expect(getSearchBackend(getProviderProfile('3dllm'))).toBe('proxy-sources');
    expect(getSearchBackend(getProviderProfile('deepseek'))).toBe('server-tools');
    expect(getSearchBackend(getProviderProfile('ollama'))).toBe('none');
    expect(getSearchBackend(getProviderProfile('mistral'))).toBe('none');
    expect(getSearchBackend(getProviderProfile('inception'))).toBe('none');
  });

  it('gives the server executor an explicit server-tool list', () => {
    const profile = getProviderProfile('deepseek');
    expect(profile.search?.serverTools).toEqual(expect.arrayContaining([...SERVER_TOOL_NAMES]));
    expect(getSearchExecutor(profile)).toBe('server');
    expect(profile.search?.coexistWithFunctions).toBe(true);
  });
});

describe('composer matrix: body tools, prompt catalog, search flags', () => {
  it('proxy / prompt channel: no wire tools, full catalog, boolean search only', () => {
    const composed = composeToolRequest(getProviderProfile('free-deepseek'), [READ_FILE_TOOL], true);
    expect(composed.bodyTools).toBeUndefined();
    expect(composed.promptCatalog).toEqual([READ_FILE_TOOL]);
    expect(composed.nativeChannel).toBe(false);
    expect(composed.searchFlags).toEqual({ search_enabled: true, search: true });
  });

  it('server / native channel: functions and server tools share tools[]', () => {
    const profile = getProviderProfile('deepseek');
    const composed = composeToolRequest(profile, [READ_FILE_TOOL], true);
    expect(composed.bodyTools).toEqual([READ_FILE_TOOL, ...SERVER_DECLARATIONS]);
    expect(composed.promptCatalog).toEqual([]);
    expect(composed.nativeChannel).toBe(true);
    expect(composed.searchFlags.search_enabled).toBe(true);
    expect(composed.searchFlags.search).toBe(true);
    expect(composed.searchFlags.serverTools).toEqual([...SERVER_TOOL_NAMES]);
  });

  it('server / native channel on a non-search turn: functions only', () => {
    const composed = composeToolRequest(getProviderProfile('deepseek'), [READ_FILE_TOOL], false);
    expect(composed.bodyTools).toEqual([READ_FILE_TOOL]);
    expect(composed.searchFlags).toEqual({ search_enabled: false });
  });

  it('native / no search: functions on the wire, empty catalog', () => {
    const composed = composeToolRequest(getProviderProfile('mistral'), [READ_FILE_TOOL], false);
    expect(composed.bodyTools).toEqual([READ_FILE_TOOL]);
    expect(composed.promptCatalog).toEqual([]);
    expect(composed.nativeChannel).toBe(true);
    expect(composed.searchFlags).toEqual({ search_enabled: false });
  });

  it('prompt / no search: catalog present, nothing on the wire', () => {
    const composed = composeToolRequest(getProviderProfile('ollama'), [READ_FILE_TOOL], false);
    expect(composed.bodyTools).toBeUndefined();
    expect(composed.promptCatalog).toEqual([READ_FILE_TOOL]);
    expect(composed.searchFlags).toEqual({ search_enabled: false });
  });
});

describe('CLI.callLLM composes the request from the profile', () => {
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

  it('proxy: search flags travel, no tools[] on the wire (prompt channel)', async () => {
    const req = await run('free-deepseek', true);
    expect(req.search_enabled).toBe(true);
    expect(req.search).toBe(true);
    expect(req.serverTools).toBeUndefined();
    expect(req.tools).toBeUndefined();
  });

  it('server: one tools[] carries functions and server tools', async () => {
    const req = await run('deepseek', true);
    expect(req.search).toBe(true);
    expect(req.search_enabled).toBe(true);
    expect(req.tools).toEqual([READ_FILE_TOOL, ...SERVER_DECLARATIONS]);
    expect(req.serverTools).toEqual([...SERVER_TOOL_NAMES]);
  });

  it('none: the search toggle is not forwarded and no tools are hidden', async () => {
    const req = await run('ollama', true);
    expect(req.search_enabled).toBe(false);
    expect(req.search).toBeUndefined();
    expect(req.serverTools).toBeUndefined();
    // Prompt channel: tools are taught in the prompt, never sent as `tools`.
    expect(req.tools).toBeUndefined();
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

  function allText(msgs: Array<{ role: string; content: string }>) {
    return msgs.map(m => m.content).join('\n');
  }

  function systemText(msgs: Array<{ role: string; content: string }>) {
    return msgs.filter(m => m.role === 'system').map(m => m.content).join('\n');
  }

  it('server: states that web search is on this turn', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const msgs = await prepared(adapter, 'deepseek', true);
    const system = systemText(msgs);
    expect(system).toContain(SEARCH_TURN_RULE_BEGIN);
    expect(system).toContain('deepseek_web_search');
    expect(system.toLowerCase()).toContain('web search is on');
    // The rule must not read as "the tool exists somewhere but you cannot call
    // it" — that is what made a thinking-on turn answer "no mechanism to emit
    // search calls". (`@anchor:search-capability`)
    expect(system).not.toContain('must not be emitted as function calls');
  });

  it('AC5: a native provider gets the native-channel rule, not the text catalog', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const text = allText(await prepared(adapter, 'deepseek', true));
    expect(text).toContain(NATIVE_TOOL_CHANNEL_RULE);
    expect(text).not.toContain('AVAILABLE TOOLS (JSON format)');
    expect(text).not.toContain('Output ONLY:');
  });

  it('scopes the text catalog to the listed function tools on a prompt-channel search turn', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const msgs = await prepared(adapter, 'free-deepseek', true);
    const text = allText(msgs);
    expect(text).toContain('AVAILABLE TOOLS (JSON format)');
    expect(text).toContain('Web search is separate and needs no function call');
  });

  it('proxy: states the same capability for the proxy backend', async () => {
    const adapter = new LLMAdapter(new CLI('C:/ws', { appendLine: () => undefined }), diag);
    const system = systemText(await prepared(adapter, 'free-deepseek', true));
    expect(system).toContain(SEARCH_TURN_RULE_BEGIN);
    expect(system.toLowerCase()).toContain('web search is on');
  });

  it('none: a provider without an executor never claims web access', async () => {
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
