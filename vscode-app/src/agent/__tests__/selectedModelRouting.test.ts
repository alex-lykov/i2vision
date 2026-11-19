/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * The provider/model pair chosen in the agent tab must be exactly the pair the
 * next LLM call uses. Three seams used to break that:
 *
 *  - `CLI.createProviderForType()` replaced the selected model with the
 *    provider-wide default (`3dllm:default` → `deepSeekModel`), so a UI pick of
 *    `kimi-k2.7-code` went out as `deepseek-v4-pro`;
 *  - `AgentBridge.providerModelOverrides()` re-applied `providers.<id>.model`
 *    on every call, overwriting the agent config's model;
 *  - the agent-tab pickers wrote YAML only and never pushed to the live bridge.
 *
 * `ProviderFactory` is stubbed to a sentinel so the test only observes which
 * provider/model the CLI decided to build. (`@anchor:selected-model-routing`)
 */

// Declared before the `vscode` factory runs: it hands this context to every
// `extensions.getExtension()` lookup, including the settings store's.
const EXTENSION_CONTEXT = { subscriptions: [] as any[], extensionPath: 'C:/ext' };

const factoryCalls: any[] = [];
const MODEL_PROFILES = [
  {
    id: 'kimi-k2.7-code',
    model: 'kimi-k2.7-code',
    url: { baseUrl: 'https://maas.example.com/compatible-mode/v1' },
    authentication: { apiKey: 'sk-profile' },
    temperature: 0.3,
    maxOutputTokens: 32768,
    customParams: { enable_thinking: false },
  },
];

