/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider Prompt Settings
 *
 * Manages provider‑specific prompt configurations stored in VS Code settings.
 * Users can customize prompts per provider via Settings UI or settings.json.
 */

import * as vscode from 'vscode';

export interface ProviderPromptSettingsData {
  /** Base system prompt template */
  baseTemplate: string;
  /** Tool calling format instructions */
  toolCallingFormat: string;
  /** Additional behavioral rules (array of strings) */
  behavioralRules: string[];
  /** Provider‑specific constraints (array of strings) */
  constraints: string[];
}

export interface AllProviderPromptSettings {
  [providerId: string]: ProviderPromptSettingsData;
}

/**
 * Default provider prompt configurations – minimal placeholders.
 * Real defaults can be edited by the user via the Settings UI.
 */
export const DEFAULT_PROVIDER_PROMPTS: AllProviderPromptSettings = {
  '3dllm': {
    baseTemplate: '',
    toolCallingFormat: '',
    behavioralRules: [],
    constraints: [],
  },
  'ollama': {
    baseTemplate: '',
    toolCallingFormat: '',
    behavioralRules: [],
    constraints: [],
  },
  'free-deepseek': {
    baseTemplate: '',
    toolCallingFormat: '',
    behavioralRules: [],
    constraints: [],
  },
  'inception': {
    baseTemplate: '',
    toolCallingFormat: '',
    behavioralRules: [],
    constraints: [],
  },
  'mistral': {
    baseTemplate: '',
    toolCallingFormat: '',
    behavioralRules: [],
    constraints: [],
  },
};

/**
 * Manager for provider prompt settings.
 */
export class ProviderPromptSettingsManager {
  private static readonly SETTINGS_KEY = 'i2vision.providers';
  private context: vscode.ExtensionContext;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  /** Get all provider prompt settings, merged with defaults. */
  getAllProviderSettings(): AllProviderPromptSettings {
    const config = vscode.workspace.getConfiguration();
    const providers = config.get<AllProviderPromptSettings>(ProviderPromptSettingsManager.SETTINGS_KEY, {});
    const result: AllProviderPromptSettings = {};
    // Start with defaults
    for (const providerId of Object.keys(DEFAULT_PROVIDER_PROMPTS)) {
      result[providerId] = providers[providerId] || DEFAULT_PROVIDER_PROMPTS[providerId];
    }
    // Include any custom providers defined only in settings
    for (const [providerId, settings] of Object.entries(providers)) {
      if (!result[providerId]) {
        result[providerId] = settings;
      }
    }
    return result;
  }

  /** Get prompt settings for a specific provider. */
  getProviderSettings(providerId: string): ProviderPromptSettingsData {
    const allSettings = this.getAllProviderSettings();
    return allSettings[providerId] || DEFAULT_PROVIDER_PROMPTS[providerId];
  }

  /** Update settings for a specific provider. */
  async updateProviderSettings(providerId: string, settings: ProviderPromptSettingsData): Promise<void> {
    const config = vscode.workspace.getConfiguration();
    const allProviders = config.get<AllProviderPromptSettings>(ProviderPromptSettingsManager.SETTINGS_KEY, {});
    allProviders[providerId] = settings;
    await config.update(ProviderPromptSettingsManager.SETTINGS_KEY, allProviders, vscode.ConfigurationTarget.Workspace);
  }

  /** Reset a provider's settings to defaults. */
  async resetProviderSettings(providerId: string): Promise<void> {
    const config = vscode.workspace.getConfiguration();
    const allProviders = config.get<AllProviderPromptSettings>(ProviderPromptSettingsManager.SETTINGS_KEY, {});
    delete allProviders[providerId];
    await config.update(ProviderPromptSettingsManager.SETTINGS_KEY, allProviders, vscode.ConfigurationTarget.Workspace);
  }

  /** Reset all provider settings to defaults. */
  async resetAllProviderSettings(): Promise<void> {
    const config = vscode.workspace.getConfiguration();
    await config.update(ProviderPromptSettingsManager.SETTINGS_KEY, undefined, vscode.ConfigurationTarget.Workspace);
  }
}
