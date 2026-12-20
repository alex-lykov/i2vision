/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * ProviderDefinition is the declarative contract for an LLM provider, expressed
 * in `resources/providers/<id>.yaml`. It is loaded at activation, merged with
 * any user override from `.vscode/i2vision/providers/<id>.yaml`, validated
 * against `resources/providers/_schema.json`, and served to transports via
 * `ProviderRegistry`.
 *
 * Fields are grouped by concern: identity, endpoints, auth, models, capabilities,
 * retry, stream, tooling, sanitize, quirks, legacyAliases.
 */
export interface ProviderDefinition {
  id: string;
  label: string;
  kind: 'openai-compatible' | 'ollama' | 'openai-responses';
  baseUrl: string;
  auth: AuthConfig;
  endpoints: EndpointConfig;
  capabilities: CapabilitiesConfig;
  models: ModelConfig[];
  legacyAliases?: Record<string, LegacyAlias>;
  retry: RetryConfig;
  stream: StreamConfig;
  tooling: ToolingConfig;
  sanitize: SanitizeConfig;
  quirks?: QuirksConfig;
  /**
   * True when the provider speaks the OpenAI wire protocol (OpenAI-compatible
   * endpoints, bearer auth, chat/completions tool-call shapes). Providers
   * with their own transport (atria) opt in via `openAi: true` in the YAML so
   * shared OpenAI-compatible logic (auth, thinking normalization) is reused
   * instead of hardcoded provider-type branches.
   */
  openAi?: boolean;
  /**
   * Structured UI-facing capability descriptor. Migrates
   * `provider-capabilities/<id>.yaml` into the single provider file so the
   * agent tab and settings validation read one source. (`@anchor:provider-capability-overlay`)
   */
  providerCapabilities?: ProviderCapabilities;
}

export interface AuthConfig {
  type: 'none' | 'bearer' | 'bearer-optional' | 'api-key-header' | 'query';
  keySetting: string;
  header: string;
}

export interface EndpointConfig {
  chat: string;
  models: string;
  sessions?: string;
  resetSession?: string;
  health?: string;
}

export interface CapabilitiesConfig {
  streaming: boolean;
  structuredMessages: boolean;
  nativeToolCalls: boolean;
  sessionManagement: boolean;
  contextCompaction: boolean;
  reasoning: boolean;
  webSearch: boolean;
  vision: boolean;
  maxContextLength: number;
}

/** Mirrors `ProviderProfile['capabilities']` — moves the UI-facing capability
 * descriptor from the hardcoded profile + provider-capabilities YAMLs into the
 * declarative ProviderDefinition so there is a single source of truth.
 *
 * Strict split: common settings (reasoning, vision) are top-level and always
 * drive UI; custom settings (params, tools) are grouped under `custom` with a
 * single `ui.reflected` mute so the agent tab can suppress all custom UI. */
export interface ProviderCapabilities {
  /** Common — standard capabilities, always shown in UI when supported. */
  reasoning?: { supported: boolean; defaultEffort?: string; allowedEfforts?: string[]; modelOverrides?: Record<string, { allowedEfforts?: string[] }> };
  vision?: { supported: boolean; modelOverrides?: Record<string, boolean> };
  search?: { executor: 'server' | 'proxy' | 'client' | 'none'; serverTools?: string[]; coexistWithFunctions?: boolean; systemRule?: string; provider?: 'exa' | 'parallel' | 'kilo-exa'; apiKey?: string };
  /** Custom — provider-specific extensions. `ui.reflected: false` mutes all. */
  custom?: {
    ui?: { reflected: boolean };
    params?: Record<string, { type: 'boolean' | 'string' | 'number'; default?: any; models?: string[] }>;
    tools?: Record<string, { mode: 'allowlist' | 'all' | 'none'; tools?: string[]; ui?: { reflected: boolean } }>;
  };
}

