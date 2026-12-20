/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * CLI Integration - Refactored with new provider system and error handling
 * 
 * This module provides HTTP integration with multiple LLM providers using the
 * new provider-agnostic error handling system.
 * 
 * Key Improvements:
 * - Uses ProviderFactory for provider creation
 * - Integrated with unified error handling system
 * - Consistent error handling across all providers
 * - Automatic retry logic
 * - User-friendly error messages
 */

import * as fs from 'fs';
import * as path from 'path';
import {exec} from 'child_process';
import {promisify} from 'util';
import * as vscode from 'vscode';
import {getExtensionsFromArchitecture, ProjectArchitecture} from './agent/tools/DomainDetector';
import {ProviderFactory} from './providers/ProviderFactory';
import {getProviderProfile, getSearchExecutor, parseModelProfiles} from './providers/ProviderProfile';
import {composeToolRequest} from './providers/ToolRequestComposer';
import {isFreeDeepSeekLogicalModel} from './providers/3dllm/FreeDeepSeekProvider';
import {AgentSettingsManager} from './agent/AgentSettings';
import {LLMProvider} from './types/provider-types';

const execAsync = promisify(exec);

/**
 * Maps provider ids to the config field that carries their resolved API key.
 * Used by the HTTP shim to avoid per-provider if-branches for auth header
 * construction and validation. (`@anchor:provider-api-key-field`)
 */
const PROVIDER_API_KEY_FIELDS: Record<string, string> = {
  atria: 'atriaApiKey',
  mistral: 'mistralApiKey',
  deepseek: 'deepSeekApiKey',
  openai: 'openAiApiKey',
  openrouter: 'openRouterApiKey',
  kilo: 'kiloApiKey'
};

/**
 * Environment variable each keyed provider's API key may come from — the
 * fallback after settings (`providers.<id>.authentication.apiKey`) and the
 * flat config field. Also named in the missing-key error, so it must be the
 * real variable name, not the flat field upper-cased.
 */
const PROVIDER_API_KEY_ENV: Record<string, string> = {
  atria: 'ATRIA_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  kilo: 'KILO_API_KEY'
};

/**
 * Maps provider ids to the flat config field that carries their base URL.
 * `getProviderConfig()` populates these from `providers.<id>.url.baseUrl`.
 * (`@anchor:provider-base-url-field`)
 */
const PROVIDER_BASE_URL_FIELD: Record<string, string> = {
  ollama: 'ollamaUrl',
  mistral: 'mistralUrl',
  deepseek: 'deepSeekUrl',
  inception: 'inceptionUrl',
  atria: 'atriaUrl',
  openai: 'openAiUrl',
  openrouter: 'openRouterUrl',
  kilo: 'kiloUrl',
};

/**
 * Default base URL per provider, used when no config value is set.
 * (`@anchor:provider-base-url-default`)
 */
const PROVIDER_BASE_URL_DEFAULT: Record<string, string> = {
  ollama: 'http://localhost:11434',
  mistral: 'https://api.mistral.ai',
  deepseek: 'https://api.deepseek.com',
  inception: 'http://localhost:9655',
  atria: 'https://discovery-api.intern-ai.org.cn/v1',
  openai: 'https://api.openai.com',
  openrouter: 'https://openrouter.ai/api/v1',
  kilo: 'https://ai-gateway.kilo.ai/api/v1',
};

/**
 * Resolves the API key for a given provider from the CLI config, checking
 * the providers.<id> block, the flat config field, and the environment variable
 * in that order of preference. (`@anchor:provider-api-key-resolution`)
 */
function resolveProviderApiKey(providerType: string, config: any): string | undefined {
  // 1. Check the normalized providers.<id>.authentication.apiKey
  const fromProviders = config.providers?.[providerType]?.authentication?.apiKey;
  if (fromProviders) return fromProviders;
  // 2. Check the flat config field (e.g. mistralApiKey, atriaApiKey)
  const flatField = PROVIDER_API_KEY_FIELDS[providerType];
  if (flatField && config[flatField]) return config[flatField];
  // 3. Check the environment variable
  const envName = PROVIDER_API_KEY_ENV[providerType];
  const env = envName && process.env[envName];
  if (env) return env;
  return undefined;
}

/**
 * Providers whose transport lives in `ProviderFactory` because there is no
 * fixed model list or proxy protocol to shim — OpenAI-compatible endpoints.
 * (`@anchor:selected-model-routing`)
 */
const OPENAI_COMPATIBLE_PROVIDERS = new Set(['openai', 'inception']);

/**
 * Providers whose model ids travel as `provider:model` through
 * `createProviderFromConfig()`. Every other provider is built from its id
 * directly, so a bare model id can never drag the turn to the proxy.
 * (`@anchor:selected-model-routing`)
 */
const QUALIFIED_MODEL_PROVIDERS = ['ollama', 'mistral', '3dllm', 'free-deepseek', 'deepseek'];

/** Resolved module name for the settings singleton (see below). */
export const AGENT_SETTINGS_MODULE = '../../agent/AgentSettings';

/**
 * The settings singleton as the running extension sees it. Resolved through
 * `AGENT_SETTINGS_MODULE` so the copy that is loaded is the one the rest of the
 * code seeded/patched; the statically imported class stays the fallback.
 * (`@anchor:selected-model-routing`)
 */
function getAgentSettings(): any {
  return resolveSettingsExport() ?? AgentSettingsManager;
}

function resolveSettingsExport(): any {
  try {
    return require(AGENT_SETTINGS_MODULE).AgentSettingsManager;
  } catch {
    return undefined;
  }
}

/**
 * Read the settings file through the resolved singleton. Reading it via the
 * statically imported class can hand back a different instance than the one the
 * rest of the code seeded. (`@anchor:selected-model-routing`)
 */
function readAgentSettings(): any {
  try {
    const extension = vscode?.extensions?.getExtension?.('i2vision') as any;
    return getAgentSettings().getInstance(extension?.extensionContext).getSettings();
  } catch {
    return undefined;
  }
}

/**
 * A picker entry may arrive as a profile id, as the model id, or as a
 * `provider:model` composite (the qualified scheme used for proxies). All three
 * name the same profile, so the endpoint/key it declares must still be used.
 * (`@anchor:selected-model-routing`)
 */
function isProfileMatch(profile: any, modelId: string): boolean {
  if (!profile) {
    return false;
  }
  const wanted = (modelId || '').trim();
  if (!wanted) {
    return false;
  }
  const bare = bareModelId(wanted);
  return [profile.id, profile.model, profile.name].some(
    (value) => typeof value === 'string' && (value === wanted || value === bare)
  );
}

/**
 * The model id as the endpoint expects it: `provider:model` composites lose
 * their prefix, bare ids pass through untouched. A bare gateway id
 * (`vendor/model:free`, OpenRouter) keeps its `:free` suffix — only a prefix
 * spelled like a provider id (no '/' or '.') counts as a composite.
 * (`@anchor:selected-model-routing`)
 */
function bareModelId(modelId: string): string {
  const wanted = (modelId || '').trim();
  const idx = wanted.indexOf(':');
  if (idx <= 0) return wanted;
  const prefix = wanted.slice(0, idx);
  if (prefix.includes('/') || prefix.includes('.')) return wanted;
  return wanted.slice(idx + 1);
}

/**
 * The wire model a picker entry stands for. The agent-tab picker offers one
 * entry per `modelProfiles` element (its `id`), because several profiles can
 * share the same wire model while pointing at different endpoints/gateways —
 * a bare wire id cannot say which of them was chosen. The request must still
 * carry the profile's own `model`, so it is resolved here, at the one seam
 * that knows both the provider and the pick. A pick no profile claims (a model
 * declared only as an id) is sent verbatim. (`@anchor:selected-model-routing`)
 */
export function resolveWireModel(providerType: string, modelId: string): string {
  const picked = (modelId || '').trim();
  const type = getProviderProfile(providerType).id;
  if (!picked || !OPENAI_COMPATIBLE_PROVIDERS.has(type)) {
    return modelId;
  }
  const profiles = parseModelProfiles(readProviderSettings(type)?.modelProfiles);
  const match = profiles.find((entry) => isProfileMatch(entry, picked));
  const wire = match && typeof match.model === 'string' ? match.model.trim() : '';
  return wire || bareModelId(picked);
}

/** The provider entry (`providers.<id>`) of the settings file, if any. */
function readProviderSettings(providerId: string): any {
  const settings = readAgentSettings();
  const provider = settings?.providers?.[providerId];
  return provider && typeof provider === 'object' ? provider : undefined;
}

export interface LLMMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: {
    id: string;
    type: string;
    function: {
      name: string;
      arguments: string;
    };
  }[];
  /**
   * Assistant thinking trace. DeepSeek requires it back on every assistant turn
   * when `tools` are sent (400 otherwise). (`@anchor:reasoning-round-trip`)
   */
  reasoning_content?: string;
  /**
   * Server-tool invocations executed by the provider's API (e.g. DeepSeek's
   * `deepseek_web_search`). Kept VERBATIM for the round-trip: the API pairs each
   * call with its result and restores a read page from its `signature`. These
   * are not `tool_calls` and are never executed by the agent loop.
   * (`@verify:2026-11-16`)
   */
  server_tool_calls?: any[];
  /** Citation annotations of the assistant turn, echoed back unchanged. */
  annotations?: any[];
  _isNudge?: boolean;
  _isAuto?: boolean;
  /** marks the empty-response retry nudge so retries replace it
   *  instead of stacking consecutive user nudges (bloat trim keeps the tail). */
  _isEmptyResponseNudge?: boolean;
}

