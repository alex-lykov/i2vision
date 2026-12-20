/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// Built-in setting descriptors for MVVM settings UI
// Each descriptor describes a config UI section

import {SettingDescriptor} from '../model/SettingDescriptor';
import {PROVIDER_PROFILES, ProviderId, getSearchBackend} from '../../../providers/ProviderProfile';

/**
 * Rate-limiting defaults. They live under `<provider>.rateLimit.*` in
 * `.vscode/i2-vision-settings.json`; `AgentSettings.rateLimit` carries one
 * profile per provider.
 */
export const RATE_LIMIT_DEFAULTS = {
  delayMs: 3000,
  maxCallsBeforePause: 10,
  pauseMs: 10000,
  maxRetries: 2,
  backoffStep: 0.5,
  maxBackoff: 3.0,
};

interface RateLimitDescriptorOptions {
  label: string;
  description: string;
  type: 'number' | 'range';
  min: number;
  max: number;
  step?: number;
}

const RATE_LIMIT_DESCRIPTORS: RateLimitDescriptorOptions[] = [
  {
    label: 'LLM Call Delay (ms)',
    description: 'Minimum delay between consecutive LLM calls to prevent rate limiting (0 to disable)',
    type: 'number', min: 0, max: 30000, step: 500,
  },
  {
    label: 'Max Calls Before Pause',
    description: 'Max LLM calls before inserting a longer pause (0 = no pause)',
    type: 'number', min: 0, max: 100,
  },
  {
    label: 'Pause Duration (ms)',
    description: 'Pause duration when max calls before pause is reached',
    type: 'number', min: 1000, max: 120000, step: 1000,
  },
  {
    label: 'Max Retries on 502',
    description: 'Max retries on 502/429 rate-limit errors before stopping the agent',
    type: 'number', min: 0, max: 10,
  },
  {
    label: 'Backoff Step',
    description: 'Multiplier increase per rate-limit error (0.5 = +50% per error)',
    type: 'number', min: 0.1, max: 2.0, step: 0.1,
  },
  {
    label: 'Max Backoff Multiplier',
    description: 'Maximum backoff multiplier cap',
    type: 'number', min: 1.0, max: 10.0, step: 0.5,
  },
];

/**
 * Provider-scoped (Models + Rate Limiting) descriptors, one set per provider.
 * Keeping the provider's options on the provider node is what makes
 * `Providers → <provider>` self-contained.
 */
