/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * ProviderRegistry loads provider definitions from `resources/providers/<id>.yaml`
 * (built-in base) and `.vscode/i2vision/providers/<id>.yaml` (user override),
 * merges them via `mergeProviderDefinition`, validates the result against
 * `resources/providers/_schema.json`, and serves the resolved config as
 * `RuntimeProviderConfig`.
 *
 * The registry is instantiated at activation by `ProviderFactory` and given
 * the extension path and project root so it can locate both directories.
 * (`@anchor:provider-definition-registry`)
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {
  ProviderDefinition,
  RuntimeProviderConfig,
  mergeProviderDefinition,
  extractDefaultModel,
} from './ProviderDefinition';
import { providerCapabilityRegistry } from '../ProviderCapabilityRegistry';

/**
 * The on-disk shape of a provider definition file. Everything required by the
 * schema except the `$schema` directive.
 */
interface ProviderDefinitionFile extends ProviderDefinition {
  $schema?: string;
}

export class ProviderRegistry {
  private readonly builtins: Map<string, ProviderDefinition> = new Map();
  private readonly overrides: Map<string, Partial<ProviderDefinition>> = new Map();
  private readonly schemaPath: string;
  private extensionPath: string;
  private projectRoot: string;
  private ajv: any = null;
  private schemaLoaded = false;

  constructor(extensionPath: string, projectRoot: string) {
    this.extensionPath = extensionPath;
    this.projectRoot = projectRoot;
    this.schemaPath = path.join(extensionPath, 'resources', 'providers', '_schema.json');
  }

  /** Directory holding built-in provider definitions. */
  private get builtinsDir(): string {
    return path.join(this.extensionPath, 'resources', 'providers');
  }

  /** Directory holding user override provider definitions (optional). */
  private get overridesDir(): string {
    return path.join(this.projectRoot, '.vscode', 'i2vision', 'providers');
  }

  /** 
   * Load user override definitions and return ids. Builtins are loaded 
   * lazily on first `get()` call so the registry is always ready.
   */
  async initialize(): Promise<string[]> {
    const loaded: string[] = [];
    this.loadOverrideDir(loaded);
    return loaded;
  }

  private loadBuiltinDir(loaded: string[]): void {
    if (!fs.existsSync(this.builtinsDir)) return;
    for (const file of fs.readdirSync(this.builtinsDir)) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
      if (file.startsWith('_')) continue; // skip _schema.json etc.
      const id = path.basename(file, path.extname(file));
      try {
        const def = this.loadYaml(path.join(this.builtinsDir, file));
        this.builtins.set(id, def);
        loaded.push(id);
      } catch (error: any) {
        // eslint-disable-next-line no-console
        console.error(`[ProviderRegistry] failed to load builtin ${file}: ${error?.message || error}`);
      }
    }
  }

  private loadOverrideDir(loaded: string[]): void {
    if (!fs.existsSync(this.overridesDir)) return;
    for (const file of fs.readdirSync(this.overridesDir)) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;
      if (file.startsWith('_')) continue;
      const id = path.basename(file, path.extname(file));
      try {
        const def = this.loadYaml(path.join(this.overridesDir, file));
        this.overrides.set(id, def);
        loaded.push(id);
      } catch (error: any) {
        // eslint-disable-next-line no-console
        console.error(`[ProviderRegistry] failed to load override ${file}: ${error?.message || error}`);
      }
    }
  }

  /**
   * Parse a YAML file into a ProviderDefinition. If `ajv` is available, validates
   * against `_schema.json`; otherwise skips validation with a warning.
   */
  private loadYaml(filePath: string): ProviderDefinition {
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = (yaml.load(content) || {}) as ProviderDefinitionFile;

    // Strip $schema directive.
    const { $schema, ...def } = parsed;
    void $schema;

    this.validateSchema(def);
    return def;
  }

  /** Validate against `_schema.json` when ajv is available. */
  private validateSchema(def: ProviderDefinition): void {
    if (!this.ajv) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Ajv = require('ajv');
        this.ajv = new Ajv();
        const schema = JSON.parse(fs.readFileSync(this.schemaPath, 'utf-8'));
        this.ajv.addSchema(schema, 'provider-definition');
        this.schemaLoaded = true;
      } catch {
        // ajv not available — basic checks only.
        // eslint-disable-next-line no-console
        console.warn('[ProviderRegistry] ajv not available; schema validation skipped.');
        return;
      }
    }
    if (!this.schemaLoaded) return;

    const valid = this.ajv.validate('provider-definition', def);
    if (!valid) {
      const errors = this.ajv.errors
        .map((e: any) => `${e.dataPath}: ${e.message}`)
        .join(', ');
      throw new Error(`ProviderDefinition schema validation failed: ${errors}`);
    }
  }

  /** The resolved definition for a provider id, merging base + override. */
  get(id: string): RuntimeProviderConfig | undefined {
    // Builtins are loaded synchronously on first access so a lookup issued
    // immediately after construction (before `initialize()` resolves) still
    // finds the definition — otherwise `openAi`/capabilities silently vanish.
    if (this.builtins.size === 0) this.loadBuiltinDir([]);
    const base = this.builtins.get(id);
    if (!base) return undefined;
    const override = this.overrides.get(id);
    const merged = override ? mergeProviderDefinition(base, override) : base;
    const defaultModel = extractDefaultModel(merged);

    return {
      id: merged.id,
      label: merged.label,
      kind: merged.kind,
      baseUrl: merged.baseUrl,
      auth: merged.auth,
      endpoints: merged.endpoints,
      capabilities: merged.capabilities,
      defaultModel,
      models: merged.models,
      legacyAliases: merged.legacyAliases || {},
      retry: merged.retry,
      stream: merged.stream,
      tooling: merged.tooling,
      sanitize: merged.sanitize,
      quirks: merged.quirks || {},
      openAi: merged.openAi,
    };
  }

  /** Ids that have a definition (builtin or override). */
  ids(): string[] {
    return [...new Set([...this.builtins.keys(), ...this.overrides.keys()])];
  }

  /** Drop all loaded definitions (tests / reload). */
  clear(): void {
    this.builtins.clear();
    this.overrides.clear();
  }
}