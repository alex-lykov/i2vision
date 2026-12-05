/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import * as vscode from 'vscode';
import { ModelConfig } from '../configuration/modelConfig';
import { LLMProvider } from '../types/provider-types';
import { getProviderProfile, PROVIDER_PROFILES } from './ProviderProfile';
import { ErrorHandler } from '../core/ErrorHandler';
import { AgentSettingsManager } from '../agent/AgentSettings';
import { OllamaProvider } from './ollama/OllamaProvider';
import { MistralProvider } from './mistral/MistralProvider';
import { DeepSeekProvider } from './deepseek/DeepSeekProvider';
import { DEEPSEEK_DEFAULT_MODEL, DEEPSEEK_DEFAULT_BASE_URL } from './deepseek/DeepSeekModels';
import { ThreeDLlmProvider } from './3dllm/ThreeDLlmProvider';
import { FreeDeepSeekProvider, FREE_DEEPSEEK_REAL_MODEL } from './3dllm/FreeDeepSeekProvider';
import { ProviderRegistry } from './registry/ProviderRegistry';
import { InceptionProvider } from './inception/InceptionProvider';
import { OpenAIProvider } from './openai/OpenAIProvider';

export class ProviderFactory {
  private outputChannel?: vscode.OutputChannel;
  private errorHandler: ErrorHandler;
  private providerRegistry: ProviderRegistry | null = null;