const PROVIDER_SCOPED_SETTING_DESCRIPTORS: SettingDescriptor[] = Object.keys(PROVIDER_PROFILES)
  .flatMap((provider) => {
    const profile = PROVIDER_PROFILES[provider as ProviderId];
    const factory: SettingDescriptor[] = [];

    // API Key (only for providers that require auth)
    if (profile.transport.authRequired) {
      factory.push({
        key: `providers.${provider}.authentication.apiKey`,
        section: 'Providers',
        label: 'API Key',
        provider,
        category: 'Authentication',
        description: `API key for ${provider} (or set ${provider.toUpperCase()}_API_KEY environment variable)`,
        type: 'string',
        defaultValue: '',
        ui: { order: 0, placeholder: 'Enter your API key' },
      });
    }

    // Base URL (editable for all providers)
    factory.push({
      key: `providers.${provider}.url.baseUrl`,
      section: 'Providers',
      label: 'Base URL',
      provider,
      category: 'URL',
      description: `Base URL for ${provider} API`,
      type: 'string',
      defaultValue: profile.baseUrl ?? '',
      ui: { order: 1, placeholder: 'https://...' },
    });

    factory.push(
      {
        key: `providers.${provider}.model.model`,
        section: 'Providers',
        label: 'Model',
        provider,
        category: 'Model',
        description: `Model id sent to this provider`,
        type: 'enum',
        defaultValue: profile.defaultModel,
        enumValues: !profile.models?.length
          ? undefined
          : profile.models.map((model) => ({ value: model, label: model })),
        ui: { order: 2, placeholder: profile.defaultModel },
      },
      {
        key: `providers.${provider}.modelProfiles`,
        section: 'Providers',
        label: 'Model Profiles (JSON)',
        provider,
        category: 'Model',
        description: `Configured model profiles for ${provider}. Edit directly in .vscode/i2-vision-settings.json under providers.${provider}.modelProfiles`,
        type: 'string',
        defaultValue: '[]',
        ui: { 
          order: 3,
          placeholder: '[{"id": "...", "name": "...", "model": "...", ...}]'
        }
      },
      {
        key: `providers.${provider}.model.temperature`,
        section: 'Providers',
        label: 'Temperature',
        provider,
        category: 'Model',
        description: 'Sampling temperature (0-2)',
        type: 'number',
        defaultValue: profile.modelDefaults.temperature,
        min: 0,
        max: 2,
        step: 0.1,
        ui: { order: 4 },
      },
      {
        key: `providers.${provider}.model.contextLength`,
        section: 'Providers',
        label: 'Context Length',
        provider,
        category: 'Model',
        description: 'Maximum context window size',
        type: 'number',
        defaultValue: profile.maxContextLength,
        min: 1024,
        max: 131072,
        ui: { order: 4 },
      },
      {
        key: `providers.${provider}.model.thinkingEnabled`,
        section: 'Providers',
        label: 'Enable Thinking',
        provider,
        category: 'Model',
        description: profile.supportsThinking
          ? 'Enable model thinking/reasoning'
          : 'This provider ignores a thinking request option',
        type: 'boolean',
        defaultValue: false,
        ui: { order: 5 },
      },
      // The three request-shape switches. A provider that fronts several
      // backends (e.g. `openai` over the official API and an OpenAI-compatible
      // gateway) declares what it honours in its profile; the switch then stops
      // being a silently dropped option and reaches the request body.
      //
      {
        key: `providers.${provider}.model.searchEnabled`,
        section: 'Providers',
        label: 'Enable Web Search',
        provider,
        category: 'Model',
        description: getSearchBackend(profile) !== 'none'
          ? 'Ask this provider to run a web search for the turn'
          : 'No web-search backend for this provider; the switch is ignored',
        type: 'boolean',
        defaultValue: false,
        ui: { order: 6 },
      },
      {
        key: `providers.${provider}.model.stream`,
        section: 'Providers',
        label: 'Enable Streaming',
        provider,
        category: 'Model',
        description: profile.transport.streaming
          ? 'Stream the response token by token instead of waiting for the full body'
          : 'This provider does not stream',
        type: 'boolean',
        defaultValue: profile.transport.streaming,
        ui: { order: 7 },
      },
    );

    const rateLimit = RATE_LIMIT_DESCRIPTORS.map((descriptor, index) => {
      const field = Object.keys(RATE_LIMIT_DEFAULTS)[index] as keyof typeof RATE_LIMIT_DEFAULTS;
      return {
        key: `providers.${provider}.rateLimiting.${field}`,
        section: 'Providers',
        label: descriptor.label,
        provider,
        category: 'Rate Limiting',
        description: descriptor.description,
        type: descriptor.type,
        defaultValue: RATE_LIMIT_DEFAULTS[field],
        min: descriptor.min,
        max: descriptor.max,
        step: descriptor.step,
        ui: { order: index + 1 },
      } as SettingDescriptor;
    });

    return [...factory, ...rateLimit];
  });

