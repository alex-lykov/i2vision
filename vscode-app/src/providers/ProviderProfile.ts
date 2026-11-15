export type ProviderId = 'mistral' | 'ollama' | 'deepseek' | 'free-deepseek' | '3dllm' | 'inception';

export interface ProviderModelSettings {
  temperature: number;
  maxTokens: number;
  topP: number;
  stop?: string[];
}

export interface ProviderToolPolicy {
  mode: 'native' | 'prompt';
  promptRules?: string;
}

export interface ProviderPromptPolicy {
  systemRole?: string;
  toolRules?: string;
}

export interface ProviderSessionPolicy {
  compactionThreshold: number;
  resetOnProviderChange: boolean;
}

export interface ProviderProfile {
  id: ProviderId;
  modelDefaults: ProviderModelSettings;
  toolPolicy: ProviderToolPolicy;
  prompt?: ProviderPromptPolicy;
  sessionPolicy: ProviderSessionPolicy;
  /**
   * Per-1k-token pricing. `null` = free provider (local Ollama, free
   * DeepSeek / 3dllm tier): any CostCapPolicy self-disables. Concrete
   * object enables cost accounting. A cost policy reads ONLY this.
   */
  pricing: { inputPer1k: number; outputPer1k: number } | null;
  /** Default model id — avoids provider-name ladders in the agent. */
  defaultModel: string;
  /** Model context window in tokens — drives TokenBudgetPolicy. */
  maxContextLength: number;
  /** Stale model-id -> current id, applied on config load. */
  staleModelAliases?: Record<string, string>;
}

const RESET_SESSION = true;

const TOOL_RULES_COMMON = 'You may call tools using the tool-call protocol described in the system instructions. Use only tools that are currently available. When a tool is required, return exactly one JSON tool call. Do not describe a tool call in prose; emit the tool call itself.';

// Removed TOOL_RULES_3DLLM - redundant with toolCallingFormat in 3dllm.yaml

