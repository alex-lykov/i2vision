/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// T20 — the settings JSON must name the same model the provider profile serves.
// (`@anchor:provider-settings-reconcile`)

import {
  PROVIDER_PROFILES,
  parseModelProfiles,
  reconcileModelId,
  reconcileProviderSettings,
} from '../ProviderProfile';

describe('reconcileModelId', () => {
  const profile = PROVIDER_PROFILES['free-deepseek'];

  it('follows a deprecated alias to the model the profile serves', () => {
    expect(reconcileModelId(profile, 'deepseek-chat')).toBe('deepseek-v4.1-flash');
    expect(reconcileModelId(profile, 'deepseek-v4-pro')).toBe('deepseek-v4.1-flash');
  });

  it('keeps a live model id', () => {
    expect(reconcileModelId(profile, 'deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash');
  });

  it('falls back to the profile default for an id it does not serve', () => {
    expect(reconcileModelId(profile, 'gpt-4o')).toBe(profile.defaultModel);
  });

  it('takes the profile default for a missing or non-string id', () => {
    expect(reconcileModelId(profile, undefined)).toBe(profile.defaultModel);
    expect(reconcileModelId(profile, '  ')).toBe(profile.defaultModel);
    expect(reconcileModelId(profile, 42)).toBe(profile.defaultModel);
  });
});

describe('reconcileProviderSettings', () => {
  it('AC1: rewrites a stale alias and reports the provider', () => {
    const settings = {
      providers: {
        'free-deepseek': { model: { model: 'deepseek-chat' } },
      },
    };

    const result = reconcileProviderSettings(settings);

    expect(result.changedProviders).toEqual(['free-deepseek']);
    const free = (result.settings as any).providers['free-deepseek'];
    expect(free.model.model).toBe('deepseek-v4.1-flash');
  });

  it('AC2: falls back to the profile default for an id outside its list', () => {
    const profile = PROVIDER_PROFILES['free-deepseek'];
    const result = reconcileProviderSettings({
      providers: { 'free-deepseek': { model: { model: 'not-a-model' } } },
    });

    expect((result.settings as any).providers['free-deepseek'].model.model).toBe(profile.defaultModel);
  });

  it('fills the model block from the profile defaults', () => {
    const profile = PROVIDER_PROFILES['free-deepseek'];
    const result = reconcileProviderSettings({
      providers: { 'free-deepseek': {} },
    });

    const model = (result.settings as any).providers['free-deepseek'].model;
    expect(model.model).toBe(profile.defaultModel);
    expect(model.temperature).toBe(profile.modelDefaults.temperature);
    expect(model.contextLength).toBe(profile.maxContextLength);
    expect(model.stream).toBe(profile.transport.streaming);
  });

  it('keeps user values it does not own', () => {
    const result = reconcileProviderSettings({
      providers: {
        'free-deepseek': {
          model: { model: 'deepseek-chat', modelProfiles: undefined, temperature: 0.9, contextLength: 8192 },
          rateLimiting: { maxRetries: 7 },
        },
      },
    });

    const free = (result.settings as any).providers['free-deepseek'];
    expect(free.model.temperature).toBe(0.9);
    expect(free.model.contextLength).toBe(8192);
    expect(free.rateLimiting.maxRetries).toBe(7);
  });

  it('never fabricates or rewrites the free-deepseek rate-limiting block', () => {
    // free-deepseek is the only provider whose rate limiting has a live effect
    // (ProviderRateLimiter.maybeDelay), so a reconciliation must leave it
    // exactly as the user wrote it — and must not invent one when absent.
    const block = { delayMs: 1500, maxCallsBeforePause: 4, pauseMs: 9000, maxRetries: 5, backoffStep: 0.25, maxBackoff: 6 };
    const kept = reconcileProviderSettings({
      providers: { 'free-deepseek': { model: { model: 'deepseek-chat' }, rateLimiting: { ...block } } },
    });
    expect((kept.settings as any).providers['free-deepseek'].rateLimiting).toEqual(block);

    const absent = reconcileProviderSettings({
      providers: { 'free-deepseek': { model: { model: 'deepseek-chat' } } },
    });
    expect((absent.settings as any).providers['free-deepseek']).not.toHaveProperty('rateLimiting');
  });

  it('AC3: migrates a stale id inside modelProfiles, array and JSON string', () => {
    const arrayResult = reconcileProviderSettings({
      providers: {
        'free-deepseek': {
          model: { model: 'deepseek-v4.1-flash' },
          modelProfiles: [{ id: 'chat', name: 'Chat', model: 'deepseek-chat' }],
        },
      },
    });
    const arrayProfiles = (arrayResult.settings as any).providers['free-deepseek'].modelProfiles;
    expect(Array.isArray(arrayProfiles)).toBe(true);
    expect(arrayProfiles[0]).toMatchObject({ id: 'chat', model: 'deepseek-v4.1-flash' });

    const stringResult = reconcileProviderSettings({
      providers: {
        'free-deepseek': {
          model: { model: 'deepseek-v4.1-flash' },
          modelProfiles: '[{"id":"chat","model":"deepseek-chat"}]',
        },
      },
    });
    const stringProfiles = (stringResult.settings as any).providers['free-deepseek'].modelProfiles;
    expect(typeof stringProfiles).toBe('string');
    expect(parseModelProfiles(stringProfiles)[0]).toMatchObject({ id: 'chat', model: 'deepseek-v4.1-flash' });
  });

  it('AC4: leaves an unknown provider untouched and reports no change', () => {
    const unknown = { model: { model: 'whatever-v1' }, custom: { untouched: true } };
    const settings = { providers: { 'my-gateway': unknown } };

    const result = reconcileProviderSettings(settings);

    expect(result.changedProviders).toEqual([]);
    expect(result.settings).toBe(settings);
    expect((result.settings as any).providers['my-gateway']).toEqual(unknown);
  });

  it('returns the same object when every provider already matches', () => {
    const settings = {
      providers: {
        'free-deepseek': {
          model: {
            model: 'deepseek-v4.1-flash',
            temperature: PROVIDER_PROFILES['free-deepseek'].modelDefaults.temperature,
            contextLength: PROVIDER_PROFILES['free-deepseek'].maxContextLength,
            thinkingEnabled: false,
            searchEnabled: false,
            stream: PROVIDER_PROFILES['free-deepseek'].transport.streaming,
          },
        },
      },
    };

    const result = reconcileProviderSettings(settings);

    expect(result.changedProviders).toEqual([]);
    expect(result.settings).toBe(settings);
  });

  it('tolerates a settings record without providers', () => {
    const settings = { model: { defaultProvider: 'ollama' } };
    const result = reconcileProviderSettings(settings);
    expect(result.changedProviders).toEqual([]);
    expect(result.settings).toBe(settings);
  });
});