  constructor(outputChannel?: vscode.OutputChannel) {
    this.outputChannel = outputChannel;
    this.errorHandler = new ErrorHandler();
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[ProviderFactory] ${message}`);
    }
  }

  /** Lazily resolve and initialize the ProviderRegistry using VS Code context. */
  private getProviderRegistry(): ProviderRegistry | null {
    if (this.providerRegistry !== null) return this.providerRegistry;
    try {
      const ext = vscode.extensions.getExtension('i2vision');
      const extensionPath = ext?.extensionPath;
      const projectRoot =
        vscode.workspace?.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
      if (!extensionPath) return null;
      const registry = new ProviderRegistry(extensionPath, projectRoot);
      this.providerRegistry = registry;
      void registry.initialize(); // fire-and-forget; get() handles not-yet-loaded
      return registry;
    } catch {
      return null;
    }
  }

  /**
   * Resolve a provider API key from the agent settings, falling back to the
   * conventional environment variable (`DEEPSEEK_API_KEY`, ...). Same rule as
   * the base URL: nothing is hardcoded into the provider. (`@anchor:provider-config-resolution`)
   * // @task:T37 — consolidate with CLI path; read from providers.<id> block instead of scattered sources
   */
  private resolveApiKey(providerId: string): string {
    const envName = providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_API_KEY';
    const fromEnv = process.env[envName];
    if (fromEnv) return fromEnv;
    try {
      const ext = vscode.extensions.getExtension('i2vision') as any;
      const settings = AgentSettingsManager.getInstance(ext?.extensionContext).getSettings();
      // Check new structure first: providers.<id>.authentication.apiKey
      const fromNewStructure = (settings as any)?.providers?.[providerId]?.authentication?.apiKey as string | undefined;
      if (fromNewStructure) return fromNewStructure;
      // Fallback to old structure: <id>.apiKey
      const fromOldStructure = (settings as any)?.[providerId]?.apiKey as string | undefined;
      if (fromOldStructure) return fromOldStructure;
    } catch { /* settings unavailable — caller surfaces a clear error */ }
    return '';
  }

  /**
   * Base URL for a profile, in order: the model's own options, the settings
   * file (`providers.<id>.url.baseUrl`), the profile default, and finally the
   * proxy URL for proxy-backed providers. (`@anchor:provider-config-resolution`)
   */
  private resolveBaseUrl(model: ModelConfig, profileId: string): string {
    return this.resolveBaseUrlSetting(model, profileId) || this.proxyFallbackUrl(profileId);
  }

  private resolveBaseUrlSetting(model: ModelConfig, profileId: string): string {
    const fromModel = (model.options?.baseUrl as string) || (model.options?.baseURL as string);
    if (fromModel) return fromModel;
    // Provider sections in agent settings (written by the settings UI) are the
    // next source of truth, e.g. `deepseek.baseUrl`. (`@anchor:provider-config-resolution`)
    // @task:T37 — consolidate with CLI path; remove legacy fallback chains
    try {
      const ext = vscode.extensions.getExtension('i2vision') as any;
      const settings = AgentSettingsManager.getInstance(ext?.extensionContext).getSettings();
      // Check new structure first: providers.<id>.url.baseUrl
      const fromNewStructure = (settings as any)?.providers?.[profileId]?.url?.baseUrl as string | undefined;
      if (fromNewStructure) return fromNewStructure;
      // Fallback to old structure: <id>.baseUrl or provider.<id>.baseUrl
      const fromOldStructure = ((settings as any)?.[profileId]?.baseUrl as string) || 
                              ((settings as any)?.provider?.[profileId]?.baseUrl as string) || '';
      if (fromOldStructure) return fromOldStructure;
    } catch { /* settings unavailable — fall through */ }
    const profile = getProviderProfile(profileId) as any;
    const fromProfile = (profile?.baseUrl as string) || '';
    if (fromProfile) return fromProfile;
    // Fix C (MVVM alignment): proxy-backed providers fall back to the single
    // `proxy.baseUrl` setting that the UI writes, so the footer Proxy field is
    // the one source of truth for both 3dllm and free-deepseek.
    return '';
  }

  /** The proxy URL a proxy-backed profile falls back to, or `''`. */
  private proxyFallbackUrl(profileId: string): string {
    // Fix C (MVVM alignment): proxy-backed providers fall back to the single
    // `proxy.baseUrl` setting that the UI writes, so the footer Proxy field is
    // the one source of truth for both 3dllm and free-deepseek.
    if (profileId !== '3dllm' && profileId !== '3d-llm' && profileId !== 'free-deepseek') {
      return '';
    }
    try {
      const ext = vscode.extensions.getExtension('i2vision') as any;
      const settings = AgentSettingsManager.getInstance(ext?.extensionContext).getSettings();
      return (settings?.proxy?.baseUrl as string) || '';
    } catch {
      return '';
    }
  }

  /**
   * Resolve a per-provider setting from AgentSettings, with fallback chain:
   * 1. Model options (VS Code settings: vscodeAgent.models[].options)
   * 2. Agent settings (i2-vision-settings.json: providers.<provider>.<category>.<key>)
   * 3. Provider profile defaults
   *
   * `model.options` is spread into the ModelConfig by `CLI` (including
   * `defaultModel`), so it is consulted for every key; only a `defaultModel`
   * that merely repeats `model.id` is ignored — that value carries the model
   * id, not a setting. (`@anchor:provider-config-resolution`)
   */
  private resolveProviderSetting<T>(
    model: ModelConfig,
    providerId: string,
    category: string,
    key: string,
    defaultValue?: T
  ): T | undefined {
    // First try model options
    const fromModelOptions = model.options?.[key] as T | undefined;
    const isIdEcho = key === 'defaultModel' && fromModelOptions === (model.id as any);
    if (fromModelOptions !== undefined && !isIdEcho) return fromModelOptions;

    // Then try agent settings with full path: providers.<provider>.<category>.<key>
    try {
      const ext = vscode.extensions.getExtension('i2vision') as any;
      const settings = AgentSettingsManager.getInstance(ext?.extensionContext).getSettings();
      const fromSettings = (settings as any)?.providers?.[providerId]?.[category]?.[key] as T | undefined;
      if (fromSettings !== undefined) return fromSettings;
    } catch { /* settings unavailable */ }

    // Finally fall back to default
    return defaultValue;
  }

  /**
   * Create a provider instance based on model configuration.
   *
   * Provider identity comes from ModelConfig.provider (the single source of
   * truth in the `vscodeAgent` settings section). Nothing is hardcoded: the
   * base URL and default model are read from the model options / profile.
   */
  createProvider(model: ModelConfig): LLMProvider {
    const providerId = (model.provider || '').trim();
    this.log(`Creating provider for ${providerId}/${model.id}`);

    switch (providerId) {
      case 'ollama': {
        const baseUrl = this.resolveBaseUrl(model, 'ollama') || 'http://127.0.0.1:11434';
        return new OllamaProvider(baseUrl, model.id, this.errorHandler);
      }

      case 'mistral': {
        const baseUrl = this.resolveBaseUrl(model, 'mistral');
        return new MistralProvider(baseUrl, model.id, this.errorHandler);
      }

      case 'deepseek': {
        // Official DeepSeek API (non-proxy). The API key is required and is
        // resolved from the model options first, then the `deepseek.apiKey`
        // setting (a `{{apiKey}}` placeholder is substituted by the loader).
        // The official model defaults to deepseek-flash. (`@anchor:deepseek-official-routing`)
        const baseUrl = this.resolveBaseUrl(model, 'deepseek') || DEEPSEEK_DEFAULT_BASE_URL;
        const apiKey =
          (model.options?.apiKey as string) ||
          this.resolveApiKey('deepseek');
        const defaultModel =
          (model.options?.defaultModel as string) ||
          model.id ||
          getProviderProfile('deepseek').defaultModel ||
          DEEPSEEK_DEFAULT_MODEL;
        const provider = new DeepSeekProvider(
          apiKey,
          baseUrl,
          this.errorHandler,
          this.outputChannel,
          defaultModel,
        );
        provider.validateConfiguration();
        return provider;
      }

      case 'free-deepseek': {
        const registry = this.getProviderRegistry();
        const config = registry?.get('free-deepseek');

        // Resolve base URL: registry config > model options > settings > profile > error
        const baseUrl =
          config?.baseUrl ||
          this.resolveBaseUrl(model, 'free-deepseek');
        if (!baseUrl) {
          throw new Error(
            'free-deepseek: base URL is not configured. Set ' +
            '`vscodeAgent.models[].options.baseUrl` (or the provider profile baseUrl) ' +
            'to your FreeDeepseekAPI / WebDeepSeek proxy endpoint.'
          );
        }

        // Resolve default model: registry config > model options > profile > constant
        const defaultModel =
          config?.defaultModel ||
          (model.options?.defaultModel as string) ||
          getProviderProfile('free-deepseek').defaultModel ||
          FREE_DEEPSEEK_REAL_MODEL;

        // Resolve retry: registry config > hardcoded fail-fast (maxAttempts: 1)
        const maxAttempts = config?.retry.attempts !== undefined
          ? config.retry.attempts + 1 // registry stores attempts=0 as "one try", ErrorHandler uses maxAttempts
          : 1;
        const fdErrorHandler = new ErrorHandler({ maxAttempts });

        const provider = new FreeDeepSeekProvider(
          baseUrl,
          defaultModel,
          fdErrorHandler,
          this.outputChannel,
        );
        provider.validateConfiguration();
        return provider;
      }

      case '3dllm':
      case '3d-llm': {
        const baseUrl = this.resolveBaseUrl(model, '3dllm');
        if (!baseUrl) {
          throw new Error(
            '3dllm: base URL is not configured. Set ' +
            '`vscodeAgent.models[].options.baseUrl` (or the provider profile baseUrl).'
          );
        }
        const defaultModel =
          model.id || getProviderProfile('3dllm').defaultModel;
        const provider = new ThreeDLlmProvider(
          baseUrl,
          defaultModel,
          this.errorHandler,
          this.outputChannel,
        );
        provider.validateConfiguration();
        return provider;
      }
      case 'inception': {
        const baseUrl = this.resolveBaseUrl(model, 'inception');
        if (!baseUrl) {
          throw new Error(
            'Inception: base URL is not configured. Set ' +
            '`vscodeAgent.models[].options.baseUrl` (or the provider profile baseUrl).'
          );
        }
        const defaultModel = model.id || getProviderProfile('inception').defaultModel;
        const provider = new InceptionProvider(
          baseUrl,
          this.errorHandler,
          this.outputChannel,
        );
        provider.validateConfiguration();
        return provider;
      }

      case 'openai': {
        // The gateway the selected model profile declared is the endpoint the
        // turn must reach; the provider-wide settings are only a fallback.
        // (`@anchor:provider-config-resolution`)
        const baseUrl =
          this.resolveBaseUrlSetting(model, 'openai') ||
          this.resolveProviderSetting<string>(model, 'openai', 'url', 'baseUrl') ||
          'https://api.openai.com';
        const apiKey =
          this.resolveProviderSetting<string>(model, 'openai', 'authentication', 'apiKey') ||
          this.resolveApiKey('openai');
        const defaultModel =
          this.resolveProviderSetting<string>(model, 'openai', 'model', 'model') ||
          (model.options?.defaultModel as string) ||
          model.id ||
          getProviderProfile('openai').defaultModel;
        const provider = new OpenAIProvider(
          baseUrl,
          apiKey,
          defaultModel,
          this.errorHandler,
          this.outputChannel,
          // Request shape pinned by the selected model profile (or the
          // provider-wide switches) — see `CLI.createProviderFromConfig`.
          //
          {
            stream: (model as any).stream ?? model.options?.stream as boolean | undefined,
            thinkingEnabled: model.options?.thinkingEnabled as boolean | undefined,
            maxOutputTokens: model.options?.maxOutputTokens as number | undefined,
            searchEnabled: model.options?.searchEnabled as boolean | undefined,
            reasoningEffort: model.options?.reasoningEffort as string | undefined,
            vision: model.options?.vision as boolean | undefined,
          },
        );
        provider.validateConfiguration();
        return provider;
      }

      case 'atria': {
        const registry = this.getProviderRegistry();
        const config = registry?.get('atria');
        // @task:T37 — atria is `kind: openai-compatible`; this dedicated case should collapse into the openai path driven by registry config

        // Resolve base URL: registry config > settings > profile > default
        const baseUrl =
          config?.baseUrl ||
          this.resolveBaseUrlSetting(model, 'atria') ||
          this.resolveProviderSetting<string>(model, 'atria', 'url', 'baseUrl') ||
          getProviderProfile('atria').baseUrl ||
          'https://discovery-api.intern-ai.org.cn/v1';

        // Resolve apiKey: registry config auth (currently not carried over; falls back to settings)
        const apiKey =
          this.resolveProviderSetting<string>(model, 'atria', 'authentication', 'apiKey') ||
          this.resolveApiKey('atria');

        // Resolve default model: registry config > settings > profile > defaults
        const defaultModel =
          config?.defaultModel ||
          this.resolveProviderSetting<string>(model, 'atria', 'model', 'model') ||
          (model.options?.defaultModel as string) ||
          model.id ||
          getProviderProfile('atria').defaultModel;

        // Resolve retry: registry config attempts > default 3
        const maxAttempts = config?.retry?.attempts !== undefined
          ? config.retry.attempts + 1
          : 3;

        const fdErrorHandler = new ErrorHandler({ maxAttempts });

        const provider = new OpenAIProvider(
          baseUrl,
          apiKey,
          defaultModel,
          fdErrorHandler,
          this.outputChannel,
          {
            stream: (model as any).stream ?? model.options?.stream as boolean | undefined,
            thinkingEnabled: model.options?.thinkingEnabled as boolean | undefined,
            maxOutputTokens: model.options?.maxOutputTokens as number | undefined,
            searchEnabled: model.options?.searchEnabled as boolean | undefined,
            reasoningEffort: model.options?.reasoningEffort as string | undefined,
            vision: false,
          },
        );
        provider.validateConfiguration();
        return provider;
      }

      default:
        throw new Error(
          `ProviderFactory: unknown provider "${providerId}" for model "${model.id}". ` +
          `Expected one of: ${Object.keys(PROVIDER_PROFILES).join(', ')}.`
        );
    }
  }

  /**
   * Resolve provider profile by model ID or provider name.
   */
  resolveProfile(modelIdOrProvider: string) {
    const profile = getProviderProfile(modelIdOrProvider);
    this.log(`Resolved profile for ${modelIdOrProvider}: ${profile.id}`);
    return profile;
  }
}
