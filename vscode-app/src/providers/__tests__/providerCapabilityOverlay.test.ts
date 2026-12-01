/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import {
  applyProviderOverlay,
  mergeOverlay,
  providerCapabilityRegistry,
} from '../ProviderCapabilityRegistry';
import {
  getExperimentalSupportedTools,
  getProviderProfile,
  PROVIDER_PROFILES,
} from '../ProviderProfile';

describe('provider capability overlay (parallel managed config)', () => {
  afterEach(() => {
    providerCapabilityRegistry.clear();
  });

  it('returns the base profile unchanged when no overlay is registered', () => {
    const base = PROVIDER_PROFILES.openai;
    expect(applyProviderOverlay(base)).toBe(base);
  });

  it('merges an overlay capability kind while keeping the base kinds', () => {
    const base = PROVIDER_PROFILES.openai;
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        experimentalSupportedTools: {
          'Atria-Dawn': { mode: 'allowlist', tools: ['read_file'], ui: { reflected: true } },
        },
      },
    });

    const merged = applyProviderOverlay(base);
    // Base kinds survive the overlay.
    expect(merged.capabilities?.reasoning).toEqual(base.capabilities?.reasoning);
    expect(merged.capabilities?.vision).toEqual(base.capabilities?.vision);
    // The overlaid kind is present.
    expect(merged.capabilities?.experimentalSupportedTools?.['Atria-Dawn'].mode).toBe('allowlist');
    // The base object is not mutated.
    expect(base.capabilities?.experimentalSupportedTools).toBeUndefined();
  });

  it('getProviderProfile returns the merged view', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        experimentalSupportedTools: {
          'Atria-Dawn': { mode: 'none' },
        },
      },
    });
    const profile = getProviderProfile('openai');
    expect(getExperimentalSupportedTools(profile, 'Atria-Dawn')?.mode).toBe('none');
  });

  it('getExperimentalSupportedTools matches model ids case-insensitively', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        experimentalSupportedTools: {
          'Atria-Dawn': { mode: 'all' },
        },
      },
    });
    const profile = getProviderProfile('openai');
    expect(getExperimentalSupportedTools(profile, 'atria-dawn')?.mode).toBe('all');
    expect(getExperimentalSupportedTools(profile, 'ATRIA-DAWN')?.mode).toBe('all');
    expect(getExperimentalSupportedTools(profile, 'gpt-4o')).toBeUndefined();
    expect(getExperimentalSupportedTools(profile, undefined)).toBeUndefined();
  });

  it('mergeOverlay does not mutate the base profile', () => {
    const base = PROVIDER_PROFILES.openai;
    const snapshot = JSON.stringify(base);
    mergeOverlay(base, { supportsThinking: false });
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});