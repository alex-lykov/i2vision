/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * `composeToolRequest` is the single place that turns provider facts plus a
 * turn's tools into the request shape. One case per search executor, plus the
 * two cross-cutting facts (`coexistWithFunctions`, `wireToolShape: 'none'`).
 * (`@anchor:tooling-descriptor`) (`@anchor:search-capability`)
 */

import {
  getProviderProfile,
  SERVER_TOOL_NAMES,
  type ProviderProfile,
} from '../ProviderProfile';
import { composeToolRequest, isWebSearchUsable } from '../ToolRequestComposer';

const READ_FILE = {
  type: 'function',
  function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
} as any;

const WEB_SEARCH = {
  type: 'function',
  function: { name: 'web_search', description: 'search', parameters: { type: 'object', properties: {} } },
} as any;

const SERVER_DECLARATIONS = [
  { type: 'deepseek_web_search', name: 'deepseek_web_search' },
  { type: 'deepseek_read_url', name: 'deepseek_read_url' },
];

/** A profile with the given facts only — no dependence on the shipped matrix. */
function profileWith(tooling: ProviderProfile['tooling'], search?: ProviderProfile['search']): ProviderProfile {
  return {
    ...getProviderProfile('ollama'),
    id: 'ollama',
    tooling,
    search,
  };
}

describe('composeToolRequest — one case per executor', () => {
  it("executor 'proxy' (prompt channel): catalog only, boolean search", () => {
    const composed = composeToolRequest(getProviderProfile('free-deepseek'), [READ_FILE], true);
    expect(composed.bodyTools).toBeUndefined();
    expect(composed.promptCatalog).toEqual([READ_FILE]);
    expect(composed.nativeChannel).toBe(false);
    expect(composed.searchFlags).toEqual({ search_enabled: true, search: true });
  });

  it("executor 'server' + coexist: functions and server tools in one array", () => {
    const composed = composeToolRequest(getProviderProfile('deepseek'), [READ_FILE], true);
    expect(composed.bodyTools).toEqual([READ_FILE, ...SERVER_DECLARATIONS]);
    expect(composed.promptCatalog).toEqual([]);
    expect(composed.nativeChannel).toBe(true);
    expect(composed.searchFlags.serverTools).toEqual([...SERVER_TOOL_NAMES]);
  });

  it("executor 'server' without coexist: server tools only", () => {
    const profile = profileWith(
      { functionChannel: 'native', wireToolShape: 'openai-functions' },
      { executor: 'server', serverTools: [...SERVER_TOOL_NAMES], coexistWithFunctions: false },
    );
    const composed = composeToolRequest(profile, [READ_FILE], true);
    expect(composed.bodyTools).toEqual(SERVER_DECLARATIONS);
    expect(JSON.stringify(composed.bodyTools)).not.toContain('read_file');
    expect(composed.searchFlags.serverTools).toEqual([...SERVER_TOOL_NAMES]);
  });

  it("executor 'client': web_search is a real function tool on the wire", () => {
    const profile = profileWith(
      { functionChannel: 'native', wireToolShape: 'openai-functions' },
      { executor: 'client' },
    );
    const composed = composeToolRequest(profile, [READ_FILE, WEB_SEARCH], true);
    expect(composed.bodyTools).toEqual([READ_FILE, WEB_SEARCH]);
    expect(composed.promptCatalog).toEqual([]);
    expect(composed.searchFlags).toEqual({ search_enabled: true });
    expect(composed.searchFlags.serverTools).toBeUndefined();
  });

  it("executor 'none': no search flags whatever the toggle says", () => {
    const composed = composeToolRequest(getProviderProfile('openai'), [READ_FILE], true);
    expect(composed.searchFlags).toEqual({ search_enabled: false });
    expect(composed.bodyTools).toEqual([READ_FILE]);
  });

  it("wire shape 'none': no body tools even on a native channel", () => {
    const profile = profileWith({ functionChannel: 'native', wireToolShape: 'none' });
    const composed = composeToolRequest(profile, [READ_FILE], false);
    expect(composed.bodyTools).toBeUndefined();
    expect(composed.promptCatalog).toEqual([]);
    expect(composed.nativeChannel).toBe(false);
  });

  it('an empty tool list yields no body tools field', () => {
    const composed = composeToolRequest(getProviderProfile('deepseek'), [], false);
    expect(composed.bodyTools).toBeUndefined();
  });
});

describe('isWebSearchUsable — descriptor-driven visibility', () => {
  it('offers web_search only for the client executor', () => {
    expect(isWebSearchUsable(profileWith(
      { functionChannel: 'native', wireToolShape: 'openai-functions' },
      { executor: 'client' },
    ))).toBe(true);
    for (const executor of ['server', 'proxy', 'none'] as const) {
      expect(isWebSearchUsable(profileWith(
        { functionChannel: 'prompt', wireToolShape: 'none' },
        { executor, ...(executor === 'server' ? { serverTools: [...SERVER_TOOL_NAMES] } : {}) },
      ))).toBe(false);
    }
  });

  it('hides web_search for every shipped provider (none is client-side today)', () => {
    for (const id of ['mistral', 'ollama', 'deepseek', 'free-deepseek', '3dllm', 'inception', 'openai']) {
      expect(isWebSearchUsable(getProviderProfile(id))).toBe(false);
    }
  });
});
