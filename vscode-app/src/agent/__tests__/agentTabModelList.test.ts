/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * The agent-tab model picker must offer one entry per `modelProfiles` element
 * of the settings JSON, identified by the profile's own `id` — several profiles
 * may send the same wire `model` to different endpoints, so the wire id alone
 * cannot say which one the user picked. Only a provider with no `modelProfiles`
 * falls back to its hardcoded profile list. `modelProfiles` is an array in the
 * file and a JSON string in the Settings panel (T20), so both forms feed the
 * picker. (`@anchor:provider-list`) (`@anchor:selected-model-routing`)
 *
 * `vscode` is stubbed with a recursive no-op proxy because `AgentTabManager`
 * touches the API from its import graph.
 */

jest.mock(
  'vscode',
  () => {
    const noop = () => undefined;
    const recursive: any = new Proxy(function () {}, {
      get: (_target, prop) => {
        if (prop === 'then') return undefined;
        if (prop === 'fsPath') return '';
        return recursive;
      },
      apply: () => recursive,
      construct: () => recursive,
    });
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'EventEmitter') {
            return class {
              event = () => ({ dispose: noop });
              fire = noop;
              dispose = noop;
            };
          }
          if (prop === 'Uri') return { file: (value: unknown) => value };
          return recursive;
        },
      },
    );
  },
  { virtual: true },
);

const OPENAI_PROFILE_MODELS = ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-3.5-turbo', 'o1', 'o1-mini'];

const OPENAI_PROFILES = [
  { id: 'gpt-4o-default', name: 'GPT-4o Default', model: 'gpt-4o' },
  { id: 'atria', name: 'Atria-Dawn', model: 'gpt-4o-mini' },
  { id: 'kimi-k2.7-code', name: 'kimi-k2.7-code', model: 'gpt-4o-mini' },
];

function makeManager(providers: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AgentTabManager } = require('../AgentTabManager');
  const manager: any = Object.create(AgentTabManager.prototype);
  manager.log = jest.fn();
  manager.settingsManager = { getSettings: () => ({ providers }) };
  return manager;
}

describe('AgentTabManager.fetchProviderModels — one entry per model profile', () => {
  it('lists every profile id, including profiles that share a wire model', async () => {
    const manager = makeManager({ openai: { modelProfiles: OPENAI_PROFILES } });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual([
      'gpt-4o-default',
      'atria',
      'kimi-k2.7-code',
    ]);
  });

  it('uses a `modelProfiles` value stored as a JSON string (T20 form)', async () => {
    const manager = makeManager({
      openai: { modelProfiles: JSON.stringify(OPENAI_PROFILES) },
    });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual([
      'gpt-4o-default',
      'atria',
      'kimi-k2.7-code',
    ]);
  });

  it('falls back to the wire model when a profile declares no id', async () => {
    const manager = makeManager({
      openai: { modelProfiles: [{ model: 'gpt-4o' }, { id: 'atria', model: 'gpt-4o-mini' }] },
    });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual(['gpt-4o', 'atria']);
  });

  it('de-duplicates entries naming the same id', async () => {
    const manager = makeManager({
      openai: {
        modelProfiles: [
          { id: 'atria', model: 'gpt-4o-mini' },
          { id: 'atria', model: 'gpt-4o' },
          { id: 'kimi-k2.7-code', model: 'gpt-4o-mini' },
        ],
      },
    });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual(['atria', 'kimi-k2.7-code']);
  });

  it('falls back to the profile list when the provider declares none', async () => {
    const manager = makeManager({ openai: { model: { model: 'gpt-4o-mini' } } });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual(OPENAI_PROFILE_MODELS);
  });

  it('falls back to the profile list for a malformed `modelProfiles` and says so', async () => {
    const manager = makeManager({ openai: { modelProfiles: '{not json' } });

    await expect(manager.fetchProviderModels('openai')).resolves.toEqual(OPENAI_PROFILE_MODELS);
    expect(manager.log).toHaveBeenCalledWith(expect.stringContaining('declared no model ids'));
  });
});
