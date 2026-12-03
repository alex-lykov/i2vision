/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider Capability Config Loader
 *
 * Reads structured capability descriptors from the unified provider
 * definitions in `resources/providers/<id>.yaml` and registers them on the
 * `providerCapabilityRegistry`. The hardcoded `PROVIDER_PROFILES` stays the
 * base schema; a definition's `providerCapabilities` field overrides only what
 * it declares, so elements migrate one at a time.
 *
* Replaces the legacy `resources/provider-capabilities/` directory —
* capability data now lives in the same file as the provider definition
* under `resources/providers/<id>.yaml` `providerCapabilities`.
 * (`@anchor:provider-capability-overlay`)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { providerCapabilityRegistry } from './ProviderCapabilityRegistry';

export class ProviderCapabilitiesConfigLoader {
  private providersDir: string;

  constructor(extensionPath: string) {
    this.providersDir = path.join(extensionPath, 'resources', 'providers');
  }

  /**
   * Load every provider definition that declares `providerCapabilities` and
   * register it as a capability overlay. Returns the ids that were registered.
   * Never throws on a single bad file — logged and skipped.
   */
  async initialize(): Promise<string[]> {
    if (!fs.existsSync(this.providersDir)) return [];

    const loaded: string[] = [];
    for (const file of fs.readdirSync(this.providersDir)) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
      if (file.startsWith('_')) continue; // skip _schema.json

      const providerId = path.basename(file, path.extname(file));
      try {
        const registered = await this.load(providerId);
        if (registered) loaded.push(providerId);
      } catch (error: any) {
        // eslint-disable-next-line no-console
        console.error(`[ProviderCapabilities] failed to load ${file}: ${error?.message || error}`);
      }
    }
    return loaded;
  }

  /**
   * Load a single provider's structured capabilities from its definition file.
   * Returns `true` when an overlay was registered, `false` otherwise.
   */
  async load(providerId: string): Promise<boolean> {
    const configPath = this.getConfigFilePath(providerId);
    if (!fs.existsSync(configPath)) return false;

    const content = await fs.promises.readFile(configPath, 'utf-8');
    const parsed = (yaml.load(content) || {}) as { providerCapabilities?: Record<string, unknown> };

    const caps = parsed.providerCapabilities;
    if (!caps || typeof caps !== 'object') return false;

    providerCapabilityRegistry.set(providerId, { capabilities: caps } as any);
    return true;
  }

  /** Path to a provider's definition file. */
  getConfigFilePath(providerId: string): string {
    return path.join(this.providersDir, `${providerId}.yaml`);
  }

  /** Clear all registered overlays (tests / reload). */
  clear(): void {
    providerCapabilityRegistry.clear();
  }
}