export interface LLMTool {
  type: string;
  function: {
    name: string;
    description: string;
    parameters: {
      type: string;
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

export interface LLMOptions {
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  thinking_enabled?: boolean;
  /** User actually toggled thinking; false means "provider default". */
  thinkingExplicit?: boolean;
  search_enabled?: boolean;
  /**
   * Server-tool names to declare on a search turn (`search.executor === 'server'`).
   * Composed from the provider profile by `ToolRequestComposer`, never by a
   * provider-name branch. (`@anchor:search-capability`)
   */
  serverTools?: string[];
  /** Per-request timeout in seconds (forwarded to the provider). */
  timeoutSeconds?: number;
  /** Session/conversation identifier used by session-aware providers (e.g. 3D LLM proxy). */
  user?: string;
  onToken?: (token: string) => void;
  onReasoning?: (token: string) => void;
  /**
   * Synthetic tool activity (e.g. server-side web_search). Emitted by providers
   * that perform work the client cannot see as a discrete tool call. Forwarded
   * untouched to the provider's request options.
   */
  onActivity?: (evt: {
    phase: 'start' | 'end';
    tool?: string;
    toolName?: string;
    callId?: string;
    query?: string;
    sources?: Array<{ title?: string; url?: string; snippet?: string }>;
    fallback?: string;
  }) => void;
}

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

/** Citation returned by server-side (proxy) web search. (`@anchor:server-side-search`) */
export interface LLMSearchSource {
  title?: string;
  url?: string;
  snippet?: string;
}

export interface LLMResponse {
  content: string;
  /** Chain-of-thought trace from reasoning-capable models (DeepSeek reasoning_content). */
  reasoning?: string;
  toolCalls: LLMToolCall[];
  /** Server-side search citations, when the provider/proxy attached any. */
  sources?: LLMSearchSource[];
  /** Raw server-tool blocks, echoed back verbatim on the next turn. See `LLMMessage`. */
  server_tool_calls?: any[];
  annotations?: any[];
  tokenUsage?: {
    prompt: number;
    completion: number;
    total: number;
  };
}

export interface LLMChunk {
  text: string;
  done: boolean;
  reasoning?: string;
  toolCalls?: LLMToolCall[];
  /** Server-side search citations, when the provider/proxy attached any. */
  sources?: LLMSearchSource[];
  /**
   * Raw server-tool blocks from the provider's API. Kept off the JSON payload:
   * every chunk is serialized before it reaches the webview, and these records
   * are large (encrypted pages, per-step reasoning). The agent loop reads them
   * directly and keeps only the flattened citations in the card payload.
   * (`@verify:2026-11-16`)
   */
  serverToolBlocks?: { server_tool_calls?: any[]; annotations?: any[] };
  tokenUsage?: {
    prompt: number;
    completion: number;
    total: number;
  };
}

export interface Violation {
  type: string;
  message: string;
  severity: string;
  component?: string;
  layer?: string;
  source?: string;
  target?: string;
  rule?: string;
}

export interface DiscoveryResult {
  projectName: string;
  version: string;
  components: ComponentInfo[];
  relationships: any[];
  layers: any[];
  violations: Violation[];
}

export interface ComponentInfo {
  name: string;
  type: string;
  path: string;
  layer?: string;
  dependencies?: string[];
}

export interface TemplateInfo {
  name: string;
  path: string;
  type: string;
  description: string;
  category: string;
  files: { path: string; content: string }[];
  variables: { name: string; description: string; required: boolean; defaultValue: string }[];
}

export interface FileContext {
  path: string;
  filePath: string;
  name: string;
  language: string;
  content: string;
  size: number;
  lines: number;
  imports: string[];
  classes: string[];
  functions: string[];
  component?: string;
  layer?: string;
  dependencies?: string[];
}

export interface SearchMatch {
  line: number;
  text: string;
  snippet: string;
}

export interface SearchResult {
  path: string;
  matchCount: number;
  matches: SearchMatch[];
  matchedByName: boolean;
}

export class CLI {
  private outputChannel?: any;
  private workspaceRoot: string;
  private providerFactory: ProviderFactory;
  private currentProvider: LLMProvider | null = null;
  private fileExtensions: string[] = [];
  private projectArchitecture?: ProjectArchitecture;
  private cliPath?: string;

  constructor(workspaceRoot: string, outputChannel?: any) {
    this.workspaceRoot = workspaceRoot;
    this.outputChannel = outputChannel;
    this.providerFactory = new ProviderFactory(outputChannel);

    // Validate workspace root
    if (!this.workspaceRoot) {
      this.log('⚠️ WARNING: No workspace folder open - using current directory');
      this.workspaceRoot = process.cwd();
    } else {
      this.log(`Workspace root: ${this.workspaceRoot}`);
    }

    // Load configuration
    this.loadConfiguration();
    
    // Load project architecture for dynamic file extension detection
    this.loadProjectArchitecture();
  }

  private loadConfiguration(): void {
    try {
      const config = vscode.workspace.getConfiguration('i2vision');
      
      // Get CLI path from VSCode settings
      this.cliPath = config.get<string>('cli.path');
      if (this.cliPath) {
        this.log(`CLI path from settings: ${this.cliPath}`);
      } else {
        // Fallback: try to load directly from project config file
        this.cliPath = this.loadCliPathFromProjectConfig();
        if (this.cliPath) {
          this.log(`CLI path from project config file: ${this.cliPath}`);
        }
      }
    } catch (error: any) {
      this.log(`Could not read configuration: ${error.message}`);
    }
  }

  private loadCliPathFromProjectConfig(): string | undefined {
    const cliConfigPath = path.join(this.workspaceRoot, '.vision-ai', 'config', 'cli.yaml');
    
    try {
      if (!fs.existsSync(cliConfigPath)) {
        return undefined;
      }
      
      const data = fs.readFileSync(cliConfigPath, 'utf8');
      const yaml = require('js-yaml');
      const yamlConfig = yaml.load(data) as any;
      
      if (yamlConfig?.cli?.path) {
        const cliPath = yamlConfig.cli.path;
        return path.isAbsolute(cliPath) 
          ? cliPath 
          : path.join(this.workspaceRoot, cliPath);
      }
    } catch (error: any) {
      this.log(`Could not load CLI config from project: ${error.message}`);
    }
    
    return undefined;
  }

  private loadProjectArchitecture(): void {
    const cachePath = path.join(this.workspaceRoot, '.vision-ai', 'cache', 'architecture.json');
    
    try {
      if (!fs.existsSync(cachePath)) {
        this.log('Project architecture cache not found, using default file extensions');
        this.fileExtensions = this.getDefaultExtensions();
        return;
      }
      
      const cacheContent = fs.readFileSync(cachePath, 'utf-8');
      this.projectArchitecture = JSON.parse(cacheContent) as ProjectArchitecture;
      
      // Extract file extensions from detected languages
      this.fileExtensions = getExtensionsFromArchitecture(this.projectArchitecture);
      
      this.log(`Loaded project architecture: ${this.fileExtensions.length} file extensions (primary: ${this.projectArchitecture.technologyStack?.primaryLanguage || 'unknown'})`);
    } catch (error: any) {
      this.log(`Could not load project architecture cache: ${error.message}`);
      this.fileExtensions = this.getDefaultExtensions();
    }
  }

  private getDefaultExtensions(): string[] {
    return ['.ts', '.tsx', '.js', '.jsx', '.kt', '.kts', '.java', '.xml', '.json', '.yaml', '.yml', '.css', '.scss', '.less', '.html', '.htm', '.md', '.txt', '.gradle', '.properties', '.svg'];
  }

  private log(message: string): void {
    const timestamp = new Date().toLocaleTimeString();
    const formatted = `[${timestamp}] [CLI] ${message}`;
    if (this.outputChannel) {
      this.outputChannel.appendLine(formatted);
    }
    console.log(formatted);
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  isAvailable(): boolean {
    return true;
  }

  /**
   * Get the current provider or create one based on model ID
   */
  private async getProvider(modelId: string, explicitProvider?: string): Promise<LLMProvider> {
    // Use explicit provider if specified. The model id the user selected in the
    // UI travels with it — never replace it with the provider-wide default.
    // (`@anchor:selected-model-routing`)
    if (explicitProvider) {
      return this.createProviderForType(explicitProvider, modelId);
    }

    // Determine provider based on model ID
    return this.createProviderForModel(modelId);
  }

  private createProviderForModel(modelId: string): LLMProvider {
    // The fallback stays inside the factory: it throws with a readable message
    // instead of silently re-pointing the turn at another provider.
    // (`@anchor:selected-model-routing`)
    const config = this.getProviderConfig();
    return this.createProviderFromConfig(modelId, config);
  }

  /**
   * Build the provider the UI selected. `modelId` is the id the user picked —
   * it is forwarded verbatim, because a provider-wide default here is exactly
   * what makes a selected model silently turn into a different one.
   * (`@anchor:selected-model-routing`)
   */
  private createProviderForType(providerType: string, modelId?: string): LLMProvider {
    const config = this.getProviderConfig();
    const type = getProviderProfile(providerType.toLowerCase()).id;
    const profile = getProviderProfile(type);
    const selected = (modelId || '').trim();
    // A `provider:model` id carries its own provider; never add a second prefix.
    const selectedIsQualified = selected.includes(':') && selected.startsWith(`${type}:`);
    const bare = selectedIsQualified ? selected.slice(type.length + 1) : selected;
    const usable = bare.length > 0 && bare !== 'default';
    // Every provider keeps the selected id; the free-deepseek pick is the
    // logical model id itself, never swapped for a proxy alias.
    // (`@anchor:free-deepseek-real-model`)
    const model = usable ? bare : profile.defaultModel;
    // Open providers (anything outside the `provider:` scheme) keep their id
    // verbatim: a prefix rewrite made createProviderFromConfig() fall through to
    // its proxy default, so a pick like `openai` + `kimi-k2.7-code` was served
    // by the proxy as `deepseek-v4-pro`. (`@anchor:selected-model-routing`)
    if (OPENAI_COMPATIBLE_PROVIDERS.has(type) || !QUALIFIED_MODEL_PROVIDERS.includes(type)) {
      return this.createProviderForProvider(type, model, config);
    }
    return this.createProviderFromConfig(`${type}:${model}`, config);
  }

  /**
   * Build a provider from the provider id itself, never from the shape of the
   * model id. `createProviderFromConfig()` sniffs a `provider:` prefix and
   * otherwise assumes the proxy, and a bare model id carries no prefix — so
   * only this path can honour an explicit provider pick for open providers.
   * (`@anchor:selected-model-routing`)
   */
  private createProviderForProvider(providerType: string, modelId: string, config: any): LLMProvider {
    // baseUrl resolved generically from flat config fields;
    // providers.<id>.url.baseUrl in settings JSON with env var fallback.
    const baseUrlField = PROVIDER_BASE_URL_FIELD[providerType];
    const baseUrl = config[baseUrlField] || PROVIDER_BASE_URL_DEFAULT[providerType] || '';

    // apiKey now resolved generically (providers block → flat field → env var)
    const apiKey = resolveProviderApiKey(providerType, config) || '';

    this.log(`Creating ${providerType} provider for ${modelId} at ${baseUrl}`);

    if (OPENAI_COMPATIBLE_PROVIDERS.has(providerType)) {
      return this.createProviderFromConfig(`${providerType}:${modelId}`, config);
    }
    if (providerType === 'deepseek') {
      return this.createProviderFromConfig(`deepseek:${modelId}`, config);
    }
    // Forward the resolved key into the shim under the provider's own config
    // field so the HTTP shim can build the auth header generically instead of
    // branching on provider type. (`@anchor:provider-api-key-resolution`)
    // Resolve the openAi compatibility flag from the provider registry so
    // shared OpenAI wire-protocol logic (auth, thinking normalization) is
    // reused without hardcoded provider-type branches.
    // (`@anchor:openai-compatibility-flag`)
    const httpConfig: any = { ...config, requestedProvider: providerType };
    const apiKeyField = PROVIDER_API_KEY_FIELDS[providerType];
    if (apiKeyField) httpConfig[apiKeyField] = apiKey;
    try {
      const registryConfig = this.providerFactory.getProviderRegistry()?.get(providerType);
      if (registryConfig?.openAi) httpConfig.openAi = true;
      // YAML `auth.type: bearer-optional` (OpenRouter free models): keyless
      // calls are valid — the shim must not throw on an empty key and sends
      // no Authorization header unless one is configured.
      if (registryConfig?.auth?.type === 'bearer-optional') httpConfig.authOptional = true;
      // Fallback: if registry lookup failed or openAi not in registry,
      // check the provider's YAML kind (openai-compatible = should normalize thinking).
      // This ensures atria always gets thinking normalization even if registry
      // is unavailable (e.g. extension not fully initialised).
      if (httpConfig.openAi !== true) {
        const kind = registryConfig?.kind ?? config?.kind;
        if (kind === 'openai-compatible') httpConfig.openAi = true;
      }
    } catch { /* registry unavailable — openAi flag omitted */ }

    // All providers reaching this path (atria and any custom open‑compatible
    // provider) share the OpenAI wire protocol — bearer auth,
    // `/chat/completions`, thinking as `{ type: 'enabled'|'disabled' }`.
    // Ensure the flag is set even when the registry lookup fails. (`@anchor:openai-compatibility-flag`)
    if (httpConfig.openAi !== true) httpConfig.openAi = true;

    // Apply provider-wide model request switches (stream, thinking, search,
    // etc.) from settings so they reach the HTTP shim for providers routed
    // through this path (atria, etc.) just like they do via
    // createProviderFromConfig. (`@anchor:provider-model-switches`)
    const providerModelSettings = config?.providers?.[providerType]?.model ?? {};
    const requestSwitches = {
      stream: providerModelSettings.stream,
      searchEnabled: providerModelSettings.searchEnabled,
      thinkingEnabled: providerModelSettings.thinkingEnabled,
      maxOutputTokens: providerModelSettings.maxTokens,
      reasoningEffort: providerModelSettings.reasoningEffort,
      vision: providerModelSettings.visionEnabled,
    };
    for (const [key, value] of Object.entries(requestSwitches)) {
      if (httpConfig[key] === undefined && value !== undefined) {
        httpConfig[key] = value;
      }
    }

    return this.createHTTPProvider(providerType, baseUrl, httpConfig, modelId);
  }

  private getProviderConfig(): any {
    try {
      const vsixConfig = vscode.workspace.getConfiguration('i2vision');
      // Read provider settings from the agent settings file (.vscode/i2-vision-settings.json),
      // mirroring SettingsStore.getSettingsPath(). Falls back to readAgentSettings()
      // which uses the agent settings singleton.
      let providers: any = {};
      try {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const settingsPath = workspaceRoot
          ? path.join(workspaceRoot, '.vscode', 'i2-vision-settings.json')
          : path.join(
              path.dirname(vscode.extensions.getExtension('i2vision')?.extensionPath ?? ''),
              'i2-vision-settings.json'
            );
        if (fs.existsSync(settingsPath)) {
          const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
          providers = parsed?.providers || {};
        }
      } catch { /* fall through to readAgentSettings() below */ }

      // If direct file read found nothing, try the settings singleton.
      if (!providers || Object.keys(providers).length === 0) {
        try {
          const agentSettings = readAgentSettings();
          providers = agentSettings?.providers || {};
        } catch { /* ignore */ }
      }

      return {
        // Expose the providers map: createProviderForProvider and
        // createProviderFromConfig read provider-wide model switches
        // (stream/thinkingEnabled/searchEnabled/reasoningEffort/maxTokens)
        // from config.providers.<id>.model. Without it those reads were
        // always undefined and settings switches (e.g. Atria
        // thinkingEnabled:false, reasoningEffort:low) never reached the wire.
        providers,
        ollamaUrl: providers.ollama?.url?.baseUrl || 'http://localhost:11434',
        
        deepSeekApiKey: providers.deepseek?.authentication?.apiKey ?? process.env['DEEPSEEK_API_KEY'],
        deepSeekUrl: providers.deepseek?.url?.baseUrl || 'https://api.deepseek.com',
        
        mistralApiKey: providers.mistral?.authentication?.apiKey ?? process.env['MISTRAL_API_KEY'],
        mistralUrl: providers.mistral?.url?.baseUrl || 'https://api.mistral.ai',
        
        threeDLlmUrl: vsixConfig.get<string>('3dLlmUrl') || 'http://localhost:9655',
        threeDLlmModel: providers['3dllm']?.model?.model || 'deepseek-v4-pro',

        openAiUrl: providers.openai?.url?.baseUrl || 'https://api.openai.com',
        openAiApiKey: providers.openai?.authentication?.apiKey ?? process.env['OPENAI_API_KEY'],
        inceptionUrl: providers.inception?.url?.baseUrl || 'http://localhost:9655',

        // Atria has its own gateway endpoint and API key settings.
        // Prefer the agent settings file (already configured by user), then env var.
        atriaUrl: providers.atria?.url?.baseUrl || 'https://discovery-api.intern-ai.org.cn/v1',
        atriaApiKey: providers.atria?.authentication?.apiKey ?? process.env['ATRIA_API_KEY'],

        // OpenRouter — the gateway behind Kilo's free tier. Same resolution
        // order as atria: settings block, then OPENROUTER_API_KEY.
        openRouterUrl: providers.openrouter?.url?.baseUrl || 'https://openrouter.ai/api/v1',
        openRouterApiKey: providers.openrouter?.authentication?.apiKey ?? process.env['OPENROUTER_API_KEY'],

        // Kilo Gateway — the gateway itself (Auto Free route): free models
        // are callable keylessly; a Kilo API key is sent only when configured
        // and is needed for paid models.
        kiloUrl: providers.kilo?.url?.baseUrl || 'https://ai-gateway.kilo.ai/api/v1',
        kiloApiKey: providers.kilo?.authentication?.apiKey ?? process.env['KILO_API_KEY'],

        // FreeDeepSeek shares the proxy endpoint but always uses the single
        // real model id; thinking/search are request options.
        freeDeepseekUrl: providers['free-deepseek']?.url?.baseUrl ||
          vsixConfig.get<string>('3dLlmUrl') ||
          'http://localhost:9655'
      };
    } catch (error: any) {
      this.log(`Could not read provider configuration: ${error.message}`);
      return {};
    }
  }

  /**
   * Create provider from config - returns a simple HTTP-based provider
   */
  private createProviderFromConfig(modelId: string, config: any): LLMProvider {
    // Determine provider type from modelId
    let providerType = '3dllm';
    let baseUrl = config.threeDLlmUrl || 'http://localhost:9655';
    let actualModelId = config.threeDLlmModel || getProviderProfile('3dllm').defaultModel;

    if (modelId.startsWith('free-deepseek:') || isFreeDeepSeekLogicalModel(modelId)) {
      // FreeDeepSeek: ONE model (`deepseek-v4.1-flash`) with thinking / search
      // as request options — never the 3dllm alias scheme. The selected pick
      // travels verbatim; only a missing id / `default` falls back to the
      // profile default. (`@anchor:free-deepseek-real-model`)
      providerType = 'free-deepseek';
      baseUrl = config.freeDeepseekUrl || config.threeDLlmUrl || 'http://localhost:9655';
      actualModelId = modelId.startsWith('free-deepseek:') ? modelId.replace('free-deepseek:', '') : modelId;
      if (!actualModelId || actualModelId === 'default') {
        actualModelId = getProviderProfile('free-deepseek').defaultModel;
      }
    } else if (modelId.startsWith('deepseek:') || modelId === 'deepseek-flash') {
      // Official DeepSeek API (non-proxy). Real model ids are `deepseek-flash`
      // and `deepseek-v4-pro`; legacy names are normalised by the provider.
      // A bare provider id such as `deepseek-chat` falls through to the proxy
      // branch below. (`@anchor:deepseek-official-routing`)
      providerType = 'deepseek';
      baseUrl = config.deepSeekUrl || 'https://api.deepseek.com';
      actualModelId = modelId === 'deepseek:default' ? 'deepseek-flash' : modelId.replace(/^deepseek:/, '');
    } else if (modelId.startsWith('ollama:')) {
      providerType = 'ollama';
      baseUrl = config.ollamaUrl || 'http://localhost:11434';
      actualModelId = modelId.replace('ollama:', '');
    } else if (modelId.startsWith('mistral:')) {
      providerType = 'mistral';
      baseUrl = config.mistralUrl || 'https://api.mistral.ai';
      actualModelId = modelId.replace('mistral:', '');
    } else if (modelId.startsWith('openrouter:')) {
      // OpenRouter gateway (free tier behind Kilo's Auto Free). The model half
      // keeps everything after the FIRST colon — free variants carry their own
      // `:free` suffix (`vendor/model:free`), which a bare-id strip would eat.
      providerType = 'openrouter';
      baseUrl = config.openRouterUrl || 'https://openrouter.ai/api/v1';
      actualModelId = modelId.replace('openrouter:', '');
    } else if (modelId.startsWith('kilo:')) {
      // Kilo Gateway (Auto Free route — free models keyless, see T49). Same
      // first-colon rule: `kilo:kilo-auto/free`, `kilo:meta/...:free`.
      providerType = 'kilo';
      baseUrl = config.kiloUrl || 'https://ai-gateway.kilo.ai/api/v1';
      actualModelId = modelId.replace('kilo:', '');
    } else if (modelId.startsWith('3dllm:')) {
      // A selected model id wins over the provider-wide default; only the
      // `3dllm:default` sentinel means "whatever this provider is set to".
      // (`@anchor:selected-model-routing`)
      const selected = modelId.replace('3dllm:', '');
      actualModelId = selected && selected !== 'default'
        ? selected
        : (config.threeDLlmModel || getProviderProfile('3dllm').defaultModel);
    } else if (modelId.startsWith('inception:') || modelId.startsWith('openai:')) {
      // Open providers are built from their own id (see
      // `createProviderForProvider`) — never from the model id's shape.
      // (`@anchor:selected-model-routing`)
      providerType = modelId.startsWith('inception:') ? 'inception' : 'openai';
      // `baseUrl` is only the provider-wide fallback; the endpoint that is
      // actually called comes from the selected `modelProfiles` entry (see
      // `ProviderFactory`). It is left empty here so no log can claim a URL the
      // turn never reaches. (`@anchor:provider-config-resolution`)
      baseUrl = providerType === 'inception'
        ? (config.inceptionUrl || 'http://localhost:9655')
        : '';
      const selected = modelId.slice(modelId.indexOf(':') + 1);
      if (selected && selected !== 'default') {
        actualModelId = selected;
      }
    } else if (modelId.includes(':') && !modelId.startsWith('openai:') && !modelId.slice(0, modelId.indexOf(':')).includes('/')) {
      // Any other `provider:model` composite a picker can hand over (the
      // shared proxy listens for several providers): the model half is the
      // user's choice, never the provider-wide default. A '/' before the
      // first ':' marks a bare gateway id (`vendor/model:free`), not a
      // composite — those pass through untouched.
      const selected = modelId.slice(modelId.indexOf(':') + 1);
      if (selected && selected !== 'default') {
        actualModelId = selected;
      }
    }
    
    this.log(`Creating ${providerType} provider for ${modelId} (actual model: ${actualModelId}) at ${baseUrl}`);

    // OpenAI-compatible providers are declared only in provider profiles, so the
    // factory owns their transport (endpoint, auth, native tool calls). The
    // generic shim below would send them to the proxy path with a proxy model.
    // (`@anchor:selected-model-routing`)
    if (OPENAI_COMPATIBLE_PROVIDERS.has(providerType)) {
      // Per-profile endpoint: `modelProfiles[]` entries carry their own URL/API
      // key/model id, so one provider can front several endpoints (e.g. a
      // regional MaaS gateway next to api.openai.com). (`@anchor:selected-model-routing`)
      let options: Record<string, any> = {};
      let profileModel = actualModelId;
      const settings = readAgentSettings() as any;
      // Array in the file, JSON string in the panel (T20). A string block used
      // to yield no profiles here, so a picked profile fell through to the
      // sibling-gateway guess instead of its own endpoint/key.
      // (`@anchor:selected-model-routing`)
      const profiles: any[] = parseModelProfiles(settings?.providers?.[providerType]?.modelProfiles) as any[];
      // Provider-level request switches (`providers.<id>.model.*`, written by
      // the settings UI). A model profile that pins one of them wins for that
      // model; otherwise the provider value applies to every model the
      // provider serves.
      const providerModelSettings = settings?.providers?.[providerType]?.model ?? {};
      const requestSwitches = {
        stream: providerModelSettings.stream,
        searchEnabled: providerModelSettings.searchEnabled,
        thinkingEnabled: providerModelSettings.thinkingEnabled,
        maxOutputTokens: providerModelSettings.maxTokens,
        reasoningEffort: providerModelSettings.reasoningEffort,
        vision: providerModelSettings.visionEnabled,
      };

      const match = profiles.find((p) => isProfileMatch(p, modelId));
      if (match) {
        profileModel = match.model || actualModelId;
        options = {
          baseUrl: match.url?.baseUrl,
          apiKey: match.authentication?.apiKey,
          temperature: match.temperature,
          maxOutputTokens: match.maxOutputTokens ?? requestSwitches.maxOutputTokens,
          topP: match.topP,
          thinkingEnabled: match.thinkingEnabled ?? requestSwitches.thinkingEnabled,
          searchEnabled: match.searchEnabled ?? requestSwitches.searchEnabled,
          stream: match.stream ?? requestSwitches.stream,
          reasoningEffort: match.reasoningEffort ?? requestSwitches.reasoningEffort,
          vision: match.visionEnabled ?? requestSwitches.vision,
          customParams: match.customParams,
        };
      } else {
        // A declared model that no profile claims (e.g. a model id inside a
        // shared gateway) still belongs to the gateway: send it to the endpoint
        // of the sibling profiles instead of falling back to the provider-wide
        // URL. The key travels with the endpoint, never on its own.
        // (`@anchor:provider-config-resolution`)
        const gateway = profiles.find((p) => p?.url?.baseUrl);
        if (gateway) {
          options.baseUrl = gateway.url?.baseUrl;
          const apiKey = gateway.authentication?.apiKey;
          if (apiKey) options.apiKey = apiKey;
        }
      }
      if (!options.baseUrl) {
        // A model the user declared only as an id (no `modelProfiles` entry)
        // keeps the provider-wide endpoint: the factory would otherwise fall
        // back to api.openai.com, which cannot serve a regional/MaaS id.
        // (`@anchor:selected-model-routing`)
        const providerSettings = readProviderSettings(providerType);
        if (providerSettings?.url?.baseUrl) {
          options.baseUrl = providerSettings.url.baseUrl;
        }
        if (providerSettings?.authentication?.apiKey) {
          options.apiKey = providerSettings.authentication.apiKey;
        }
      }
      // A model with no matching profile still obeys the provider-wide request
      // switches — they describe the endpoint, not the model.
      for (const [key, value] of Object.entries(requestSwitches)) {
        if (options[key] === undefined && value !== undefined) {
          options[key] = value;
        }
      }
      return this.providerFactory.createProvider({
        // A composite picker id (`openai:model`) is resolved to the model half:
        // the provider field already carries the provider, and the factory uses
        // `id` as its fallback model.
        id: bareModelId(modelId),
        provider: providerType,
        options: { ...options, defaultModel: profileModel },
      } as any);
    }

    // The official DeepSeek API is not a proxy: build the real provider (only
    // documented request fields, native tool_calls, 1M context) instead of the
    // generic HTTP shim, which hardcodes proxy paths/flags. (`@anchor:deepseek-official-routing`)
    if (providerType === 'deepseek') {
      return this.providerFactory.createProvider({
        id: actualModelId,
        provider: 'deepseek',
        thinkingSupported: true,
        thinkingMode: 'model',
        options: {
          apiKey: config.deepSeekApiKey || '',
          baseUrl,
          defaultModel: actualModelId,
        },
      } as any);
    }

    // free-deepseek speaks ONE model id with thinking / search as request
    // options — a contract the generic shim below does not implement (it has no
    // logical-id guard and no typed response shape). Build the real provider.
    // (`@anchor:free-deepseek-transport`)
    if (providerType === 'free-deepseek') {
      return this.providerFactory.createProvider({
        id: actualModelId,
        provider: 'free-deepseek',
        thinkingSupported: true,
        thinkingMode: 'model',
        options: {
          baseUrl,
          defaultModel: actualModelId,
          requestedProvider: 'free-deepseek',
        },
      } as any);
    }

    // Return a simple HTTP-based provider
    return this.createHTTPProvider(providerType, baseUrl, config, actualModelId);
  }

  /**
   * Create a simple HTTP-based LLM provider
   */
  private createHTTPProvider(providerType: string, baseUrl: string, config: any, modelId: string): LLMProvider {
    const self = this;
    
    return {
      getProviderName(): string {
        return providerType;
      },

      /**
       * The shim is built from the model id, so it cannot tell which provider
       * the caller asked for; `createProviderForProvider()` supplies it.
       * (`@anchor:selected-model-routing`)
       */
      requestedProvider(): string {
        return config.requestedProvider || providerType;
      },
      
      getCapabilities(): any {
        return {
          streaming: providerType === '3dllm' || providerType === 'ollama' || providerType === 'free-deepseek',
          nativeToolCalls: true,
          structuredMessages: true,
          chatEndpoint: '/v1/chat/completions',
          healthEndpoint: '/v1/models'
        };
      },
      
      validateConfiguration(): void {
        // Basic validation
        if (!baseUrl) {
          throw new Error(`${providerType} base URL not configured`);
        }
      },
      
      async callAPI(request: any): Promise<any> {
        return self.callHTTPProvider(providerType, baseUrl, config, modelId, request);
      },
      
      async isAvailable(): Promise<boolean> {
        try {
          const response = await fetch(`${baseUrl}${providerType === 'ollama' ? '/api/tags' : '/v1/models'}`, {
            method: 'GET',
            headers: ((): Record<string, string> => {
              const apiKeyField = PROVIDER_API_KEY_FIELDS[providerType];
              if (apiKeyField) {
                const apiKey = resolveProviderApiKey(providerType, config);
                if (apiKey) return { 'Authorization': `Bearer ${apiKey}` };
              }
              return {};
            })()
          });
          return response.ok;
        } catch {
          return false;
        }
      }
    };
  }

  /**
   * Call HTTP provider directly
   */
  private async callHTTPProvider(providerType: string, baseUrl: string, config: any, modelId: string, request: any): Promise<any> {
    // The baseUrl may already end in the API version (`.../v1` on discovery-api).
    // Only append what is missing so we never hit `.../v1/v1/chat/completions`.
    // Mirrors OpenAIProvider.chatCompletionsUrl logic. (`@anchor:chat-completions-url`)
    const base = baseUrl.replace(/\/+$/, '');
    const chatSuffix = /\/v\d+$/.test(base) ? '/chat/completions' : '/v1/chat/completions';
    const url = `${base}${chatSuffix}`;
    
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    
    const apiKeyField = PROVIDER_API_KEY_FIELDS[providerType];
    if (apiKeyField) {
      const apiKey = resolveProviderApiKey(providerType, config);
      if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
      } else if (!config.authOptional) {
        // `bearer-optional` providers (OpenRouter free tier) run keylessly:
        // no header, no throw. Every other keyed provider fails fast here so
        // a missing key surfaces as configuration, not a 401 from upstream.
        throw new Error(
          `${providerType} API key is not configured (set providers.${providerType}.authentication.apiKey or ${PROVIDER_API_KEY_ENV[providerType] ?? 'the *_API_KEY environment variable'}).`
        );
      }
    }
    
    const baseModel = bareModelId(modelId);
    let wireModel = baseModel;
    // The free-deepseek pick is the logical model id itself — the provider
    // (`FreeDeepSeekProvider`) decides how it reaches the proxy. Nothing to
    // translate here. (`@anchor:free-deepseek-real-model`)

    // One effective-stream decision drives BOTH the wire flag
    // and the parser branch below. Previously the body used
    // `config.stream ?? request.stream` while the parser used
    // `request.stream` alone: with the provider setting restored (T44
    // `providers` map) `config.stream=true` sent SSE on the wire for a
    // deliberately non-streaming fallback iteration, and `response.json()`
    // then choked on the `data: {...}` frames.
    // Precedence: a settings `stream:false` pins streaming off (the gateway
    // is declared non-streaming); otherwise an explicit per-request choice
    // wins — AgentBridge deliberately forces one non-streaming iteration
    // for narration recovery / stream-timeout fallback and that must reach
    // the wire; the settings value (`true`, or the legacy object form
    // `{ idleTimeoutMs }`) is only the default when no request choice
    // exists. (`@anchor:stream-toggle`)
    const configStreamRaw = config?.stream;
    const configStream: boolean | undefined = typeof configStreamRaw === 'boolean'
      ? configStreamRaw
      : (configStreamRaw && typeof configStreamRaw === 'object' ? true : undefined);
    const streamIdleMs = (configStreamRaw && typeof configStreamRaw === 'object'
      && typeof configStreamRaw.idleTimeoutMs === 'number')
      ? configStreamRaw.idleTimeoutMs
      : 120000;
    const effectiveStream = configStream === false
      ? false
      : (typeof request.stream === 'boolean' ? request.stream : configStream ?? false);

    const body: any = {
      model: wireModel,
      messages: request.messages || [{ role: 'user', content: request.prompt }],
      stream: effectiveStream
    };
    
    if (request.temperature) body.temperature = request.temperature;
    if (request.topP) body.top_p = request.topP;
    if (request.maxTokens) body.max_tokens = request.maxTokens;
    // Forward the configured reasoning effort (settings
    // providers.<id>.model.reasoningEffort arrives via httpConfig). The HTTP
    // shim previously dropped it, so Atria-Dawn always ran at the gateway
    // default depth despite the profile pinning `low` to stop narration-only
    // turns. (`@anchor:reasoning-effort-forward`)
    const reasoningEffort = (request as any).reasoningEffort ?? (request as any).reasoning_effort ?? config?.reasoningEffort;
    if (reasoningEffort !== undefined && reasoningEffort !== null && reasoningEffort !== '') body.reasoning_effort = reasoningEffort;
    if ((request as any).tool_choice !== undefined) body.tool_choice = (request as any).tool_choice;
    if (request.thinking_enabled !== undefined) body.thinking_enabled = request.thinking_enabled;
    if (request.thinking !== undefined) body.thinking = request.thinking;
    if (request.search_enabled !== undefined) body.search_enabled = request.search_enabled;
    // The FreeDeepSeek proxy resolves {model, thinking, search}; mirror the
    // *_enabled flags onto those booleans so both spellings agree.
    if (body.thinking === undefined && body.thinking_enabled !== undefined) body.thinking = body.thinking_enabled;
    if (body.search === undefined && body.search_enabled !== undefined) body.search = body.search_enabled;
    // Providers that share the OpenAI wire protocol (e.g. atria) expect
    // thinking as an object { type: 'enabled'|'disabled' }, not a bare boolean.
    // Gated on `config.openAi` so no provider-type branch is needed. A bare
    // boolean is wrapped; a pre-existing object without `type` (e.g. an
    // effort hint) gets `type: 'enabled'` added so the upstream API never
    // rejects the request with "thinking.type is required". (`@anchor:thinking-object-normalization`)
    if (config.openAi && body.thinking !== undefined) {
      if (typeof body.thinking !== 'object' || body.thinking === null) {
        body.thinking = { type: body.thinking ? 'enabled' : 'disabled' };
      } else if ((body.thinking as Record<string, unknown>).type === undefined) {
        body.thinking = { ...(body.thinking as Record<string, unknown>), type: 'enabled' };
      }
    }
    // Whether the request explicitly disabled thinking. Providers that ignore
    // the `thinking` body field (e.g. Atria) still stream reasoning_content;
    // suppress it client-side when the user turned thinking off.
    const thinkingDisabled =
      (typeof body.thinking === 'object' && body.thinking !== null && body.thinking.type === 'disabled') ||
      body.thinking === false;
    if (request.user) body.user = request.user;
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools;
    }
    
    this.log(`Calling ${providerType} at ${url} with model ${body.model}`);

    // Guard against a proxy that accepts the TCP connection but never sends
    // response headers (free-deepseek in thinking mode does exactly this).
    // Without an AbortController, fetch() blocks the agent forever and the
    // only visible symptom is a spinner that never stops.
    const connectController = new AbortController();
    const totalMs = request.timeoutSeconds ? request.timeoutSeconds * 1000 : 120000;
    const connectTimer = setTimeout(() => connectController.abort(), totalMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: connectController.signal
      });
    } catch (e: any) {
      clearTimeout(connectTimer);
      if (e?.name === 'AbortError') {
        throw new Error(
          `${providerType} proxy did not respond within ${Math.round(totalMs / 1000)}s ` +
          `at ${baseUrl}. Is the proxy running and is the model "${body.model}" available?`
        );
      }
      throw e;
    }

    if (!response.ok) {
      clearTimeout(connectTimer);
      const errorText = await response.text();
      // A `bearer-optional` provider that 401s without a key sent (OpenRouter
      // free tier) — say which key to add instead of repeating the raw body.
      const keyless401 = response.status === 401 && config.authOptional && !headers['Authorization'];
      const hint = keyless401
        ? ` Hint: no API key is configured and this model requires one — set providers.${providerType}.authentication.apiKey or ${PROVIDER_API_KEY_ENV[providerType] ?? 'the *_API_KEY environment variable'} (a free key from the ${providerType} dashboard works for free-tier models).`
        : '';
      throw new Error(`${providerType} API error ${response.status}: ${errorText}${hint}`);
    }

    // Parser follows the response the gateway actually sent, not only the
    // flag we requested: a gateway/proxy that streams anyway
    // (`text/event-stream`, or a `data:` body with no/wrong content-type)
    // must not be fed to `response.json()`, and a gateway that answers
    // JSON to a streaming request must not be fed to the SSE parser.
    // @anchor:stream-response-sniff
    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    const looksEventStream = contentType.includes('text/event-stream');
    const looksJson = contentType.includes('application/json');

    if (looksEventStream || (effectiveStream && !looksJson)) {
      // Headers arrived — the connection is alive. Idle-timeout and abort are
      // handled inside parseSSEStream so a stalled stream cannot hang either.
      clearTimeout(connectTimer);
      return this.parseSSEStream(response.body!, modelId, connectController, streamIdleMs, thinkingDisabled);
    }

    try {
      const text = await response.text();
      const trimmed = text.trim();
      if (trimmed.startsWith('data:')) {
        // Gateway streamed without saying so — replay the buffered body
        // through the SSE parser. Callers drain a returned generator
        // (CLI.callLLM passes it through; LLMAdapter.callLLM drains it).
        const replay = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          },
        });
        clearTimeout(connectTimer);
        return this.parseSSEStream(replay, modelId, connectController, streamIdleMs, thinkingDisabled);
      }
      clearTimeout(connectTimer);
      return this.convertResponse(JSON.parse(text), modelId);
    } catch (e) {
      // Clearing again after the success path is a no-op; it keeps the
      // abort from firing once control has left this method.
      clearTimeout(connectTimer);
      throw e;
    }
  }

  /**
   * Parse SSE stream from provider
   */
  private async *parseSSEStream(stream: any, modelId: string, abortController?: AbortController, idleTimeoutMs: number = 30000, thinkingDisabled: boolean = false): AsyncGenerator<any> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // Accumulate tool calls across SSE chunks (OpenAI format sends them incrementally)
    const accumulatedToolCalls: Map<number, { id: string; name: string; arguments: string }> = new Map();
    // Shared delta accumulation/finalisation for the main loop, the
    // trailing-buffer flush and the terminal yield. Gateways differ: some omit
    // `index` on continuation fragments, some send `arguments` as a parsed
    // object instead of a JSON string, and a stream can die mid-arguments.
    // The old per-site copies collapsed index-less calls onto slot 0, coerced
    // object arguments to "[object Object]", and threw on partial JSON in the
    // terminal yield — silently losing the calls. (`@anchor:sse-tool-accumulation`)
    let lastToolIndex = -1;
    const indexById = new Map<string, number>();
    const accumulateToolDelta = (tc: any): void => {
      let idx: number;
      if (tc.index !== undefined && tc.index !== null) {
        idx = tc.index;
      } else if (tc.id && indexById.has(tc.id)) {
        idx = indexById.get(tc.id) as number;
      } else if (tc.id) {
        idx = accumulatedToolCalls.size;
      } else {
        idx = lastToolIndex >= 0 ? lastToolIndex : 0;
      }
      lastToolIndex = idx;
      if (tc.id) indexById.set(tc.id, idx);
      const existing = accumulatedToolCalls.get(idx) || { id: '', name: '', arguments: '' };
      if (tc.id) existing.id = tc.id;
      const fnName = tc.function?.name || tc.name;
      if (fnName) existing.name = fnName;
      const rawArgs = tc.function?.arguments ?? tc.arguments;
      if (rawArgs !== undefined && rawArgs !== null) {
        if (typeof rawArgs === 'string') existing.arguments += rawArgs;
        else if (typeof rawArgs === 'object') existing.arguments = JSON.stringify(rawArgs);
      }
      accumulatedToolCalls.set(idx, existing);
    };
    const finalizeToolCalls = (): Array<{ id: string; name: string; arguments: any }> =>
      Array.from(accumulatedToolCalls.entries())
        .sort(([a], [b]) => a - b)
        .map(([_, tc]) => {
          let args: any = {};
          if (tc.arguments) {
            try { args = JSON.parse(tc.arguments); }
            catch { this.log(`[SSE] ${modelId} malformed tool arguments for ${tc.name} — keeping {}`); }
          }
          return { id: tc.id, name: tc.name, arguments: args };
        });
    const IDLE_MS = idleTimeoutMs;

    try {
      while (true) {
        // Idle-timeout guard: a proxy that opens the stream but then stalls
        // (e.g. free-deepseek thinking mode never emitting frames) would
        // otherwise leave reader.read() pending forever.
        let idleTimer: any;
        const idleReject = new Promise<never>((_, reject) => {
          idleTimer = setTimeout(
            () => reject(new Error(`[SSE] ${modelId} stream idle for ${IDLE_MS / 1000}s — aborting`)),
            IDLE_MS
          );
        });
        let readResult: ReadableStreamReadResult<any>;
        try {
          readResult = await Promise.race([reader.read(), idleReject]);
        } finally {
          clearTimeout(idleTimer);
        }
        const { done, value } = readResult;
        if (done) break;
        
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          const trimmedLine = line.trim();
          if (trimmedLine.startsWith('data:')) {
            const data = trimmedLine.slice(5).trim();
            if (data === '[DONE]') continue;
            
            try {
              const chunk = JSON.parse(data);
              const choice = chunk.choices?.[0];
              const text = choice?.delta?.content || '';
              // DeepSeek emits `reasoning_content`; some proxies emit `reasoning`.
              const reasoning =
                thinkingDisabled ? '' : (choice?.delta?.reasoning_content || choice?.delta?.reasoning || '');
              const _d = ((this as any)._sseDiag ?? 0) + 1;
              (this as any)._sseDiag = _d;
              if (_d <= 5) {
                this.log(`[SSE-DIAG] frame#${_d} deltaKeys=${Object.keys(choice?.delta || {}).join(',')} reasoningLen=${reasoning.length}`);
              }
              const finishReason = choice?.finish_reason;
              const isDone = finishReason === 'stop' || finishReason === 'tool_calls';
              if (finishReason === 'length') {
                this.log(`[SSE] ${modelId} response truncated (finish_reason=length) — max_tokens may be too low`);
              }
              
              // Extract tool calls from SSE delta (OpenAI streaming format)
              // Tool calls arrive incrementally: index 0 gets id+name first, then arguments in chunks
              const deltaToolCalls = choice?.delta?.tool_calls;
              if (deltaToolCalls && Array.isArray(deltaToolCalls)) {
                for (const tc of deltaToolCalls) accumulateToolDelta(tc);
              }
              
              // Build final tool calls array when stream is done
              let finalToolCalls: any[] | undefined;
              if (isDone && accumulatedToolCalls.size > 0) {
                finalToolCalls = finalizeToolCalls();
              }
              
              // Server-side (proxy) search citations. Accept the same shapes the
              // provider normalizes (`references`/`citations`) and either a
              // top-level or per-choice placement. (`@anchor:server-side-search`)
              const rawSources = chunk.sources ?? chunk.references ?? chunk.citations
                ?? choice?.sources ?? choice?.references ?? choice?.citations;
              const sources = this.normalizeSearchSources(rawSources);

              yield {
                text,
                reasoning,
                done: isDone,
                toolCalls: finalToolCalls,
                sources: sources.length > 0 ? sources : undefined,
                tokenUsage: chunk.usage ? {
                  prompt: chunk.usage.prompt_tokens,
                  completion: chunk.usage.completion_tokens,
                  total: chunk.usage.total_tokens
                } : undefined
              };
            } catch (e) {
              this.log(`Failed to parse SSE chunk: ${e}`);
            }
          }
        }
      }
      // Flush any remaining buffer after stream ends (last line may lack trailing newline)
      const trimmedBuffer = buffer.trim();
      if (trimmedBuffer.startsWith('data:')) {
        const data = trimmedBuffer.slice(5).trim();
        if (data && data !== '[DONE]') {
          try {
            const chunk = JSON.parse(data);
            const choice = chunk.choices?.[0];
            const text = choice?.delta?.content || '';
            const reasoning = thinkingDisabled ? '' : (choice?.delta?.reasoning_content || choice?.delta?.reasoning || '');
            const finishReason = choice?.finish_reason;
            const isDone = finishReason === 'stop' || finishReason === 'tool_calls';
            if (finishReason === 'length') {
              this.log(`[SSE] ${modelId} response truncated (finish_reason=length) — max_tokens may be too low`);
            }
            const deltaToolCalls = choice?.delta?.tool_calls;
            if (deltaToolCalls && Array.isArray(deltaToolCalls)) {
              for (const tc of deltaToolCalls) accumulateToolDelta(tc);
            }
            let finalToolCalls: any[] | undefined;
            if (isDone && accumulatedToolCalls.size > 0) {
              finalToolCalls = finalizeToolCalls();
            }
            const rawSources = chunk.sources ?? chunk.references ?? chunk.citations
              ?? choice?.sources ?? choice?.references ?? choice?.citations;
            const sources = this.normalizeSearchSources(rawSources);
            yield {
              text, reasoning, done: isDone,
              toolCalls: finalToolCalls,
              sources: sources.length > 0 ? sources : undefined,
              tokenUsage: chunk.usage ? { prompt: chunk.usage.prompt_tokens, completion: chunk.usage.completion_tokens, total: chunk.usage.total_tokens } : undefined
            };
          } catch (e) {
            this.log(`Failed to parse final SSE buffer: ${e}`);
          }
        } else if (data === '[DONE]') {
          // Stream ended with [DONE] — no more content expected
        }
        buffer = '';
      }
    } finally {
      try { await reader.cancel(); } catch { /* already closed */ }
      try { reader.releaseLock(); } catch { /* already released */ }
      try { abortController?.abort(); } catch { /* noop */ }
    }
    
    // Final chunk: emit accumulated tool calls if any
    if (accumulatedToolCalls.size > 0) {
      yield { text: '', done: true, toolCalls: finalizeToolCalls() };
    } else {
      yield { text: '', done: true };
    }
  }

  /**
   * Convert API response to LLMResponse
   */
  private convertResponse(data: any, modelId: string): LLMResponse {
    const msg = data.choices?.[0]?.message || {};
    const content = msg.content || '';
    // Thinking models put the chain-of-thought in reasoning_content. Surface it
    // so a thinking-mode reply is never silently empty.
    const reasoning: string = msg.reasoning_content || msg.reasoning || '';
    const toolCalls = msg.tool_calls?.map((tc: any) => {
      const rawArgs = tc.function?.arguments ?? tc.arguments;
      let args: any = {};
      if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs;
      } else if (typeof rawArgs === 'string' && rawArgs) {
        try { args = JSON.parse(rawArgs); } catch { args = {}; }
      }
      return {
        id: tc.id,
        name: tc.function?.name || tc.name,
        arguments: args
      };
    }) || [];
    
    return {
      content,
      reasoning,
      toolCalls,
      tokenUsage: data.usage ? {
        prompt: data.usage.prompt_tokens,
        completion: data.usage.completion_tokens,
        total: data.usage.total_tokens
      } : undefined
    };
  }

  /**
   * Call LLM through appropriate provider using new provider system
   */
  async callLLM(
    modelId: string,
    messages: LLMMessage[],
    options?: LLMOptions,
    tools?: LLMTool[],
    stream: boolean = false,
    provider?: string
  ): Promise<LLMResponse | AsyncGenerator<LLMChunk>> {
    const startTime = Date.now();
    
    try {
      // Get or create the appropriate provider
      const llmProvider = await this.getProvider(modelId, provider);
      const providerName = llmProvider.getProviderName();
      // A picker entry may name a model profile rather than a wire model, so
      // the request carries the model the chosen profile declares (several
      // profiles can share one wire model on different gateways).
      // (`@anchor:selected-model-routing`)
      const wireModel = provider ? resolveWireModel(provider, modelId) : modelId;

      // The model id here is the one the provider resolves to the wire model
      // (proxies substitute their own); the provider id is the one the agent
      // config actually asked for, so a mis-routed turn is visible in the log.
      // (`@anchor:selected-model-routing`)
      const requested = llmProvider.requestedProvider?.();
      const wireNote = wireModel !== modelId ? ` -> ${wireModel}` : '';
      this.log(`[LLM] ${modelId}${wireNote} | ${providerName}${requested && requested !== providerName ? ` (requested: ${requested})` : ''} | ${messages.length} msg | ${tools?.length || 0} tools | stream=${stream}`);

      // Build prompt string for logging/fallback, but pass structured messages to provider
      const prompt = this.convertMessagesToPrompt(messages);

      // The provider PROFILE decides how tools and search travel. One composer
      // turns those facts plus this turn's tools into the request shape, so no
      // consumer re-derives tool behaviour from a provider name.
      // (`@anchor:tooling-descriptor`) (`@anchor:search-capability`)
      const searchProfile = provider ? getProviderProfile(provider) : undefined;
      // A switch pinned in the model profile / provider settings describes the
      // endpoint, so it outranks the agent's own toggle.
      const pinnedSearch = llmProvider.searchPreference?.();
      const searchRequested = pinnedSearch ?? (options?.search_enabled === true);
      const composed = searchProfile
        ? composeToolRequest(searchProfile, tools, searchRequested, modelId)
        : { bodyTools: tools, promptCatalog: [], nativeChannel: false, searchFlags: { search_enabled: false } };
      // `client` executors run search via the `web_search` tool, not via
      // `search`/`serverTools` request flags, so they don't trigger this
      // "no search executor" warning.
      const executor = searchProfile ? getSearchExecutor(searchProfile) : 'none';
      if (searchRequested && searchProfile && executor !== 'client'
          && composed.searchFlags.serverTools === undefined
          && composed.searchFlags.search === undefined) {
        this.log(`[LLM] search toggle ignored: provider ${provider} declares no search executor`);
      }

      // Call the provider with structured messages (preferred) and flat prompt as fallback
      const result = await llmProvider.callAPI({
        prompt: prompt,
        messages: messages,
        model: wireModel,
        temperature: options?.temperature,
        topP: options?.top_p,
        maxTokens: options?.max_tokens,
        stream: stream,
        thinking_enabled: options?.thinking_enabled,
        thinkingExplicit: options?.thinkingExplicit,
        search_enabled: composed.searchFlags.search_enabled,
        ...(composed.searchFlags.search ? { search: true } : {}),
        ...(composed.searchFlags.serverTools ? { serverTools: composed.searchFlags.serverTools } : {}),
        user: options?.user,
        timeoutSeconds: options?.timeoutSeconds,
        onToken: options?.onToken,
        onReasoning: options?.onReasoning,
        onActivity: options?.onActivity,
        tools: composed.bodyTools
      });

      // Streaming providers (e.g. 3d-llm) return an AsyncGenerator of chunks
      // directly from callAPI. Pass it through untouched — wrapping it via
      // convertProviderResponseToLLMResponse would read .text/.tool_calls off an
      // async iterable (both undefined), producing an empty response and
      // dropping every tool call. The caller owns accumulation/extraction.
      const isStreamGenerator = result && typeof (result as any)[Symbol.asyncIterator] === 'function';
      if (isStreamGenerator) {
        this.log(`[LLM SUCCESS] Streaming generator received in ${Date.now() - startTime}ms`);
        return result as AsyncGenerator<LLMChunk>;
      }

      const elapsed = Date.now() - startTime;
      const rawTextLen = (result as any).text?.length ?? (result as any).content?.length ?? 0;
      const toolCallsLen = (result as any).tool_calls?.length ?? (result as any).toolCalls?.length ?? 0;
      this.log(`[LLM SUCCESS] Completed in ${elapsed}ms | text: ${rawTextLen} chars | tool_calls: ${toolCallsLen}`);
      if (rawTextLen === 0 && toolCallsLen === 0) {
        this.log(`[LLM WARN] Empty response from provider — raw result: ${JSON.stringify(result).substring(0, 200)}`);
      }

      // Convert provider response to expected format
      return this.convertProviderResponseToLLMResponse(result, stream);
      
    } catch (error: any) {
      const elapsed = Date.now() - startTime;
      // Undici surfaces network failures as a bare "fetch failed" TypeError
      // whose root cause (DNS / ECONNRESET / TLS / timeout) lives on
      // `error.cause` — include it so a dead gateway is distinguishable
      // from a reset socket in the log. (`@anchor:fetch-cause-logging`)
      const cause = (error as any)?.cause;
      const causeText = cause
        ? ` (cause: ${[cause.code, cause.message ?? String(cause)].filter(Boolean).join(' ')})`
        : '';
      this.log(`[LLM ERROR] Failed after ${elapsed}ms: ${error.message}${causeText}`);
      
      // Return error response in expected format
      return {
        content: `Error: LLM call failed - ${error.message}${causeText}`,
        toolCalls: []
      };
    }
  }

  private convertMessagesToPrompt(messages: LLMMessage[]): string {
    // Convert message array to single prompt string
    // This is a simplified conversion - may need enhancement based on specific requirements
    return messages.map(msg => {
      if (msg.role === 'system') {
        return `System: ${msg.content}`;
      } else if (msg.role === 'user') {
        return `User: ${msg.content}`;
      } else if (msg.role === 'assistant') {
        return `Assistant: ${msg.content}`;
      } else {
        return `${msg.role}: ${msg.content}`;
      }
    }).join('\n\n');
  }

  private convertProviderResponseToLLMResponse(
    providerResponse: any,
    stream: boolean
  ): LLMResponse | AsyncGenerator<LLMChunk> {
    // Support both old format (content) and new format (text)
    const textContent = providerResponse.text ?? providerResponse.content ?? '';
    const toolCalls = providerResponse.toolCalls ?? providerResponse.tool_calls ?? [];
    // Preserve reasoning from providers that expose it (deepseek-reasoner, thinking models)
    const reasoningContent = providerResponse.reasoning ?? providerResponse.reasoning_content ?? '';
    
    if (stream) {
      return this.createStreamingResponse(
        textContent,
        this.normalizeToolCalls(toolCalls),
        providerResponse.usage,
        reasoningContent
      );
    } else {
      // If providerResponse already has LLMResponse shape (content, toolCalls), return it directly
      const sources = this.normalizeSearchSources(
        providerResponse.sources ?? providerResponse.references ?? providerResponse.citations
      );
      // Server-tool search (`deepseek_web_search`) surfaces its citations on
      // `server_tool_calls[]` / `annotations[]`, not on `sources`. Those blocks
      // must reach the agent loop: it renders the card from them and echoes
      // them back verbatim on the next turn (a read page is restored from
      // `signature`). (`@verify:2026-11-16`)
      const serverToolBlocks = {
        ...(Array.isArray(providerResponse.server_tool_calls) && providerResponse.server_tool_calls.length > 0
          ? { server_tool_calls: providerResponse.server_tool_calls }
          : {}),
        ...(Array.isArray(providerResponse.annotations) && providerResponse.annotations.length > 0
          ? { annotations: providerResponse.annotations }
          : {}),
      };
      if (providerResponse.content !== undefined || providerResponse.toolCalls !== undefined) {
        return {
          content: textContent,
          toolCalls: this.normalizeToolCalls(toolCalls),
          ...(sources.length > 0 ? { sources } : {}),
          ...serverToolBlocks,
          tokenUsage: providerResponse.tokenUsage ?? providerResponse.usage ? {
            prompt: providerResponse.tokenUsage?.prompt ?? providerResponse.usage?.promptTokens ?? 0,
            completion: providerResponse.tokenUsage?.completion ?? providerResponse.usage?.completionTokens ?? 0,
            total: providerResponse.tokenUsage?.total ?? providerResponse.usage?.totalTokens ?? 0
          } : undefined
        };
      }
      
      return {
        content: textContent,
        toolCalls: this.normalizeToolCalls(toolCalls),
        ...(sources.length > 0 ? { sources } : {}),
        ...serverToolBlocks,
        tokenUsage: providerResponse.usage ? {
          prompt: providerResponse.usage.promptTokens || 0,
          completion: providerResponse.usage.completionTokens || 0,
          total: providerResponse.usage.totalTokens || 0
        } : undefined
      };
    }
  }

  /**
   * Normalize provider tool_calls into the flat LLMToolCall shape used downstream.
   * Providers may return either the nested OpenAI shape ({ function: { name, arguments } })
   * or an already-flat shape ({ name, arguments }). Both are handled.
   */
  private normalizeToolCalls(toolCalls: any[] | undefined): LLMToolCall[] {
    if (!toolCalls || toolCalls.length === 0) return [];
    return toolCalls.map((tc: any) => {
      const rawName = tc.function?.name || tc.name || '';
      const rawArgs = tc.function?.arguments ?? tc.arguments;
      const arguments_ = typeof rawArgs === 'string'
        ? (() => { try { return JSON.parse(rawArgs); } catch { return rawArgs as any; } })()
        : (rawArgs || {});
      return {
        id: tc.id || `call_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        name: rawName,
        arguments: arguments_
      };
    });
  }

  /**
   * Normalize server-side search citations into `{ title, url, snippet }`.
   * Accepts the field aliases used by the providers (`references`/`citations`,
   * `link`/`href`, `text`/`content`). Returns [] for anything else, so an
   * unknown payload never breaks the stream. (`@anchor:server-side-search`)
   */
  normalizeSearchSources(raw: any): Array<{ title?: string; url?: string; snippet?: string }> {
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.sources) ? raw.sources : []);
    const out: Array<{ title?: string; url?: string; snippet?: string }> = [];
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const title = r.title || r.name || undefined;
      const url = r.url || r.link || r.href || undefined;
      const snippet = r.snippet || r.text || r.content || undefined;
      if (!url && !title && !snippet) continue;
      out.push({ title, url, snippet });
    }
    return out;
  }

  /**
   * Simulate streaming by yielding chunks of the complete response.
   * Uses sentence boundaries for natural flow. Real SSE streaming from providers
   * should replace this once the LLMProvider interface is extended with streamAPI().
   */
  private async *createStreamingResponse(
    text: string,
    toolCalls: any[],
    usage?: any,
    reasoning?: string
  ): AsyncGenerator<LLMChunk> {
    // Emit reasoning first (before any answer text) so the UI can render a
    // thinking card ahead of the answer, mirroring live SSE behaviour.
    if (reasoning && reasoning.length > 0) {
      yield {text: '', reasoning, done: false};
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    // Split on sentence/clause boundaries for natural chunking
    const chunks = text.split(/(?<=[.!?\n])\s*/);
    for (const chunk of chunks) {
      if (chunk.length > 0) {
        yield {text: chunk, done: false};
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    }
    // Emit tool calls in the final chunk
    const finalChunk: LLMChunk = {text: '', done: true};
    const normalizedToolCalls = this.normalizeToolCalls(toolCalls);
    if (normalizedToolCalls.length > 0) {
      finalChunk.toolCalls = normalizedToolCalls;
    }
    if (usage) {
      finalChunk.tokenUsage = {
        prompt: usage.promptTokens || 0,
        completion: usage.completionTokens || 0,
        total: (usage.promptTokens || 0) + (usage.completionTokens || 0)
      };
    }
    yield finalChunk;
  }


  // === File system methods ===

  /** Read a file from disk, relative to workspace root */
  async readFile(filePath: string): Promise<string> {
    const resolvedPath = path.isAbsolute(filePath) ? filePath : path.join(this.workspaceRoot, filePath);
    return fs.promises.readFile(resolvedPath, 'utf-8');
  }

  /** Write content to a file, creating parent directories as needed */
  async writeFile(filePath: string, content: string): Promise<void> {
    const resolvedPath = path.isAbsolute(filePath) ? filePath : path.join(this.workspaceRoot, filePath);
    await fs.promises.mkdir(path.dirname(resolvedPath), {recursive: true});
    await fs.promises.writeFile(resolvedPath, content, 'utf-8');
  }

  /** Run a shell command and return stdout/stderr */
  async runCommand(command: string): Promise<{stdout: string; stderr: string}> {
    try {
      return await execAsync(command, {cwd: this.workspaceRoot});
    } catch (error: any) {
      return {
        stdout: error.stdout || '',
        stderr: error.stderr || error.message || ''
      };
    }
  }

  // === Other CLI methods ===

  async listFiles(dirPath?: string, recursive?: boolean): Promise<string[]> {
    const searchPath = dirPath ? path.resolve(this.workspaceRoot, dirPath) : this.workspaceRoot;
    const results: string[] = [];
    try {
      const entries = await fs.promises.readdir(searchPath, {withFileTypes: true});
      for (const entry of entries) {
        const fullPath = path.join(searchPath, entry.name);
        const relativePath = path.relative(this.workspaceRoot, fullPath);
        if (entry.isFile()) {
          results.push(relativePath);
        } else if (entry.isDirectory()) {
          // Always show directories with trailing / so model can distinguish
          results.push(relativePath + '/');
          if (recursive) {
            const subResults = await this.listFiles(fullPath, recursive);
            results.push(...subResults);
          }
        }
      }
    } catch {
      // Directory doesn't exist or can't be read
    }
    return results;
  }

  async searchFiles(pattern: string, dirPath?: string): Promise<SearchResult[]> {
    if (!pattern || typeof pattern !== 'string') {
      this.log(`Searching: ${pattern} (invalid pattern, returning empty)`);
      return [];
    }
    this.log(`Searching: ${pattern}`);
    let searchDir = dirPath || this.workspaceRoot || process.cwd();

    // If searchDir points to a file, search in its parent directory instead
    try {
      const stat = await fs.promises.stat(searchDir);
      if (stat.isFile()) {
        const parentDir = path.dirname(searchDir);
        this.log(`Search path is a file, searching parent directory: ${parentDir}`);
        searchDir = parentDir;
      }
    } catch {
      // If stat fails, continue with the original path
    }

    const results: SearchResult[] = [];
    const resultsMap = new Map<string, SearchResult>();
    const regex = new RegExp(pattern, 'i');
    let resultsCapped = false;

    const textExtensions = this.fileExtensions.length > 0
      ? this.fileExtensions
      : this.getDefaultExtensions();

    const extractSnippet = (lines: string[], matchLine: number): string => {
      const start = Math.max(0, matchLine - 2);
      const end = Math.min(lines.length, matchLine + 3);
      return lines.slice(start, end).map((line, i) => {
        const lineNum = start + i + 1;
        const prefix = lineNum === matchLine ? '>>>' : '   ';
        return `${prefix} ${String(lineNum).padStart(4)} | ${line}`;
      }).join('\n');
    };

    const checkCap = (): boolean => {
      if (results.length >= 50) {
        resultsCapped = true;
        return true;
      }
      return false;
    };

    const searchInDir = async (dir: string): Promise<void> => {
      try {
        if (resultsCapped) return;
        const entries = await fs.promises.readdir(dir, {withFileTypes: true});
        for (const entry of entries) {
          if (resultsCapped) return;
          if (entry.isDirectory() && ['build', '.gradle', '.idea', 'node_modules', '.git', 'out', 'bin', 'target', 'dist'].includes(entry.name)) {
            continue;
          }
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            await searchInDir(fullPath);
          } else if (entry.isFile()) {
            if (resultsCapped) return;
            if (regex.test(entry.name)) {
              if (!resultsMap.has(fullPath)) {
                const result: SearchResult = {
                  path: fullPath,
                  matchCount: 1,
                  matches: [{line: 0, text: `File name matches "${pattern}"`, snippet: ''}],
                  matchedByName: true
                };
                resultsMap.set(fullPath, result);
                results.push(result);
                checkCap();
              }
            } else {
              const ext = path.extname(entry.name).toLowerCase();
              if (textExtensions.includes(ext)) {
                try {
                  const content = await fs.promises.readFile(fullPath, 'utf8');
                  const lines = content.split('\n');
                  const matches: SearchMatch[] = [];

                  for (let i = 0; i < lines.length; i++) {
                    if (regex.test(lines[i])) {
                      matches.push({
                        line: i + 1,
                        text: lines[i].trim().substring(0, 120),
                        snippet: extractSnippet(lines, i + 1)
                      });
                    }
                  }

                  if (matches.length > 0) {
                    if (!resultsMap.has(fullPath)) {
                      results.push({
                        path: fullPath,
                        matchCount: matches.length,
                        matches,
                        matchedByName: false
                      });
                      resultsMap.set(fullPath, results[results.length - 1]);
                      checkCap();
                    }
                  }
                } catch {
                  // Skip files that can't be read (binary, permissions, etc.)
                }
              }
            }
          }
        }
      } catch {
        // Directory doesn't exist or can't be read
      }
    };

    await searchInDir(searchDir);
    return results;
  }

  async runDiscovery(): Promise<DiscoveryResult> {
    this.log('Running discovery...');
    try {
      const rootDir = this.workspaceRoot || process.cwd();
      const entries = await fs.promises.readdir(rootDir, {withFileTypes: true});

      const directories = entries.filter(e => e.isDirectory()).map(e => e.name);
      const components: ComponentInfo[] = directories.map(dir => ({
        name: dir,
        type: 'module',
        path: path.join(rootDir, dir),
        layer: this.inferLayer(dir),
        dependencies: []
      }));

      const violations = await this.analyzeViolations(components);

      return {
        projectName: path.basename(rootDir),
        version: '1.0.0',
        components,
        relationships: [],
        layers: [],
        violations
      };
    } catch (error: any) {
      this.log(`Discovery failed: ${error.message}`);
      return {
        projectName: 'unknown',
        version: '0.0.0',
        components: [],
        relationships: [],
        layers: [],
        violations: []
      };
    }
  }

  async analyzeViolations(components?: ComponentInfo[]): Promise<Violation[]> {
    const violations: Violation[] = [];
    const comps = components || (await this.runDiscovery()).components;

    for (const component of comps) {
      if (component.layer === 'VISION' && component.dependencies?.some(d => d.includes('Logic'))) {
        violations.push({
          type: 'LAYER_VIOLATION',
          message: `Vision component '${component.name}' should not depend on Logic layer`,
          severity: 'warning',
          component: component.name,
          layer: component.layer,
          source: component.name,
          target: 'Logic',
          rule: 'LayerDependency'
        });
      }
    }

    return violations;
  }

  private inferLayer(dirName: string): string {
    const lower = dirName.toLowerCase();
    if (lower.includes('vision') || lower.includes('ui') || lower.includes('view')) return 'VISION';
    if (lower.includes('struct') || lower.includes('model') || lower.includes('entity')) return 'STRUCTURE';
    if (lower.includes('logic') || lower.includes('service') || lower.includes('business')) return 'LOGIC';
    if (lower.includes('flow') || lower.includes('control') || lower.includes('router')) return 'FLOW';
    return 'CODE';
  }

  async readSourceFile(filePath: string): Promise<any> {
    const resolvedPath = path.isAbsolute(filePath) ? filePath : path.join(this.workspaceRoot, filePath);
    try {
      const stat = await fs.promises.stat(resolvedPath);
      const content = await fs.promises.readFile(resolvedPath, 'utf-8');
      const ext = path.extname(resolvedPath);
      return {
        path: path.relative(this.workspaceRoot, resolvedPath),
        filePath: resolvedPath,
        name: path.basename(resolvedPath),
        language: ext.replace('.', ''),
        content,
        size: stat.size,
        lines: content.split('\n').length,
        imports: [],
        classes: [],
        functions: []
      };
    } catch {
      return null;
    }
  }

  async listTemplates(): Promise<TemplateInfo[]> {
    return [];
  }

  async createProject(templateName: string, targetDir: string, variables: Record<string, string>): Promise<boolean> {
    return false;
  }

  async listDirectories(dirPath?: string): Promise<string[]> {
    const searchPath = dirPath ? path.resolve(this.workspaceRoot, dirPath) : this.workspaceRoot;
    const results: string[] = [];
    try {
      const entries = await fs.promises.readdir(searchPath, {withFileTypes: true});
      for (const entry of entries) {
        if (entry.isDirectory()) {
          results.push(path.relative(this.workspaceRoot, path.join(searchPath, entry.name)));
        }
      }
    } catch {
      // Directory doesn't exist or can't be read
    }
    return results;
  }

  async getContext(filePath: string): Promise<FileContext | null> {
    this.log(`Getting context: ${filePath}`);
    try {
      const resolvedPath = path.isAbsolute(filePath) ? filePath : path.join(this.workspaceRoot, filePath);
      const content = await fs.promises.readFile(resolvedPath, 'utf8');
      const lines = content.split('\n');
      const imports = content.match(/import.*from.*['"].*['"]/g) || [];
      const classes = content.match(/(class|interface|type)\s+\w+/g) || [];
      const functions = content.match(/(function|const|let|var)\s+\w+\s*=\s*\(.*\)/g) || [];

      return {
        path: resolvedPath,
        filePath: resolvedPath,
        name: path.basename(resolvedPath),
        language: path.extname(resolvedPath).slice(1),
        content,
        size: content.length,
        lines: lines.length,
        imports,
        classes,
        functions,
        component: path.basename(path.dirname(resolvedPath)),
        layer: this.inferLayer(path.basename(path.dirname(resolvedPath)))
      };
    } catch (error: any) {
      this.log(`Error getting context: ${error.message}`);
      return null;
    }
  }
}
