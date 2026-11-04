/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import * as vscode from 'vscode';
import { ModelConfig } from '../configuration/modelConfig';
import { LLMProvider } from '../types/provider-types';
import { getProviderProfile } from './ProviderProfile';
import { ErrorHandler } from '../core/ErrorHandler';
import { AgentSettingsManager } from '../agent/AgentSettings';
import { OllamaProvider } from './ollama/OllamaProvider';
import { MistralProvider } from './mistral/MistralProvider';
import { DeepSeekProvider } from './deepseek/DeepSeekProvider';
import { ThreeDLlmProvider } from './3dllm/ThreeDLlmProvider';
import { FreeDeepSeekProvider, FREE_DEEPSEEK_REAL_MODEL } from './3dllm/FreeDeepSeekProvider';
import { InceptionProvider } from './inception/InceptionProvider';

export class ProviderFactory {
  private outputChannel?: vscode.OutputChannel;
  private errorHandler: ErrorHandler;

  constructor(outputChannel?: vscode.OutputChannel) {
    this.outputChannel = outputChannel;
    this.errorHandler = new ErrorHandler();
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[ProviderFactory] ${message}`);
    }
  }

  /**
   * Resolve the proxy base URL from the model's own options first, then from
   * the provider profile — never from a hardcoded literal. Returns an empty
   * string when unconfigured; callers must surface a clear "set baseUrl" error.
   */
  private resolveBaseUrl(model: ModelConfig, profileId: string): string {
    const fromModel = (model.options?.baseUrl as string) || (model.options?.baseURL as string);
    if (fromModel) return fromModel;
    const profile = getProviderProfile(profileId) as any;
    const fromProfile = (profile?.baseUrl as string) || '';
    if (fromProfile) return fromProfile;
    // Fix C (MVVM alignment): proxy-backed providers fall back to the single
    // `proxy.baseUrl` setting that the UI writes, so the footer Proxy field is
    // the one source of truth for both 3dllm and free-deepseek.
    if (profileId === '3dllm' || profileId === '3d-llm' || profileId === 'free-deepseek') {
      try {
        const ext = vscode.extensions.getExtension('i2vision') as any;
        const settings = AgentSettingsManager.getInstance(ext?.extensionContext).getSettings();
        return (settings?.proxy?.baseUrl as string) || '';
      } catch { /* settings unavailable — fall through to empty */ }
    }
    return '';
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
        // Official DeepSeek API (non-proxy).
        const baseUrl = this.resolveBaseUrl(model, 'deepseek');
        return new DeepSeekProvider(baseUrl, model.id, this.errorHandler, this.outputChannel);
      }

      case 'free-deepseek': {
        const baseUrl = this.resolveBaseUrl(model, 'free-deepseek');
        if (!baseUrl) {
          throw new Error(
            'free-deepseek: base URL is not configured. Set ' +
            '`vscodeAgent.models[].options.baseUrl` (or the provider profile baseUrl) ' +
            'to your FreeDeepseekAPI / WebDeepSeek proxy endpoint.'
          );
        }
        const defaultModel =
          (model.options?.defaultModel as string) ||
          getProviderProfile('free-deepseek').defaultModel ||
          FREE_DEEPSEEK_REAL_MODEL;
        const provider = new FreeDeepSeekProvider(
          baseUrl,
          defaultModel,
          this.errorHandler,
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

      default:
        throw new Error(
          `ProviderFactory: unknown provider "${providerId}" for model "${model.id}". ` +
          `Expected one of: ollama, mistral, deepseek, free-deepseek, 3dllm.`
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
