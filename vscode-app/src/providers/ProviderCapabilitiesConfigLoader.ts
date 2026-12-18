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
 * definitions in `resources/providers/<id>.yaml` and `.vscode/i2vision/providers/<id>.yaml`
 * (user override), merges them, and registers on the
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
  private builtinsDir: string;
  private overridesDir: string;

  constructor(extensionPath: string, projectRoot: string) {
    this.builtinsDir = path.join(extensionPath, 'resources', 'providers');
    this.overridesDir = path.join(projectRoot, '.vscode', 'i2vision', 'providers');
  }

  /**
   * Load every provider definition that declares `providerCapabilities` and
   * register it as a capability overlay. Returns the ids that were registered.
   * Never throws on a single bad file — logged and skipped.
   */
  async initialize(): Promise<string[]> {
    const loaded: string[] = [];
    await this.loadDir(this.builtinsDir, loaded);
    await this.loadDir(this.overridesDir, loaded);
    return loaded;
  }

  private async loadDir(dir: string, loaded: string[]): Promise<void> {
    if (!fs.existsSync(dir)) return;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
      if (file.startsWith('_')) continue;

      const providerId = path.basename(file, path.extname(file));
      try {
        const registered = await this.load(providerId, dir);
        if (registered && !loaded.includes(providerId)) loaded.push(providerId);
      } catch (error: any) {
        console.error(`[ProviderCapabilities] failed to load ${file}: ${error?.message || error}`);
      }
    }
  }

  /**
   * Load a single provider's structured capabilities from its definition file.
   * Returns `true` when an overlay was registered, `false` otherwise.
   */
  async load(providerId: string, dir?: string): Promise<boolean> {
    const configPath = dir
      ? path.join(dir, `${providerId}.yaml`)
      : this.getConfigFilePath(providerId);
    if (!fs.existsSync(configPath)) return false;

    const content = await fs.promises.readFile(configPath, 'utf-8');
    const parsed = (yaml.load(content) || {}) as Record<string, unknown>;

    // secrets.yaml special case: a map of providerId -> { providerCapabilities: {...} }
    // keeps every provider's API keys (and other secrets) in one gitignored file
    // instead of one file per provider.
    if (providerId === 'secrets' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      let anyLoaded = false;
      for (const [key, value] of Object.entries(parsed)) {
        const block = value as { providerCapabilities?: Record<string, unknown> } | undefined;
        if (!block || !block.providerCapabilities || typeof block.providerCapabilities !== 'object') continue;
        const existing = (providerCapabilityRegistry.get(key)?.capabilities || {}) as Record<string, unknown>;
        const merged = this.deepMerge(existing, block.providerCapabilities);
        providerCapabilityRegistry.set(key, { capabilities: merged as any });
        anyLoaded = true;
      }
      return anyLoaded;
    }

    const caps = parsed.providerCapabilities;
    if (!caps || typeof caps !== 'object') return false;

    // Merge with existing overlay (base + override)
    const existing = (providerCapabilityRegistry.get(providerId)?.capabilities || {}) as Record<string, unknown>;
    const source = caps as Record<string, unknown>;
    const merged = this.deepMerge(existing, source);
    providerCapabilityRegistry.set(providerId, { capabilities: merged as any });
    return true;
  }

  private deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = { ...target };
    for (const key of Object.keys(source)) {
      const sourceVal = source[key];
      const targetVal = target[key];
      if (sourceVal && typeof sourceVal === 'object' && !Array.isArray(sourceVal) &&
          targetVal && typeof targetVal === 'object' && !Array.isArray(targetVal)) {
        result[key] = this.deepMerge(targetVal as Record<string, unknown>, sourceVal as Record<string, unknown>);
      } else {
        result[key] = sourceVal;
      }
    }
    return result;
  }

  /** Path to a provider's base definition file. */
  getConfigFilePath(providerId: string): string {
    return path.join(this.builtinsDir, `${providerId}.yaml`);
  }

  /** Clear all registered overlays (tests / reload). */
  clear(): void {
    providerCapabilityRegistry.clear();
  }
}