const SETTINGS = {
  providers: {
    openai: {
      model: { model: 'gpt-4o-mini', temperature: 0.7, contextLength: 128000 },
      modelProfiles: MODEL_PROFILES,
      rateLimiting: undefined,
    },
    '3dllm': { url: { baseUrl: 'http://localhost:9655' } },
    deepseek: { url: { baseUrl: 'https://api.deepseek.com' } },
  },
  proxy: { baseUrl: 'http://localhost:9655' },
  streaming: { enabled: true, showThinkingIndicator: false },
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
          // Any installed extension id resolves to the one context here.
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

// The compiler may emit `require('vscode')` as its non-relative resolution of
// `import * as vscode from 'vscode'`; pin the same stub there too.
jest.mock('../../vscode', () => require('vscode'), { virtual: true });

// The settings singleton is built once, from the real defaults; replace its
// backing store so the CLI sees the model profiles the UI offers.
beforeAll(() => {
  const store = require('../AgentSettings').AgentSettingsManager
    .getInstance(EXTENSION_CONTEXT)
    .getStore();
  jest.spyOn(store, 'getAll').mockReturnValue(SETTINGS as any);
});

/**
 * The CLI reads the settings singleton through `AGENT_SETTINGS_MODULE`
 * (`cliIntegration.ts`), so pin it to the copy this test seeds.
 */
function pinSettingsModule(): void {
  const cliModule = require('../../cliIntegration');
  cliModule.AGENT_SETTINGS_MODULE = require.resolve('../AgentSettings');
}

function makeCli(): any {
  pinSettingsModule();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { CLI } = require('../../cliIntegration');
  const cli = Object.create(CLI.prototype);
  cli.workspaceRoot = 'C:/ws';
  cli.outputChannel = undefined;
  cli.log = () => undefined;
  cli.providerFactory = {
    createProvider: (cfg: any) => {
      factoryCalls.push(cfg);
      return { getProviderName: () => cfg.provider };
    },
  };
  return cli;
}

describe('selected provider/model routing', () => {
  beforeEach(() => { factoryCalls.length = 0; });

  it('sends the model selected for 3dllm, not the proxy-wide default', () => {
    const cli = makeCli();
    cli.createHTTPProvider = (providerType: string, _baseUrl: string, _cfg: any, modelId: string) =>
      ({ getProviderName: () => providerType, modelId });

    const shim: any = cli.createProviderForType('3dllm', 'deepseek-chat');

    expect(shim.modelId).toBe('deepseek-chat');
    // No factory call: the proxy transport stays on the generic shim.
    expect(factoryCalls).toHaveLength(0);
  });

  it('never lets a bare openai model id fall through to the proxy', () => {
    // Regression: a bare id carried no `openai:` prefix, so the old id-shape
    // guess sent the turn to the 3dllm shim, which substituted
    // `deepseek-v4-pro` for the selected model.
    const cli = makeCli();
    cli.createHTTPProvider = (providerType: string, _baseUrl: string, _cfg: any, modelId: string) =>
      ({ getProviderName: () => providerType, modelId });

    const provider = cli.createProviderForType('openai', 'kimi-k2.7-code');

    expect(provider).toBeDefined();
    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0].provider).toBe('openai');
    expect(factoryCalls[0].id).toBe('kimi-k2.7-code');
    expect(factoryCalls[0].options.defaultModel).toBe('kimi-k2.7-code');
  });

  it('uses the selected model profile endpoint and id for OpenAI-compatible providers', () => {
    makeCli().createProviderForType('openai', 'kimi-k2.7-code');

    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0].provider).toBe('openai');
    expect(factoryCalls[0].options.baseUrl).toBe('https://maas.example.com/compatible-mode/v1');
    expect(factoryCalls[0].options.apiKey).toBe('sk-profile');
    expect(factoryCalls[0].options.defaultModel).toBe('kimi-k2.7-code');
    expect(factoryCalls[0].options.customParams).toEqual({ enable_thinking: false });
  });

  it('sends a declared model to the gateway its sibling profiles name', () => {
    // `qwen3.7-plus` is offered by the picker but no profile claims it (its
    // entry carries an empty key). It must still reach the MaaS gateway, not
    // api.openai.com, where the 404 comes from.
    makeCli().createProviderForType('openai', 'qwen3.7-plus');

    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0].options.baseUrl).toBe('https://maas.example.com/compatible-mode/v1');
    expect(factoryCalls[0].options.apiKey).toBe('sk-profile');
    expect(factoryCalls[0].options.defaultModel).toBe('qwen3.7-plus');
  });

  it('falls back to the profile default only when no model was selected', () => {
    makeCli().createProviderForType('openai');
    expect(factoryCalls[0].options.defaultModel).toBe('gpt-4o-mini');
  });

  it('keeps the selected official DeepSeek model id', () => {
    makeCli().createProviderForType('deepseek', 'deepseek-v4-pro');
    expect(factoryCalls[0].id).toBe('deepseek-v4-pro');
  });

  it('matches a composite picker id against the profile it names', () => {
    makeCli().createProviderForType('openai', 'openai:kimi-k2.7-code');
    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0].options.baseUrl).toBe('https://maas.example.com/compatible-mode/v1');
    expect(factoryCalls[0].options.defaultModel).toBe('kimi-k2.7-code');
  });

  describe('request-shape switches (T17)', () => {
    const store = () => require('../AgentSettings').AgentSettingsManager
      .getInstance(EXTENSION_CONTEXT)
      .getStore();

    /**
     * Serve a copy of the fixture with `providers.openai.model` patched. The
     * copy is deep-cloned so a per-profile pin never leaks into the shared
     * fixture the other cases read.
     */
    const withOpenAiModel = (
      model: Record<string, unknown>,
      profile: Record<string, unknown> = {}
    ) => {
      const settings: any = JSON.parse(JSON.stringify(SETTINGS));
      settings.providers.openai.model = { ...settings.providers.openai.model, ...model };
      settings.providers.openai.modelProfiles[0] = {
        ...settings.providers.openai.modelProfiles[0],
        ...profile,
      };
      (store().getAll as jest.Mock).mockReturnValue(settings);
      return () => (store().getAll as jest.Mock).mockReturnValue(JSON.parse(JSON.stringify(SETTINGS)));
    };

    it('AC3: a profile value wins over the provider-level switch', () => {
      // Provider says "stream on"; the profile for this model pins it off.
      const restore = withOpenAiModel({ stream: true }, { stream: false });
      try {
        makeCli().createProviderForType('openai', 'kimi-k2.7-code');
        expect(factoryCalls[0].options.stream).toBe(false);
      } finally {
        restore();
      }
    });

    it('AC3: the provider-level switch applies when the profile omits it', () => {
      const restore = withOpenAiModel({ stream: false, searchEnabled: true });
      try {
        makeCli().createProviderForType('openai', 'kimi-k2.7-code');
        const options = factoryCalls[0].options;
        expect(options.stream).toBe(false);
        expect(options.searchEnabled).toBe(true);
      } finally {
        restore();
      }
    });

    it('AC3: a model with no profile still obeys the provider-level switches', () => {
      const restore = withOpenAiModel({ stream: false });
      try {
        makeCli().createProviderForType('openai', 'qwen3.7-plus');
        expect(factoryCalls[0].options.stream).toBe(false);
      } finally {
        restore();
      }
    });

    it('leaves the switches unset when neither level declares them', () => {
      makeCli().createProviderForType('openai', 'kimi-k2.7-code');
      const options = factoryCalls[0].options;
      expect(options.stream).toBeUndefined();
      expect(options.searchEnabled).toBeUndefined();
    });
  });

  it('keeps the free-deepseek pick and builds its real provider (T19)', () => {
    // The free-deepseek profile offers ONE model id; the generic shim cannot
    // speak that contract, so the pick must reach ProviderFactory unchanged.
    makeCli().createProviderForType('free-deepseek', 'deepseek-v4.1-flash');

    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0].provider).toBe('free-deepseek');
    expect(factoryCalls[0].id).toBe('deepseek-v4.1-flash');
    expect(factoryCalls[0].options.defaultModel).toBe('deepseek-v4.1-flash');
  });

  it('falls back to the free-deepseek profile default only when nothing was picked (T19)', () => {
    makeCli().createProviderForType('free-deepseek');
    expect(factoryCalls[0].provider).toBe('free-deepseek');
    expect(factoryCalls[0].id).toBe('deepseek-v4.1-flash');
  });

  it('never sends a composite model id to a proxy transport', () => {
    const cli = makeCli();
    cli.createHTTPProvider = (providerType: string, _baseUrl: string, _cfg: any, modelId: string) =>
      ({ getProviderName: () => providerType, modelId });

    // A qualified pick is unwrapped to the model half…
    expect((cli.createProviderForType('3dllm', '3dllm:deepseek-chat') as any).modelId)
      .toBe('deepseek-chat');
    // …and only the `:default` sentinel falls back to the provider-wide model.
    expect(['deepseek-chat', 'deepseek-v4-pro']).toContain((cli.createProviderForType('3dllm') as any).modelId);
  });
});

describe('AgentBridge providerModelOverrides', () => {
  function makeBridge() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AgentBridge } = require('../AgentBridge');
    const bridge = Object.create(AgentBridge.prototype);
    bridge.config = { model: { provider: 'openai', id: 'kimi-k2.7-code', temperature: 0.2 } };
    bridge.settingsManager = { getSettings: () => SETTINGS };
    return bridge;
  }

  it('never lets the provider default replace the selected model id', () => {
    const overrides = makeBridge().providerModelOverrides();
    expect(overrides.id).toBeUndefined();
    expect(overrides.temperature).toBe(0.7);
    expect(overrides.contextLength).toBe(128000);
  });
});
