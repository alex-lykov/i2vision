/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider Capability Registry — the runtime store for YAML-managed provider
 * overlays and shared secrets.
 *
 * The hardcoded `PROVIDER_PROFILES` in `ProviderProfile.ts` stays the base
 * schema. A YAML capability file
 * (`resources/providers/<providerId>.yaml` `providerCapabilities` field) may
 * override individual fields; `applyProviderOverlay()` merges an overlay onto
 * its base profile so synchronous consumers (`getProviderProfile`,
 * `buildToggleSupport`, `reconcileProviderSettings`) transparently read the
 * merged view.
 *
 * A separate `secrets.yaml` (keyed by arbitrary dotted paths, e.g.
 * `kili.search.apiKey`) holds shared API keys and other secrets. It is loaded
 * once at activation and readable via `getSecret(path)`. Any provider
 * `providerCapabilities.search.apiKey` subtree inside `secrets.yaml` is also
 * merged into the corresponding provider's capability overlay so
 * `WebSearchTool` reads keys through the existing profile path.
 *
 * This is the seam that lets elements migrate one at a time: a field moves
 * from TypeScript into YAML by adding it to the overlay file; until then the
 * base value is used. (`@anchor:provider-capability-overlay`)
 */

import type { ProviderProfile } from './ProviderProfile';

/**
 * The subset of `ProviderProfile` a capability file may override. Every field
 * is optional: an overlay declares only what it manages, and the base profile
 * supplies the rest. Extend this union as more elements migrate to YAML.
 */
export type ProviderProfileOverlay = Partial<
  Pick<
    ProviderProfile,
    | 'capabilities'
    | 'tooling'
    | 'toolingOverrides'
    | 'prompt'
    | 'supportsThinking'
  >
>;

/**
 * Merge an overlay's `capabilities` onto a base's. Each capability kind
 * (`reasoning`, `vision`, `custom`) is replaced wholesale when the overlay
 * declares it, so a file can move one kind to YAML while the others stay in
 * TypeScript.
 */
function mergeCapabilities(
  base: ProviderProfile['capabilities'],
  overlay: ProviderProfile['capabilities'],
): ProviderProfile['capabilities'] {
  if (!overlay) return base;
  if (!base) return overlay;
  return { ...base, ...overlay };
}

/** Apply a single overlay onto a base profile, returning a new profile. */
export function mergeOverlay(
  base: ProviderProfile,
  overlay: ProviderProfileOverlay,
): ProviderProfile {
  const merged: ProviderProfile = { ...base, ...overlay };
  merged.capabilities = mergeCapabilities(base.capabilities, overlay.capabilities);
  return merged;
}

class ProviderCapabilityRegistry {
  private overlays = new Map<string, ProviderProfileOverlay>();
  /** General secret store keyed by dotted path (e.g. `kili.search.apiKey`). */
  private secrets = new Map<string, unknown>();

  /** Register (or replace) the overlay for a provider id. */
  set(providerId: string, overlay: ProviderProfileOverlay): void {
    this.overlays.set(providerId, overlay);
  }

  /** The overlay for a provider id, or `undefined`. */
  get(providerId: string): ProviderProfileOverlay | undefined {
    return this.overlays.get(providerId);
  }

  /** Ids that currently have an overlay. */
  ids(): string[] {
    return [...this.overlays.keys()];
  }

  /** Store a secret under a dotted path (e.g. `kili.search.apiKey`). */
  setSecret(path: string, value: unknown): void {
    this.secrets.set(path, value);
  }

  /** Read a secret by dotted path, traversing nested objects if the value is
   * itself an object. Returns `undefined` when nothing is stored at `path`. */
  getSecret(path: string): unknown {
    const segments = path.split('.');
    let node: unknown = this.secrets.get(segments[0]);
    if (node === undefined) return undefined;
    for (let i = 1; i < segments.length; i++) {
      if (node === null || typeof node !== 'object' || Array.isArray(node)) return undefined;
      node = (node as Record<string, unknown>)[segments[i]];
      if (node === undefined) return undefined;
    }
    return node;
  }

  /** Drop all overlays and secrets (tests / reload). */
  clear(): void {
    this.overlays.clear();
    this.secrets.clear();
  }
}

/** Process-wide overlay store, populated at activation by the config loader. */
export const providerCapabilityRegistry = new ProviderCapabilityRegistry();

/**
 * Return `base` with its registered overlay applied, or `base` unchanged when
 * no overlay exists. Pure with respect to the base object (never mutates it).
 * (`@anchor:provider-capability-overlay`)
 */
export function applyProviderOverlay(base: ProviderProfile): ProviderProfile {
  const overlay = providerCapabilityRegistry.get(base.id);
  if (!overlay) return base;
  return mergeOverlay(base, overlay);
}

/** Read a shared secret by dotted path (e.g. `kili.search.apiKey`). */
export function getSecret(path: string): unknown {
  return providerCapabilityRegistry.getSecret(path);
}
