/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * T11: `AgentTabManager.changeProvider()` still wires the session manager per
 * provider. This suite drives the real (private) method with a minimal tab
 * state and pins the session-manager URL per provider — in particular the
 * official DeepSeek branch added by T11.
 *
 * `vscode` is stubbed with a recursive no-op proxy because `AgentTabManager`
 * touches the API from its import graph; the objects the test reads back
 * (`extensions.getExtension`, `window.showErrorMessage`) are real values.
 */

// `storagePath` is only used by `SettingsStore` to locate the settings file
// (no workspace folder in tests); the store itself is replaced below.
const EXTENSION_CONTEXT = { subscriptions: [] as any[], extensionPath: 'C:/ext' };

const showErrorMessage = jest.fn();
const showInformationMessage = jest.fn();

jest.mock(
  'vscode',
  () => {
    const noop = () => undefined;
    const passthrough = <T>(value: T) => value;
    const recursive: any = new Proxy(function () {}, {
      get: (_target, prop) => {
        if (prop === 'then') return undefined;
        if (prop === 'fsPath') return '';
        return recursive;
      },
      apply: () => recursive,
      construct: () => recursive,
    });
    // Extension/workspace lookups must yield usable objects, not the proxy.
    const extensions = { getExtension: () => ({ extensionContext: EXTENSION_CONTEXT }) };
    const window = { showErrorMessage, showInformationMessage, createWebviewPanel: () => recursive };
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'extensions') return extensions;
          if (prop === 'window') return window;
          if (prop === 'EventEmitter') {
            return class {
              private handlers: ((value: unknown) => void)[] = [];
              event = (handler: (value: unknown) => void) => {
                this.handlers.push(handler);
                return { dispose: noop };
              };
              fire = (value: unknown) => this.handlers.forEach((h) => h(value));
              dispose = noop;
            };
          }
          if (prop === 'Uri') return { file: passthrough };
          return recursive;
        },
      },
    );
  },
  { virtual: true },
);

const SETTINGS = {
  deepseek: { baseUrl: 'https://api.deepseek.com' },
  proxy: { baseUrl: 'http://proxy.local' },
  mistral: { baseUrl: 'https://api.mistral.ai' },
  streaming: { enabled: true, showThinkingIndicator: false },
};

const agentProvider = {
  clearConfigCache: jest.fn(),
  getConfig: jest.fn((_layer: string) => {
    const model = { provider: 'ollama', id: 'llama3.2:3b', contextLength: 8192 };
    // `changeProvider()` mutates `model` in place before persisting it.
    return { provider: 'ollama', id: 'llama3.2:3b', model };
  }),
  updateConfig: jest.fn(async () => undefined),
  onDidChangeRules: undefined,
};

const settingsManager = { getSettings: () => SETTINGS };

// `changeProvider()` reads session-manager URLs from the module-level
// `AgentSettingsManager` singleton (built once, from the real defaults), not
// from `manager.settingsManager`. Replace the backing store for the whole
// suite so every provider branch sees the same fixed settings.
beforeAll(() => {
  const store = require('../AgentSettings').AgentSettingsManager
    .getInstance(EXTENSION_CONTEXT)
    .getStore();
  jest.spyOn(store, 'getAll').mockReturnValue(SETTINGS);
});

function makeManager() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AgentTabManager } = require('../AgentTabManager');
  const context = {
    extensionPath: 'C:/ext',
    extensionUri: {},
    subscriptions: [],
    globalState: { get: () => undefined, update: async () => undefined },
    workspaceState: { get: () => undefined, update: async () => undefined },
    secrets: { get: async () => undefined, store: async () => undefined },
    storageUri: undefined,
    extensionContext: EXTENSION_CONTEXT,
    workspaceRoot: undefined,
  } as any;
  const manager = Object.create(AgentTabManager.prototype);
  manager.context = context;
  manager.agentProvider = agentProvider;
  manager.settingsManager = settingsManager;  manager.webviewPanel = null;
  manager.historyManager = undefined;
  manager.loadedConversationTimeout = undefined;
  manager.isProcessing = false;
  manager.log = () => undefined;
  manager.sendToWebview = () => undefined;
  manager.activeTabId = 'tab-1';
  const setSessionManager = jest.fn();
  manager.currentAgentBridge = { updateConfig: jest.fn(), reload: jest.fn(), setSessionManager };
  manager.tabs = new Map([
    ['tab-1', { tabId: 'tab-1', layer: 'core', contextMeter: { configure: jest.fn() }, history: [] }],
  ]);
  return { manager, setSessionManager };
}

function sessionManager(setSessionManager: jest.Mock): any {
  return setSessionManager.mock.calls[0][0];
}

describe('AgentTabManager.changeProvider — session manager per provider (T11)', () => {
  beforeEach(() => {
    showErrorMessage.mockClear();
    agentProvider.clearConfigCache.mockClear();
    agentProvider.updateConfig.mockClear();
  });

  it('AC5: deepseek switches config but gets a stateless session manager', async () => {
    const { manager, setSessionManager } = makeManager();

    await (manager as any).changeProvider('deepseek');

    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(agentProvider.updateConfig).toHaveBeenCalledWith('core', {
      provider: 'deepseek',
      model: 'deepseek-flash',
    });
    // The official API is stateless. A ProxySessionManager here pointed its
    // session probe at api.deepseek.com, answered 401 and reported every turn
    // as "Session unhealthy".
    expect(setSessionManager).toHaveBeenCalledTimes(1);
    expect(sessionManager(setSessionManager).name).toBe('Null');
  });

  it('keeps the proxy-routed providers on the proxy URL (contrast)', async () => {
    const { manager, setSessionManager } = makeManager();

    await (manager as any).changeProvider('3d-llm');

    const mgr = sessionManager(setSessionManager);
    expect(mgr.name).toBe('3d-llm-proxy');
    expect(mgr.serialize().baseUrl).toBe('http://proxy.local');
  });
});
