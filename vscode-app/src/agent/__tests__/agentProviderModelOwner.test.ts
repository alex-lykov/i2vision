/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * A model id the agent YAML still points at a stale provider must be routed to
 * the provider that actually declares it in `providers.<id>.modelProfiles`.
 * Otherwise the turn reached the proxy, which substituted its own model
 * (`deepseek-v4-pro`) for the one selected in the UI.
 * (`@anchor:selected-model-routing`)
 */

const EXTENSION_CONTEXT = { subscriptions: [] as any[], extensionPath: 'C:/ext' };

const SETTINGS = {
  providers: {
    openai: {
      model: { model: 'gpt-4o-mini', temperature: 0.7, contextLength: 128000 },
      modelProfiles: [
        {
          id: 'kimi-k2.7-code',
          model: 'kimi-k2.7-code',
          url: { baseUrl: 'https://maas.example.com/compatible-mode/v1' },
          authentication: { apiKey: 'sk-profile' },
        },
      ],
    },
    '3dllm': { url: { baseUrl: 'http://localhost:9655' } },
  },
};

jest.mock('vscode', () => {
  const noop = () => undefined;
  const recursive: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : recursive),
    apply: () => recursive,
    construct: () => recursive,
  });
  return new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'extensions') {
          return { getExtension: () => ({ extensionContext: EXTENSION_CONTEXT }) };
        }
        if (prop === 'workspace') {
          return {
            workspaceFolders: [],
            getConfiguration: () => ({ get: (_k: string, d?: any) => d }),
            onDidChangeWorkspaceFolders: () => ({ dispose: noop }),
          };
        }
        if (prop === 'window') {
          return { showErrorMessage: noop, showInformationMessage: noop };
        }
        if (prop === 'EventEmitter') {
          return class {
            event = () => ({ dispose: noop });
            fire = noop;
            dispose = noop;
          };
        }
        return recursive;
      },
    },
  );
}, { virtual: true });

jest.mock('../../vscode', () => require('vscode'), { virtual: true });

beforeAll(() => {
  const store = require('../AgentSettings').AgentSettingsManager
    .getInstance(EXTENSION_CONTEXT)
    .getStore();
  jest.spyOn(store, 'getAll').mockReturnValue(SETTINGS as any);
});

describe('LocalAgentProvider model-owner routing', () => {
  function makeProvider() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { LocalAgentProvider } = require('../LocalAgentProvider');
    const provider = Object.create(LocalAgentProvider.prototype);
    provider.log = () => undefined;
    provider.agentSettings = require('../AgentSettings').AgentSettingsManager.getInstance(EXTENSION_CONTEXT);
    return provider;
  }

  it('finds the provider that declares a bare model id', () => {
    expect(makeProvider().declaringProvider('kimi-k2.7-code', '3dllm')).toBe('openai');
  });

  it('ignores the provider the agent already points at', () => {
    expect(makeProvider().declaringProvider('kimi-k2.7-code', 'openai')).toBe('');
  });

  it('leaves an undeclared id alone', () => {
    expect(makeProvider().declaringProvider('some-other-model', '3dllm')).toBe('');
  });
});
