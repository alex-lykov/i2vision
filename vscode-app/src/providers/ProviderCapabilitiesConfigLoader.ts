/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider Capability Config Loader
 *
 * Loads YAML-managed provider overlays from
 * `resources/provider-capabilities/{providerId}.yaml` and registers them on the
 * `providerCapabilityRegistry`. The hardcoded `PROVIDER_PROFILES` stays the base
 * schema; a file overrides only the fields it declares, so elements migrate one
 * at a time. A missing file is not an error — the base profile is used. This is
 * the parallel-managed-config seam. (`@anchor:provider-capability-overlay`)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {
  providerCapabilityRegistry,
  type ProviderProfileOverlay,
} from './ProviderCapabilityRegistry';

/** On-disk shape: a `providerId` tag plus the overlay fields. */
interface ProviderCapabilityFile extends ProviderProfileOverlay {
  providerId?: string;
}

export class ProviderCapabilitiesConfigLoader {
  private configDir: string;

  constructor(extensionPath: string) {
    this.configDir = path.join(extensionPath, 'resources', 'provider-capabilities');
  }

  /**
   * Load every `*.yaml` overlay in the config directory and register it.
   * Returns the ids that were loaded. Never throws on a single bad file — the
   * offending file is logged and skipped so one typo cannot break activation.
   */
  async initialize(): Promise<string[]> {
    if (!fs.existsSync(this.configDir)) {
      return [];
    }
    const loaded: string[] = [];
    for (const file of fs.readdirSync(this.configDir)) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
      const providerId = path.basename(file, path.extname(file));
      try {
        const overlay = await this.load(providerId);
        if (overlay) loaded.push(providerId);
      } catch (error: any) {
        // eslint-disable-next-line no-console
        console.error(`[ProviderCapabilities] failed to load ${file}: ${error?.message || error}`);
      }
    }
    return loaded;
  }

  /**
   * Load a single provider's overlay and register it. Returns the overlay, or
   * `undefined` when the file is absent. Throws on malformed YAML so callers
   * (and tests) can assert.
   */
  async load(providerId: string): Promise<ProviderProfileOverlay | undefined> {
    const configPath = this.getConfigFilePath(providerId);
    if (!fs.existsSync(configPath)) return undefined;

    const content = await fs.promises.readFile(configPath, 'utf-8');
    const parsed = (yaml.load(content) || {}) as ProviderCapabilityFile;

    // Everything except the `providerId` tag is the overlay payload.
    const { providerId: _tag, ...overlay } = parsed;
    providerCapabilityRegistry.set(providerId, overlay);
    return overlay;
  }

  /** Path to a provider's capability file. */
  getConfigFilePath(providerId: string): string {
    return path.join(this.configDir, `${providerId}.yaml`);
  }

  /** Clear all registered overlays (tests / reload). */
  clear(): void {
    providerCapabilityRegistry.clear();
  }
}