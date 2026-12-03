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
  getToolingChannel,
  PROVIDER_PROFILES,
} from '../ProviderProfile';
import { getProviderCapabilities } from '../../types/provider-types';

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
        custom: {
          tools: {
            'Atria-Dawn': { mode: 'allowlist', tools: ['read_file'], ui: { reflected: true } },
          },
        },
      },
    });

    const merged = applyProviderOverlay(base);
    // Base kinds survive the overlay.
    expect(merged.capabilities?.reasoning).toEqual(base.capabilities?.reasoning);
    expect(merged.capabilities?.vision).toEqual(base.capabilities?.vision);
    // The overlaid kind is present.
    expect(merged.capabilities?.custom?.tools?.['Atria-Dawn'].mode).toBe('allowlist');
    // The base object is not mutated.
    expect(base.capabilities?.custom?.tools).toBeUndefined();
  });

  it('getProviderProfile returns the merged view', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        custom: {
          tools: {
            'Atria-Dawn': { mode: 'none' },
          },
        },
      },
    });
    const profile = getProviderProfile('openai');
    expect(getExperimentalSupportedTools(profile, 'Atria-Dawn')?.mode).toBe('none');
  });

  it('getExperimentalSupportedTools matches model ids case-insensitively', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        custom: {
          tools: {
            'Atria-Dawn': { mode: 'all' },
          },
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

  describe('getToolingChannel', () => {
    afterEach(() => {
      providerCapabilityRegistry.clear();
    });

    beforeEach(() => {
      // Atria-Dawn's prompt-channel override lives in the YAML overlay for openai.
      // Register it the same way ProviderCapabilitiesConfigLoader does at activation.
      providerCapabilityRegistry.set('openai', {
        toolingOverrides: {
          'Atria-Dawn': { functionChannel: 'prompt', wireToolShape: 'none' },
        },
      });
    });

    it('returns prompt channel for Atria-Dawn via toolingOverrides', () => {
      const profile = getProviderProfile('openai');
      expect(getToolingChannel(profile, 'atria-dawn')).toBe('prompt');
      expect(getToolingChannel(profile, 'Atria-Dawn')).toBe('prompt');
    });

    it('returns native channel for gpt-4o-mini on openai', () => {
      const profile = getProviderProfile('openai');
      expect(getToolingChannel(profile, 'gpt-4o-mini')).toBe('native');
    });

    it('returns prompt channel when toolingOverrides declares prompt for a model', () => {
      providerCapabilityRegistry.set('openai', {
        toolingOverrides: {
          'TestModel': { functionChannel: 'prompt', wireToolShape: 'none' },
        },
      });
      const profile = getProviderProfile('openai');
      expect(getToolingChannel(profile, 'TestModel')).toBe('prompt');
    });

    it('returns prompt channel when toolingOverrides declares none', () => {
      providerCapabilityRegistry.set('openai', {
        toolingOverrides: {
          'TestModel': { functionChannel: 'none', wireToolShape: 'none' },
        },
      });
      const profile = getProviderProfile('openai');
      expect(getToolingChannel(profile, 'TestModel')).toBe('none');
    });
  });

  describe('getProviderCapabilities model-aware nativeToolCalls', () => {
    afterEach(() => {
      providerCapabilityRegistry.clear();
    });

    beforeEach(() => {
      providerCapabilityRegistry.set('openai', {
        toolingOverrides: {
          'Atria-Dawn': { functionChannel: 'prompt', wireToolShape: 'none' },
        },
      });
    });

    it('returns false for Atria-Dawn (prompt channel)', () => {
      expect(getProviderCapabilities('openai', 'Atria-Dawn').nativeToolCalls).toBe(false);
      expect(getProviderCapabilities('openai', 'atria-dawn').nativeToolCalls).toBe(false);
    });

    it('returns true for gpt-4o-mini (native channel)', () => {
      expect(getProviderCapabilities('openai', 'gpt-4o-mini').nativeToolCalls).toBe(true);
    });

    it('returns true when no override (profile default native)', () => {
      // Clear overrides to test profile default
      providerCapabilityRegistry.set('openai', {});
      expect(getProviderCapabilities('openai', 'gpt-4o-mini').nativeToolCalls).toBe(true);
    });
  });
});