export const BUILTIN_SETTING_DESCRIPTORS: SettingDescriptor[] = [
  // ===== STREAMING =====
  {
    key: 'streaming.enabled',
    section: 'Agent/Streaming',
    label: 'Enable Streaming',
    description: 'Stream responses from the AI model',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 1 }
  },
  {
    key: 'streaming.chunkSize',
    section: 'Agent/Streaming',
    label: 'Chunk Size',
    description: 'Characters per chunk when streaming',
    type: 'number',
    defaultValue: 50,
    min: 10,
    max: 200,
    ui: { order: 2 }
  },
  {
    key: 'streaming.chunkDelayMs',
    section: 'Agent/Streaming',
    label: 'Chunk Delay',
    description: 'Delay between chunks in milliseconds',
    type: 'number',
    defaultValue: 20,
    min: 0,
    max: 1000,
    ui: { order: 3 }
  },
  {
    key: 'streaming.showThinkingIndicator',
    section: 'Agent/Streaming',
    label: 'Show Thinking Indicator',
    description: 'Display thinking/reasoning indicator',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 4 }
  },

  // ===== TERMINAL =====
  {
    key: 'terminal.mode',
    section: 'Agent/Terminal',
    label: 'Terminal Mode',
    description: 'Which terminals to use: agent-managed, VS Code, or both',
    type: 'enum',
    defaultValue: 'hybrid',
    enumValues: [
      { value: 'managed', label: 'Agent-Managed' },
      { value: 'vscode', label: 'VS Code' },
      { value: 'hybrid', label: 'Hybrid (Both)' }
    ],
    ui: { order: 1 }
  },
  {
    key: 'terminal.autoCloseDelayMs',
    section: 'Agent/Terminal',
    label: 'Auto-Close Delay',
    description: 'Delay before auto-closing short-lived terminals (ms)',
    type: 'number',
    defaultValue: 5000,
    min: 0,
    max: 60000,
    ui: { order: 2 }
  },
  {
    key: 'terminal.showOutputInWebview',
    section: 'Agent/Terminal',
    label: 'Show Output in Webview',
    description: 'Display terminal output in agent webview timeline',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'terminal.preserveTerminals',
    section: 'Agent/Terminal',
    label: 'Preserve Terminals',
    description: 'Don\'t auto-close terminals after execution',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 4 }
  },
  {
    key: 'terminal.maxTerminalHistory',
    section: 'Agent/Terminal',
    label: 'Max Terminal History',
    description: 'Maximum number of terminal history entries to keep',
    type: 'number',
    defaultValue: 1000,
    min: 100,
    max: 10000,
    ui: { order: 5 }
  },
  {
    key: 'terminal.serverStartupTimeoutMs',
    section: 'Agent/Terminal',
    label: 'Server Startup Timeout',
    description: 'Timeout for server startup output capture (ms)',
    type: 'number',
    defaultValue: 60000,
    min: 10000,
    max: 300000,
    ui: { order: 6 }
  },
  {
    key: 'terminal.buildOutputCaptureTimeoutMs',
    section: 'Agent/Terminal',
    label: 'Build Output Timeout',
    description: 'Timeout for build output capture (ms)',
    type: 'number',
    defaultValue: 30000,
    min: 5000,
    max: 120000,
    ui: { order: 7 }
  },
  {
    key: 'terminal.debounceMs',
    section: 'Agent/Terminal',
    label: 'File Watcher Debounce',
    description: 'Debounce time for file watcher auto-restart (ms)',
    type: 'number',
    defaultValue: 1000,
    min: 100,
    max: 10000,
    ui: { order: 8 }
  },
  {
    key: 'terminal.maxManagedTerminals',
    section: 'Agent/Terminal',
    label: 'Max Managed Terminals',
    description: 'Maximum number of agent-managed terminals',
    type: 'number',
    defaultValue: 5,
    min: 1,
    max: 20,
    ui: { order: 9 }
  },

  // ===== BUILD =====
  {
    key: 'build.timeoutSeconds',
    section: 'Agent/Build',
    label: 'Build Timeout',
    description: 'Build command timeout in seconds',
    type: 'number',
    defaultValue: 120,
    min: 10,
    max: 600,
    ui: { order: 1 }
  },
  {
    key: 'build.captureOutput',
    section: 'Agent/Build',
    label: 'Capture Output',
    description: 'Capture build command output',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 2 }
  },
  {
    key: 'build.showErrorsProminently',
    section: 'Agent/Build',
    label: 'Show Errors Prominently',
    description: 'Display build errors prominently',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'build.extractFileReferences',
    section: 'Agent/Build',
    label: 'Extract File References',
    description: 'Extract file references from build output',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 4 }
  },

  // ===== UI =====
  {
    key: 'ui.showTokenUsage',
    section: 'Interface/UI',
    label: 'Show Token Usage',
    description: 'Display token usage statistics',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 1 }
  },
  {
    key: 'ui.showDuration',
    section: 'Interface/UI',
    label: 'Show Duration',
    description: 'Display request duration',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 2 }
  },
  {
    key: 'ui.showToolCards',
    section: 'Interface/UI',
    label: 'Show Tool Cards',
    description: 'Display tool execution cards',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'ui.collapseOldToolCards',
    section: 'Interface/UI',
    label: 'Collapse Old Tool Cards',
    description: 'Automatically collapse old tool cards',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 4 }
  },
  {
    key: 'ui.maxVisibleToolCards',
    section: 'Interface/UI',
    label: 'Max Visible Tool Cards',
    description: 'Maximum number of visible tool cards',
    type: 'number',
    defaultValue: 5,
    min: 1,
    max: 20,
    ui: { order: 5 }
  },
  {
    key: 'ui.theme',
    section: 'Interface/UI',
    label: 'Theme',
    description: 'UI theme preference',
    type: 'enum',
    defaultValue: 'auto',
    enumValues: [
      { value: 'auto', label: 'Auto' },
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' }
    ],
    ui: { order: 6 }
  },

  // ===== USER YIELD =====
  {
    key: 'userYield.handoffPhrasesText',
    section: 'Agent/Turn Handoff',
    label: 'Handoff Phrases',
    description: 'Comma-separated phrases that end the turn and wait for you (added to the built-in list)',
    type: 'string',
    defaultValue: '',
    ui: { order: 1 }
  },

  // ===== AGENT BEHAVIOR =====
  {
    key: 'agent.maxIterations',
    section: 'Agent/Agent Behavior',
    label: 'Max Iterations',
    description: 'Maximum agent iterations per task',
    type: 'number',
    defaultValue: 10,
    min: 1,
    max: 50,
    ui: { order: 1 }
  },
  {
    key: 'agent.maxConsecutiveToolCalls',
    section: 'Agent/Agent Behavior',
    label: 'Max Consecutive Tool Calls',
    description: 'Maximum consecutive tool calls before synthesis',
    type: 'number',
    defaultValue: 5,
    min: 1,
    max: 20,
    ui: { order: 2 }
  },
  {
    key: 'agent.enableLoopDetection',
    section: 'Agent/Agent Behavior',
    label: 'Enable Loop Detection',
    description: 'Detect and prevent infinite loops',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'agent.autoSaveConversation',
    section: 'Agent/Agent Behavior',
    label: 'Auto-Save Conversation',
    description: 'Automatically save conversation history',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 4 }
  },
  {
    key: 'agent.conversationHistoryLimit',
    section: 'Agent/Agent Behavior',
    label: 'Conversation History Limit',
    description: 'Maximum number of conversation messages to keep',
    type: 'number',
    defaultValue: 50,
    min: 10,
    max: 200,
    ui: { order: 5 }
  },

  // ===== MODEL (Global) =====
  {
    key: 'model.defaultProvider',
    section: 'Agent/Agent Behavior',
    label: 'Default Provider',
    description: 'Default LLM provider',
    type: 'enum',
    defaultValue: 'ollama',
    enumValues: Object.keys(PROVIDER_PROFILES).map((provider) => ({ value: provider, label: provider })),
    ui: { order: 6 }
  },
  {
    key: 'model.defaultModel',
    section: 'Agent/Agent Behavior',
    label: 'Default Model',
    description: 'Default model to use',
    type: 'string',
    defaultValue: 'llama3.2:3b',
    ui: { order: 7 }
  },
  {
    key: 'model.contextLength',
    section: 'Agent/Agent Behavior',
    label: 'Context Length',
    description: 'Global maximum context window size',
    type: 'number',
    defaultValue: 8192,
    min: 1024,
    max: 131072,
    ui: { order: 8 }
  },
  {
    key: 'model.maxOutputTokens',
    section: 'Agent/Agent Behavior',
    label: 'Max Output Tokens',
    description: 'Maximum number of tokens in model output',
    type: 'number',
    defaultValue: 4096,
    min: 256,
    max: 32768,
    ui: { order: 9 }
  },
  {
    key: 'model.temperature',
    section: 'Agent/Agent Behavior',
    label: 'Temperature',
    description: 'Global sampling temperature (0-2)',
    type: 'number',
    defaultValue: 0.7,
    min: 0,
    max: 2,
    step: 0.1,
    ui: { order: 10 }
  },
  {
    key: 'model.topP',
    section: 'Agent/Agent Behavior',
    label: 'Top P',
    description: 'Nucleus sampling parameter',
    type: 'number',
    defaultValue: 0.9,
    min: 0,
    max: 1,
    step: 0.05,
    ui: { order: 11 }
  },
  {
    key: 'model.thinkingEnabled',
    section: 'Agent/Agent Behavior',
    label: 'Enable Thinking',
    description: 'Enable model thinking/reasoning globally',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 12 }
  },
  {
    key: 'model.searchEnabled',
    section: 'Agent/Agent Behavior',
    label: 'Enable Search',
    description: 'Enable web search capability',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 13 }
  },

  // ===== PROVIDER-SCOPED MODEL + RATE LIMITING =====
  ...PROVIDER_SCOPED_SETTING_DESCRIPTORS,

  // ===== PROXY =====
  {
    key: 'proxy.baseUrl',
    section: 'Advanced',
    label: 'Proxy Base URL',
    description: 'Base URL for proxy server',
    type: 'string',
    defaultValue: 'http://localhost:9655',
    ui: { order: 1 }
  },

  // ===== ADVANCED =====
  {
    key: 'advanced.debugLogging',
    section: 'Advanced/Logging',
    label: 'Debug Logging',
    description: 'Enable debug logging',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 2 }
  },
  {
    key: 'advanced.logToolCalls',
    section: 'Advanced/Logging',
    label: 'Log Tool Calls',
    description: 'Log all tool calls',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'advanced.logLLMRequests',
    section: 'Advanced/Logging',
    label: 'Log LLM Requests',
    description: 'Log raw LLM requests and responses',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 4 }
  },
  {
    key: 'advanced.enableExperimentalFeatures',
    section: 'Advanced/Logging',
    label: 'Enable Experimental Features',
    description: 'Enable experimental features (use with caution)',
    type: 'boolean',
    defaultValue: false,
    ui: { order: 5 }
  },

  // ===== PROMPT =====
  {
    key: 'prompt.coreRulesEnabled',
    section: 'Agent/Prompt',
    label: 'Core Rules Enabled',
    description: 'Enable core system prompt rules',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 1 }
  },
  {
    key: 'prompt.projectContextEnabled',
    section: 'Agent/Prompt',
    label: 'Project Context Enabled',
    description: 'Enable project context in prompts',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 2 }
  },
  {
    key: 'prompt.toolProtocolEnabled',
    section: 'Agent/Prompt',
    label: 'Tool Protocol Enabled',
    description: 'Enable tool protocol in prompts',
    type: 'boolean',
    defaultValue: true,
    ui: { order: 3 }
  },
  {
    key: 'prompt.coreRulesText',
    section: 'Agent/Prompt',
    label: 'Core Rules Text',
    description: 'Custom core rules text for system prompt',
    type: 'string',
    defaultValue: 'You are an AI assistant for the VSLFC (Vision-Structure-Logic-Flow-Code) architecture.',
    ui: { order: 4 }
  },
  {
    key: 'prompt.projectContextText',
    section: 'Agent/Prompt',
    label: 'Project Context Text',
    description: 'Custom project context text',
    type: 'string',
    defaultValue: '',
    ui: { order: 5 }
  }
];