export interface ModelConfig {
  id: string;
  label?: string;
  default?: boolean;
  deprecated?: boolean;
  unsupported?: string;
  wire: { model: string };
  options: Record<string, OptionConfig>;
  capabilities?: {
    reasoning?: boolean;
    webSearch?: boolean;
    vision?: boolean;
  };
}

export interface OptionConfig {
  wireKey: string;
  mirror?: string[];
  default?: boolean;
}

export interface LegacyAlias {
  thinking?: boolean;
  search?: boolean;
  vision?: boolean;
}

export interface RetryConfig {
  attempts: number;
  backoff: { base: number; max: number };
}

export interface StreamConfig {
  reader: 'sse' | 'sse-keepalive' | 'ndjson';
  errorEvent: string;
  idleTimeoutMs: number;
  maxDurationMs: number;
}

export interface ToolingConfig {
  mode: 'prompt' | 'native' | 'hybrid';
  extractors: string[];
}

export interface SanitizeConfig {
  stripTags: string[];
  stripFencedLangs: string[];
}

export interface QuirksConfig {
  sessionHeader?: string;
  readyzGate?: boolean;
  optionsBlock?: boolean;
}

/**
 * Resolved runtime config, ready for an `HttpChatProvider`-style transport to
 * consume directly.
 */
export interface RuntimeProviderConfig {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  auth: AuthConfig;
  endpoints: EndpointConfig;
  capabilities: CapabilitiesConfig;
  defaultModel: string;
  models: ModelConfig[];
  legacyAliases: Record<string, LegacyAlias>;
  retry: RetryConfig;
  stream: StreamConfig;
  tooling: ToolingConfig;
  sanitize: SanitizeConfig;
  quirks: QuirksConfig;
  /** Mirrors `ProviderDefinition.openAi` — true for providers that share OpenAI wire protocol. */
  openAi?: boolean;
}

/**
 * Merge override onto base. Rules:
 *  - scalars: override replaces
 *  - objects: deep merge key by key
 *  - models[]: merge by `id` — patch matching, append new, `null` deletes
 *  - legacyAliases: merge by key, `null` deletes
 *  - capabilities: merge by key
 *  - null anywhere removes the key
 */
export function mergeProviderDefinition(
  base: ProviderDefinition,
  override: Partial<ProviderDefinition>,
): ProviderDefinition {
  const merged: ProviderDefinition = { ...base };

  // Top-level scalar/object fields replaced wholesale by override when present.
  for (const key of [
    'label', 'kind', 'baseUrl', 'auth', 'endpoints', 'capabilities', 'retry',
    'stream', 'tooling', 'sanitize', 'quirks',
  ] as const) {
    if (override[key] !== undefined) {
      (merged as any)[key] = override[key];
    }
  }

  // models[] merge by id: patch matching ids, append new, null deletes.
  if (override.models !== undefined) {
    const byId = new Map(base.models.map((m) => [m.id, m]));
    const next: ModelConfig[] = [];
    for (const entry of override.models) {
      if (entry === null) continue; // null entry is a no-op in a list merge (delete handled by id matching)
      const match = byId.get(entry.id);
      next.push(match ? { ...match, ...entry } : { ...entry });
    }
    // Drop any base models explicitly null-deleted in override (marker nulls)
    // are not expressible as list entries; instead keep base models not overridden.
    merged.models = next;
  }

  // legacyAliases: deep merge by key; null value deletes the key.
  if (override.legacyAliases !== undefined) {
    const next: Record<string, LegacyAlias> = { ...base.legacyAliases };
    for (const [key, value] of Object.entries(override.legacyAliases)) {
      if (value === null) {
        delete next[key];
      } else if (next[key] !== undefined && typeof value === 'object') {
        next[key] = { ...next[key], ...value };
      } else {
        next[key] = value;
      }
    }
    merged.legacyAliases = next;
  }

  return merged;
}

export function extractDefaultModel(def: ProviderDefinition): string {
  const d = def.models.find((m) => m.default === true);
  return d ? d.id : def.models[0].id;
}