export const PROVIDER_PROFILES: Record<ProviderId, ProviderProfile> = {
  mistral: {
    id: 'mistral',
    defaultModel: 'mistral-tiny',
    maxContextLength: 32000,
    pricing: null,
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1, stop: [] },
    toolPolicy: { mode: 'prompt', promptRules: TOOL_RULES_COMMON },
    prompt: { toolRules: TOOL_RULES_COMMON },
    sessionPolicy: { compactionThreshold: 0.8, resetOnProviderChange: RESET_SESSION },
  },
  ollama: {
    id: 'ollama',
    defaultModel: 'llama3.2:3b',
    maxContextLength: 128000,
    pricing: null,
    modelDefaults: { temperature: 0.8, maxTokens: 2048, topP: 0.9 },
    toolPolicy: { mode: 'prompt', promptRules: TOOL_RULES_COMMON },
    prompt: { toolRules: TOOL_RULES_COMMON },
    sessionPolicy: { compactionThreshold: 0.75, resetOnProviderChange: RESET_SESSION },
  },
  deepseek: {
    id: 'deepseek',
    // Official API (https://api-docs.deepseek.com/): two live model ids.
    // Thinking / effort / vision are request options, not model aliases.
    // (`@task:T10`)
    defaultModel: 'deepseek-flash',
    maxContextLength: 1000000,
    // Peak pricing per 1M tokens, Flash tier: $0.3 in (cache miss) / $1.2 out.
    // Off-peak is half; peak is recorded so cost caps are conservative.
    pricing: { inputPer1k: 0.0003, outputPer1k: 0.0012 },
    // Migrate ids from the pre-V4 / retired naming to the current enum.
    staleModelAliases: {
      'deepseek-chat': 'deepseek-flash',
      'deepseek-default': 'deepseek-flash',
      'deepseek-coder': 'deepseek-flash',
      'deepseek-reasoner': 'deepseek-flash',
      'deepseek-r1': 'deepseek-flash',
      'deepseek-v4-flash': 'deepseek-flash',
      'deepseek-v4-flash-vision-exp': 'deepseek-flash',
      'deepseek-v4.1-flash': 'deepseek-flash',
      'deepseek-chat-search': 'deepseek-flash',
      'deepseek-default-search': 'deepseek-flash',
      'deepseek-reasoner-search': 'deepseek-flash',
      'deepseek-r1-search': 'deepseek-flash',
      'deepseek-vision': 'deepseek-flash',
      'deepseek-expert': 'deepseek-v4-pro',
      'deepseek-expert-search': 'deepseek-v4-pro',
    },
    modelDefaults: { temperature: 1, maxTokens: 8192, topP: 1 },
    toolPolicy: { mode: 'native' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
  'free-deepseek': {
    id: 'free-deepseek',
    // Real model id expected by the FreeDeepseekAPI / WebDeepSeek proxy.
    // Since the Sep-2026 web unification there is a single real model
    // (deepseek-v4.1-flash); thinking / search are request options
    // (thinking_enabled / search_enabled), NOT model aliases.
    defaultModel: 'deepseek-v4.1-flash',
    maxContextLength: 64000,
    // Migrate every legacy alias to the single real model id. The proxy
    // still accepts these names but routes them all to the same model
    // with preset flags; storing the real id keeps options explicit.
    staleModelAliases: {
      'deepseek-chat': 'deepseek-v4.1-flash',
      'deepseek-default': 'deepseek-v4.1-flash',
      'deepseek-v4-flash': 'deepseek-v4.1-flash',
      'deepseek-v3': 'deepseek-v4.1-flash',
      'deepseek-reasoner': 'deepseek-v4.1-flash',
      'deepseek-r1': 'deepseek-v4.1-flash',
      'deepseek-expert': 'deepseek-v4.1-flash',
      'deepseek-v4-pro': 'deepseek-v4.1-flash',
      'deepseek-chat-search': 'deepseek-v4.1-flash',
      'deepseek-default-search': 'deepseek-v4.1-flash',
      'deepseek-reasoner-search': 'deepseek-v4.1-flash',
      'deepseek-r1-search': 'deepseek-v4.1-flash',
      'deepseek-expert-search': 'deepseek-v4.1-flash',
      'deepseek-coder': 'deepseek-v4.1-flash',
    },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },  // toolCallingFormat comes from the proxy profile
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
  '3dllm': {
    id: '3dllm',
    defaultModel: 'deepseek-chat',
    maxContextLength: 64000,
    staleModelAliases: { 'deepseek-web-v3': 'deepseek-chat' },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },  // Empty - toolCallingFormat in 3dllm.yaml is sufficient
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
  // Inception – a generic OpenAI‑compatible endpoint (no auth, streaming SSE)
  'inception': {
    id: 'inception',
    defaultModel: 'inception-default',
    maxContextLength: 64000,
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
};

export function getProviderProfile(providerId: string): ProviderProfile {
  // Normalize alias ids ('3d-llm' -> '3dllm') so lookups don't silently fall back to ollama.
  const key = (providerId in PROVIDER_PROFILES ? providerId : providerId.replace(/-/g, '')) as ProviderId;
  return PROVIDER_PROFILES[key] ?? PROVIDER_PROFILES.ollama;
}

export function mergeModelSettings(
  defaults: ProviderModelSettings,
  overrides: Partial<ProviderModelSettings> = {},
): ProviderModelSettings {
  return {
    temperature: overrides.temperature ?? defaults.temperature,
    maxTokens: overrides.maxTokens ?? defaults.maxTokens,
    topP: overrides.topP ?? defaults.topP,
    stop: overrides.stop ?? defaults.stop,
  };
}

export function getToolRules(profile: ProviderProfile, toolsEnabled: boolean): string | undefined {
  if (!toolsEnabled) {
    return undefined;
  }
  return profile.prompt?.toolRules ?? profile.toolPolicy.promptRules;
}
