/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import type {LLMProviderCapabilities} from '../types/provider-types';
import {DEEPSEEK_MODELS} from './deepseek/DeepSeekModels';
import {applyProviderOverlay} from './ProviderCapabilityRegistry';

export type ProviderId = 'mistral' | 'ollama' | 'deepseek' | 'free-deepseek' | '3dllm' | 'inception' | 'openai' | 'atria' | 'openrouter' | 'kilo';

/**
 * The transport-level part of `LLMProviderCapabilities` — everything the agent
 * loop needs that does not come from the profile's own top-level fields.
 */
export type ProviderProfileCapabilities = Pick<
  LLMProviderCapabilities,
  'streaming' | 'structuredMessages' | 'sessionManagement'
  | 'contextCompaction' | 'authRequired' | 'chatEndpoint' | 'healthEndpoint'
  | 'maxContextLength' | 'pricing' | 'defaultModel' | 'staleModelAliases'
>;

export interface ProviderModelSettings {
  temperature: number;
  maxTokens: number;
  topP: number;
  stop?: string[];
}

/**
 * How client function tools reach the model. One fact, one field — previously
 * split across `toolPolicy.mode` (unread) and `transport.nativeToolCalls`
 * (capabilities only), which is how a native provider ended up being taught the
 * text-JSON protocol. (`@anchor:tooling-descriptor`)
 * (`@doc:README.md#providers`)
 */
export type FunctionChannel = 'native' | 'prompt' | 'none';

/** What the endpoint's `tools[]` array may carry. */
export type WireToolShape = 'openai-functions' | 'none';

export interface ProviderTooling {
  functionChannel: FunctionChannel;
  wireToolShape: WireToolShape;
}

export interface ProviderPromptPolicy {
  systemRole?: string;
  toolRules?: string;
}

export interface ProviderSessionPolicy {
  compactionThreshold: number;
  resetOnProviderChange: boolean;
}

/** Which search implementation a provider profile exposes. (`@anchor:search-capability`) */
export type SearchBackendKind = 'proxy-sources' | 'server-tools' | 'client' | 'none';

/**
 * Who performs a search for this provider. This is the authoritative field;
 * `SearchBackendKind` is the legacy view derived from it by
 * `getSearchBackend()`. (`@anchor:tooling-descriptor`)
 */
export type SearchExecutor = 'server' | 'proxy' | 'client' | 'none';

/** Server-tool names a provider may declare in `tools`. (`@anchor:search-capability`) */
export type ProviderServerToolName = 'deepseek_web_search' | 'deepseek_read_url';

/** The web tools the official DeepSeek API exposes. (`@anchor:search-capability`) */
export const SERVER_TOOL_NAMES: ProviderServerToolName[] = ['deepseek_web_search', 'deepseek_read_url'];

/**
 * Declarative search capability. (`@anchor:search-capability`)
 *
 * - `server` — the provider's API runs its own server tools; the model decides
 *   when to search and the request declares the names in `tools`.
 * - `proxy`  — the proxy runs the search and returns `sources` on the response
 *   (the client just renders them).
 * - `client` — the client executes a real `web_search` function tool.
 * - `none`   — the provider cannot search at all; `web_search` is hidden.
 */
export interface ProviderSearchConfig {
  executor: SearchExecutor;
  /** Only meaningful when `executor === 'server'`. */
  serverTools?: ProviderServerToolName[];
  /**
   * Whether function tools may share `tools[]` with the declared server tools.
   * The Chat Completions API allows it; the `server_tool`-only backends do not.
   * (`@anchor:tooling-descriptor`)
   */
  coexistWithFunctions?: boolean;
  /**
   * One-line capability statement injected into the prompt **only on search
   * turns**. Without it the model reasons from the workspace tool catalog
   * (file / git / terminal / build) and concludes it has no web access, even
   * though the request carries search. (`@anchor:search-capability`)
   */
  systemRule?: string;
  /**
   * Web search backend to use when `executor === 'client'`.
   * Values: 'exa' | 'parallel' | 'kilo-exa'.
   * Falls back to `i2vision.webSearchProvider` setting when not specified.
   */
  provider?: 'exa' | 'parallel' | 'kilo-exa';
  /**
   * API key for the search backend (Exa, Parallel).
   * Falls back to `i2vision.webSearchApiKey` setting when not specified.
   * Prefer setting via VS Code settings or env var for security.
   */
  apiKey?: string;
}

/**
 * Reasoning capability for a provider/model. (`@anchor:provider-capabilities`)
 */
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ReasoningCapability {
  supported: boolean;
  defaultEffort?: ReasoningEffort;
  allowedEfforts?: ReasoningEffort[];
  /** Per-model overrides for effort levels. */
  modelOverrides?: Record<string, { allowedEfforts?: ReasoningEffort[] }>;
}

/**
 * Vision capability for a provider/model. (`@anchor:provider-capabilities`)
 */
export interface VisionCapability {
  supported: boolean;
  /** Per-model overrides for vision support. */
  modelOverrides?: Record<string, boolean>;
}

/**
 * Custom parameter capability for OpenAI-compatible gateways. (`@anchor:provider-capabilities`)
 */
export interface CustomParamCapability {
  type: 'boolean' | 'string' | 'number';
  default?: any;
  /** Models that support this param; undefined = all. */
  models?: string[];
}

/**
 * Experimental supported-tools capability for a provider/model. Mirrors the
 * Codex model-catalog `experimental_supported_tools` field: a per-model
 * allow-list of built-in tools the model may be offered. (`@anchor:provider-capabilities`)
 *
 * - `allowlist` — only `tools` are offered to the model.
 * - `all`       — no restriction (every built-in tool is offered).
 * - `none`      — no built-in tools at all (pure chat model).
 *
 * `ui.reflected` gates whether the agent tab surfaces the list; `false` keeps
 * the capability data-only (no UI change).
 */
export interface ExperimentalSupportedToolsCapability {
  mode: 'allowlist' | 'all' | 'none';
  /** Required when `mode === 'allowlist'`. */
  tools?: string[];
  /** Whether the agent-tab UI reflects this capability. */
  ui?: { reflected: boolean };
}

/**
 * Declarative provider capabilities — single source of truth for what
 * a provider/model supports. Drives UI generation, settings validation,
 * and provider request building. (`@anchor:provider-capabilities`)
 *
 * Strict split: common settings (reasoning, vision) are top-level and always
 * drive UI; custom settings (params, tools) are grouped under `custom` with a
 * single `ui.reflected` mute so the agent tab can suppress all custom UI.
 */
export interface ProviderCapabilities {
  /** Common — standard capabilities, always shown in UI when supported. */
  reasoning?: ReasoningCapability;
  vision?: VisionCapability;
  search?: ProviderSearchConfig;
  /** Custom — provider-specific extensions. `ui.reflected: false` mutes all. */
  custom?: {
    ui?: { reflected: boolean };
    params?: Record<string, CustomParamCapability>;
    /** Per-model built-in tool allow-list (Codex `experimental_supported_tools`). */
    tools?: Record<string, ExperimentalSupportedToolsCapability>;
  };
}

/**
 * What the model is told on a turn where search is enabled. Keyed by the
 * provider's search `executor`: on `proxy` the provider searches for the answer
 * itself, on `server` the model's own server tool runs on the API side, on
 * `client` the model must call the `web_search` function. Either way the model
 * must not answer "I have no web access".
 *
 * Phrasing matters: the workspace tool rules say "use only tools that are
 * currently available", and that sentence is what made a search turn answer
 * "none of the tools in this workspace can fetch it". The rule therefore
 * positively instructs the model to answer web-fact questions itself instead of
 * deferring to the user. (`@anchor:search-capability`)
 */
export const SEARCH_TURN_RULES: Record<Exclude<SearchExecutor, 'none'>, string> = {
  server:
    'WEB SEARCH IS ON for this turn. The service has already enabled web search ' +
    '(`deepseek_web_search`, `deepseek_read_url`) for this request: the search ' +
    'runs on the service side without asking the user for confirmation, and the ' +
    'service decides when it runs. So when the question depends on current facts ' +
    '(weather, prices, news, releases, documentation changes), answer it — never ' +
    'reply that you have no web access and never tell the user to check a site ' +
    'themselves. Thinking is enabled this turn, so search runs as deep thinking ' +
    'search over several steps; state what you searched for and cite the URLs.',
  proxy:
    'WEB SEARCH IS ON for this turn: the service runs the search for this request ' +
    'and returns the findings with the answer — it needs no function call from you ' +
    'and no confirmation from the user. When the question depends on current ' +
    'facts (weather, prices, news, releases, documentation changes), answer it ' +
    'from that search; never reply that you have no web access and never tell the ' +
    'user to check a site themselves.',
  client:
    'WEB SEARCH IS ON for this turn: use the `web_search` function tool to look ' +
    'up current facts (weather, prices, news, releases, documentation changes) ' +
    'before answering, and cite the URLs you used. Never reply that you have no ' +
    'web access.',
};

/**
 * Instruction for providers that HAVE a native function channel. Without it the
 * model falls back to the text-JSON habit it learned from the proxy prompt and
 * writes tool calls into `content` — the fragments T23 had to sanitise.
 * (`@anchor:tooling-descriptor`)
 */
export const NATIVE_TOOL_CHANNEL_RULE =
  'Tools are provided through the function-calling channel. Emit every tool ' +
  'call through that channel. Never write a tool call as text, JSON, XML or ' +
  'DSML inside your answer.';

/**
 * The provider's tool descriptor. `tooling` is authoritative; the fallback keeps
 * hand-built profile objects (tests, external configs) working and maps the two
 * legacy switches onto the same facts. (`@anchor:tooling-descriptor`)
 */
export function getTooling(profile: ProviderProfile, modelId?: string): ProviderTooling {
  // Per-model override takes precedence over profile-level tooling.
  // Used for reasoning models on OpenAI-compatible gateways that may not
  // emit native tool calls (e.g. Atria-Dawn on openai provider). (`@anchor:model-tooling`)
  if (modelId && profile.toolingOverrides) {
    const exact = profile.toolingOverrides[modelId];
    if (exact) return exact;
    // Case-insensitive fallback: model ids arrive in varying casings
    // (config 'atria-dawn' vs profile key 'Atria-Dawn').
    const lower = modelId.toLowerCase();
    for (const [key, value] of Object.entries(profile.toolingOverrides)) {
      if (key.toLowerCase() === lower) return value;
    }
  }
  if (profile.tooling) return profile.tooling;
  const legacyMode = (profile as any).toolPolicy?.mode as 'native' | 'prompt' | undefined;
  if (legacyMode === 'native') return { functionChannel: 'native', wireToolShape: 'openai-functions' };
  if (legacyMode === 'prompt') return { functionChannel: 'prompt', wireToolShape: 'none' };
  return (profile.transport as any)?.nativeToolCalls
    ? { functionChannel: 'native', wireToolShape: 'openai-functions' }
    : { functionChannel: 'prompt', wireToolShape: 'none' };
}

/**
 * Capability extension: returns the tool calling channel for a model.
 * Used by AgentBridge to decide extraction strategy:
 *   - 'native': provider streams tool_calls, no text parsing needed
 *   - 'prompt': model emits tool calls as text-JSON, always run parseToolCallsFromText()
 *   - 'none': no tool calls expected
 * Reads from toolingOverrides → profile.tooling → legacy fallback.
 * (`@anchor:model-tooling`)
 */
export function getToolingChannel(profile: ProviderProfile, modelId?: string): FunctionChannel {
  const tooling = getTooling(profile, modelId);
  return tooling.functionChannel;
}

/**
 * Resolve the experimental supported-tools capability for a model, or
 * `undefined` when the profile declares none. Per-model, case-insensitive so a
 * config id ('atria-dawn') matches a profile key ('Atria-Dawn').
 * (`@anchor:provider-capabilities`)
 */
export function getExperimentalSupportedTools(
  profile: ProviderProfile,
  modelId?: string,
): ExperimentalSupportedToolsCapability | undefined {
  const table = profile.capabilities?.custom?.tools;
  if (!table || !modelId) return undefined;
  const exact = table[modelId];
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  for (const [key, value] of Object.entries(table)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/** Who performs search for this provider. */
export function getSearchExecutor(profile: ProviderProfile): SearchExecutor {
  if (profile.capabilities?.search) return profile.capabilities.search.executor;
  return profile.supportsSearch ? 'proxy' : 'none';
}

/** True when the provider advertises any search backend at all. */
export function canSearch(profile: ProviderProfile): boolean {
  return getSearchExecutor(profile) !== 'none';
}

/**
 * Resolve a profile's search backend. `undefined` / legacy `supportsSearch`
 * fall back to the pre-T12 semantics so old configs keep working.
 * (`@anchor:search-capability`)
 */
export function getSearchBackend(profile: ProviderProfile): SearchBackendKind {
  switch (getSearchExecutor(profile)) {
    case 'server': return 'server-tools';
    case 'proxy': return 'proxy-sources';
    case 'client': return 'client';
    default: return 'none';
  }
}

export interface ProviderProfile {
  id: ProviderId;
  modelDefaults: ProviderModelSettings;
  /**
   * Authoritative tool descriptor: how function tools reach the model and what
   * the endpoint's `tools[]` may carry. `getTooling()` reads this; no consumer
   * branches on a provider name. (`@anchor:tooling-descriptor`)
   */
  tooling: ProviderTooling;
  /**
   * Per-model tooling overrides, keyed by modelId. When present, takes
   * precedence over the profile-level `tooling` for that specific model.
   * Used for reasoning models (e.g. Atria-Dawn) on OpenAI-compatible
   * gateways that don't emit native tool calls even though the provider
   * profile declares a native function channel. (`@anchor:model-tooling`)
   */
  toolingOverrides?: Record<string, ProviderTooling>;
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
  /**
   * Default base URL for the provider's endpoint. `ProviderFactory` consults it
   * after the model options and the settings file. Optional: providers that
   * resolve their URL elsewhere (the proxy-backed ones) omit it.
   * (`@anchor:provider-config-resolution`)
   */
  baseUrl?: string;
  /** Model context window in tokens — drives TokenBudgetPolicy. */
  maxContextLength: number;
  /**
   * Fixed model-id list for the agent-tab picker. Omit for providers whose
   * models are discovered at runtime (Ollama, the 3dllm proxy). An empty array
   * means the provider has no model picker at all.
   */
  models?: string[];
  /**
   * Providers that accept a server-side thinking toggle request option
   * (`thinking_enabled`). Providers without it ignore the flag silently.
   */
  supportsThinking?: boolean;
  /**
   * @deprecated Superseded by `capabilities.search` (`@anchor:search-capability`).
   * Kept only for backward compatibility with older configs and readers.
   */
  supportsSearch?: boolean;
  /**
   * Declarative provider capabilities — reasoning, vision, search, custom params.
   * Drives UI generation, settings validation, and provider request building.
   * (`@anchor:provider-capabilities`)
   */
  capabilities?: ProviderCapabilities;
  /**
   * Transport-level facts the agent loop adapts to (streaming, native tool
   * calls, session state, endpoint paths). `capabilities` below is the single
   * source for `getProviderCapabilities()`; `maxContextLength` stays the
   * profile field.
   */
  transport: Omit<ProviderProfileCapabilities, 'maxContextLength' | 'pricing' | 'defaultModel' | 'staleModelAliases'>;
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
    baseUrl: 'https://api.mistral.ai',
    maxContextLength: 32000,
    models: ['mistral-tiny', 'mistral-small', 'mistral-medium', 'mistral-large', 'mistral-embed'],
    transport: {
      streaming: false,
      structuredMessages: false,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    pricing: null,
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1, stop: [] },
    // Native function channel: `choice.message.tool_calls` (MistralProvider).
    // No search backend, so `web_search` is not offered.
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.8, resetOnProviderChange: RESET_SESSION },
  },
  ollama: {
    id: 'ollama',
    defaultModel: 'llama3.2:3b',
    baseUrl: 'http://127.0.0.1:11434',
    maxContextLength: 128000,
    transport: {
      streaming: false,
      structuredMessages: false,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: false,
      chatEndpoint: '/api/generate',
      healthEndpoint: '/api/tags',
    },
    pricing: null,
    modelDefaults: { temperature: 0.8, maxTokens: 2048, topP: 0.9 },
    // Ollama has no function channel: tools travel in the prompt.
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'prompt', wireToolShape: 'none' },
    prompt: { toolRules: TOOL_RULES_COMMON },
    sessionPolicy: { compactionThreshold: 0.75, resetOnProviderChange: RESET_SESSION },
  },
  deepseek: {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    // Official API (https://api-docs.deepseek.com/): two live model ids.
    // Thinking / effort / vision are request options, not model aliases.
    // (`@anchor:deepseek-official-routing`)
    defaultModel: 'deepseek-flash',
    // Both published model ids; thinking / effort are request options on top
    // of the chosen model, and `deepseek-v4-pro` never supports vision.
    // Kept in sync with DEEPSEEK_MODELS in providers/deepseek/DeepSeekModels.ts.
    models: [...DEEPSEEK_MODELS],
    // Reasoning depth is a request option (thinking {type}). Web search is a
    // *server tool*: declared in `tools`, executed by the API; the model — not
    // the client — decides when to use it. (`@anchor:search-capability`)
    supportsThinking: true,
    supportsSearch: false,
    // Server tools AND function tools may share `tools[]` on Chat Completions
    // (api-docs `create-chat-completion`: "A list of tools the model may call:
    // functions, and the web tools …"). The 400 in the docs targets *other
    // server tools*, not functions. (`@anchor:tooling-descriptor`)
    maxContextLength: 1000000,
    // Must stay in sync with DeepSeekProvider.getCapabilities(): native
    // tool_calls, structured messages, stateless, `/chat/completions`.
    // (`@anchor:deepseek-official-routing`)
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      chatEndpoint: '/chat/completions',
      healthEndpoint: '/models',
    },
    // Peak pricing per 1M tokens, Flash tier: $0.3 in (cache miss) / $1.2 out.
    // Off-peak is half; peak is recorded so cost caps are conservative.
    pricing: { inputPer1k: 0.0003, outputPer1k: 0.0012 },
    // Migrate only names that the OFFICIAL API retired or that were invented
    // for it. The proxy scheme's own ids (`deepseek-chat`, `deepseek-reasoner`,
    // `*-search`, `deepseek-v3`, `deepseek-expert`, `deepseek-v4-pro`) belong
    // to the `free-deepseek`/`3dllm` providers — rewriting them here would
    // corrupt those configs. (`@anchor:proxy-scheme-boundary`)
    staleModelAliases: {
      'deepseek-v4-flash': 'deepseek-flash',
      'deepseek-v4-flash-vision-exp': 'deepseek-flash',
      'deepseek-vision': 'deepseek-flash',
    },
    modelDefaults: { temperature: 1, maxTokens: 8192, topP: 1 },
    // Native function channel: streamed `delta.tool_calls` and the terminal
    // `message.tool_calls`. (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'high', 'max'],
        modelOverrides: {
          'deepseek-v4-pro': { allowedEfforts: ['none', 'low', 'high', 'max'] },
        },
      },
      vision: {
        supported: true,
        modelOverrides: {
          'deepseek-flash': true,
          'deepseek-v4-pro': false,
        },
      },
      search: {
        executor: 'server',
        serverTools: [...SERVER_TOOL_NAMES],
        coexistWithFunctions: true,
      },
    },
  },
  'free-deepseek': {
    id: 'free-deepseek',
    // ONE logical model, not a list of proxy aliases: since the Sep-2026 web
    // unification the proxy serves the single `deepseek-v4.1-flash` model and
    // takes thinking / web search as request options (`thinking_enabled` /
    // `search_enabled`), NOT model ids. Listing proxy ids here re-introduced
    // the 3dllm alias axis ("chat" / "pro") in the picker.
    // (`@anchor:free-deepseek-single-model`)
    // (`@anchor:free-deepseek-real-model`)
    defaultModel: 'deepseek-v4.1-flash',
    models: ['deepseek-v4.1-flash'],
    supportsThinking: true,
    supportsSearch: true,
    maxContextLength: 64000,
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: true,
      contextCompaction: true,
      authRequired: false,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    // Every former proxy id (the 3dllm alias axis and the retired Expert tier)
    // is migrated to the single logical model on load: thinking / search are
    // options of that model, so keeping an alias would only rename the model.
    // (`@anchor:free-deepseek-real-model`)
    staleModelAliases: {
      'deepseek-chat': 'deepseek-v4.1-flash',
      'deepseek-v3': 'deepseek-v4.1-flash',
      'deepseek-default': 'deepseek-v4.1-flash',
      'deepseek-reasoner': 'deepseek-v4.1-flash',
      'deepseek-r1': 'deepseek-v4.1-flash',
      'deepseek-chat-search': 'deepseek-v4.1-flash',
      'deepseek-default-search': 'deepseek-v4.1-flash',
      'deepseek-reasoner-search': 'deepseek-v4.1-flash',
      'deepseek-r1-search': 'deepseek-v4.1-flash',
      'deepseek-expert': 'deepseek-v4.1-flash',
      'deepseek-expert-search': 'deepseek-v4.1-flash',
      'deepseek-v4-pro': 'deepseek-v4.1-flash',
      'deepseek-v4-flash': 'deepseek-v4.1-flash',
      'deepseek-coder': 'deepseek-v4.1-flash',
    },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    // Prompt channel: the proxy prompt-emulates tools; no `tools[]` on the wire.
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'prompt', wireToolShape: 'none' },
    prompt: { toolRules: '' },  // toolCallingFormat comes from the proxy profile
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'high', 'max'],
      },
      search: { executor: 'proxy' },
    },
  },
  '3dllm': {
    id: '3dllm',
    defaultModel: 'deepseek-chat',
    maxContextLength: 64000,
    // The proxy takes thinking/search as request options too, and executes
    // the search itself, emitting `sources`. (`@anchor:search-capability`)
    supportsThinking: true,
    supportsSearch: true,
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: true,
      contextCompaction: true,
      authRequired: false,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    staleModelAliases: { 'deepseek-web-v3': 'deepseek-chat' },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    // Prompt channel: the proxy prompt-emulates tools; no `tools[]` on the wire.
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'prompt', wireToolShape: 'none' },
    prompt: { toolRules: '' },  // Empty - toolCallingFormat in 3dllm.yaml is sufficient
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'high', 'max'],
      },
      search: { executor: 'proxy' },
    },
  },
  // Inception – a generic OpenAI‑compatible endpoint (no auth, streaming SSE)
  'inception': {
    id: 'inception',
    defaultModel: 'inception-default',
    maxContextLength: 64000,
    models: ['inception-default'],
    // OpenAI-compatible, no auth, streaming SSE; no provider-side session.
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: false,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    // Inception only text-parses tool calls (`extractToolCallFromText`); it does
    // not read `choices[].message.tool_calls`. (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'prompt', wireToolShape: 'none' },
    prompt: { toolRules: '' },
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      custom: {
        params: {
          thinking: { type: 'boolean', default: false },
          enable_thinking: { type: 'boolean', default: false },
          reasoning_effort: { type: 'string', default: 'high', models: ['o1', 'o1-mini', 'o3-mini'] },
        },
      },
    },
  },
  // OpenAI – official API with native tool calls, streaming, and vision support
  'openai': {
    id: 'openai',
    defaultModel: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com',
    maxContextLength: 128000,
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-3.5-turbo', 'o1', 'o1-mini'],
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    /**
     * OpenAI-compatible backends accept a thinking toggle even though the
     * official models ignore it; a gateway (e.g. a MaaS model studio) maps it
     * onto `enable_thinking`, so the switch must be offered.
     */
    supportsThinking: true,
    // No search backend: the client-side `web_search` tool has nothing to run
    // here, so an enabled toggle is reported and dropped by `CLI.callLLM`
    // rather than sent as a flag no endpoint understands.
    // Pricing per 1M tokens (gpt-4o-mini): $0.15 in / $0.60 out.
    pricing: { inputPer1k: 0.00015, outputPer1k: 0.0006 },
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1 },
    // Native function channel. (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    // Per-model tooling overrides (e.g. Atria-Dawn's prompt channel) are managed
    // in YAML: resources/providers/openai.yaml (providerCapabilities). (`@anchor:model-tooling`)
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'high', 'max'],
        modelOverrides: {
          'o1': { allowedEfforts: ['low', 'high', 'max'] },
          'o1-mini': { allowedEfforts: ['low', 'high', 'max'] },
          'o3-mini': { allowedEfforts: ['low', 'high', 'max'] },
          'Atria-Dawn': { allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
        },
      },
      vision: {
        supported: true,
        modelOverrides: {
          'gpt-4o': true,
          'gpt-4o-mini': true,
          'gpt-4-turbo': true,
          'gpt-3.5-turbo': false,
          'o1': true,
          'o1-mini': true,
          'o3-mini': true,
          'Atria-Dawn': false,
        },
      },
      search: { executor: 'none' },
      custom: {
        params: {
          reasoning: { type: 'string', default: 'high', models: ['o1', 'o1-mini', 'o3-mini'] },
          thinking: { type: 'boolean', default: false, models: ['Atria-Dawn'] },
          enable_thinking: { type: 'boolean', default: false, models: ['Atria-Dawn'] },
          reasoning_effort: { type: 'string', default: 'max', models: ['Atria-Dawn'] },
        },
      },
    },
  },
  // Atria — the Atria-Dawn agentic model (Shanghai AI Lab) behind an
  // OpenAI-compatible gateway. Native tool calling via function channel,
  // reasoning in `reasoning_content`, no search backend, no vision. The
  // built-in tool allow-list (`experimental_supported_tools`) is managed in
  // YAML: resources/providers/atria.yaml (providerCapabilities).
  // (`@anchor:provider-capability-overlay`)
  atria: {
    id: 'atria',
    defaultModel: 'Atria-Dawn',
    models: ['Atria-Dawn'],
    // Full-release context window; the gateway rejects max_tokens outside 1-65536.
    maxContextLength: 512000,
    baseUrl: 'https://discovery-api.intern-ai.org.cn/v1',
    transport: {
      // Streaming enabled: SSE frames carry reasoning in `reasoning_content`
      // channel (already parsed by cliIntegration.ts) and tool calls in
      // `tool_calls` (native OpenAI-functions shape). Toggle
      // `providers.atria.model.stream` in Settings → Providers to disable SSE.
      // (@anchor:atria-stream-default)
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      chatEndpoint: '/chat/completions',
      healthEndpoint: '/models',
    },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 65536, topP: 0.95 },
    supportsThinking: true,
    // Native function channel: `choice.message.tool_calls` (Atria-Dawn gateway
    // emits native `tool_calls`; no prompt-channel text-JSON parsing needed).
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      vision: { supported: false },
      search: { executor: 'none' },
      custom: {
        params: {
          thinking: { type: 'boolean', default: false, models: ['Atria-Dawn'] },
          enable_thinking: { type: 'boolean', default: false, models: ['Atria-Dawn'] },
          // Default effort is `low`: Atria-Dawn's streaming path puts follow-up
          // turns in the reasoning channel, and excessive depth makes it
          // narrate instead of emitting tool calls (session-log finding).
          reasoning_effort: { type: 'string', default: 'low', models: ['Atria-Dawn'] },
        },
      },
    },
  },
  // OpenRouter — the OpenAI-compatible gateway behind Kilo's free tier
  // ("Auto Free routes to the best available free models on OpenRouter",
  // https://kilo.ai/docs/getting-started/using-kilo-for-free#free-agentic-usage).
  // Custom-model pattern (https://kilo.ai/docs/code-with-ai/agents/custom-models):
  // one endpoint, Bearer key, `vendor/model` ids with `:free` variants. The
  // declarative definition lives in resources/providers/openrouter.yaml
  // (`openAi: true`); the free models list is the picker seed — any other
  // OpenRouter model can be added via `providers.openrouter.modelProfiles`.
  // (`@doc:README.md#providers`)
  openrouter: {
    id: 'openrouter',
    defaultModel: 'meta/muse-ember-1.1:free',
    // Verified 2026-12-14 against GET https://openrouter.ai/api/v1/models:
    // free (`:free`) variants whose `supported_parameters` include `tools`.
    // Free ids rotate as providers change promotional periods — user-declared
    // `modelProfiles` entries always win over this seed list.
    models: [
      'meta/muse-ember-1.1:free',
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'recursive/flint-v1.1:free',
      '~recursive/flint-latest:free',
      'liquid/lfm-3-1.7b:free',
      'scaledown/toolcall:free',
    ],
    // Smallest context among the seed models; the profile-level limit drives
    // compaction, so it must not exceed what every seed model serves. (The
    // default model itself advertises 1M, but a 256k seed must not overflow.)
    maxContextLength: 256000,
    baseUrl: 'https://openrouter.ai/api/v1',
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      // authRequired stays true so the Settings UI shows the API-key field —
      // but the key is optional in practice: the YAML declares
      // `bearer-optional` (free models are used keylessly) and both transports
      // tolerate an empty key. A free account key improves reliability
      // (keyless chat calls currently 401 upstream).
      authRequired: true,
      chatEndpoint: '/chat/completions',
      healthEndpoint: '/models',
    },
    // Seed models are the free (`:free`) tier — no per-token cost to cap.
    // Paid models a user adds via modelProfiles are not metered either, so
    // pricing stays null (same treatment as the other gateways).
    pricing: null,
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1 },
    supportsThinking: true,
    // Native function channel: OpenRouter forwards `tools[]` and returns
    // `tool_calls` for tool-capable models; the TEXT-JSON prompt contract
    // (resources/provider-prompts/openrouter.yaml) covers models that don't.
    // (`@anchor:tooling-descriptor`)
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      vision: { supported: false },
      search: { executor: 'none' },
    },
  },
  // Kilo Gateway — the gateway behind Kilo's own Auto Free tier. Unlike
  // direct OpenRouter (which 401s keyless chat calls since 2026), the gateway
  // accepts keyless calls for free models (auth docs: Authorization required
  // "unless free model") — verified live 2026-12-14: `kilo-auto/free` served
  // by `meta/muse-ember-1.1:free` at cost 0 with no key. Declarative
  // definition in resources/providers/kilo.yaml (`bearer-optional`): a Kilo
  // API key (settings or KILO_API_KEY) is sent only when configured and is
  // needed for paid models. (`@doc:README.md#providers`)
  kilo: {
    id: 'kilo',
    defaultModel: 'kilo-auto/free',
    // Free / auto-routing ids verified keyless against GET /models
    // (2026-12-14). User-declared `modelProfiles` always win.
    models: [
      'kilo-auto/free',
      'kilo-auto/efficient',
      'kilo-auto/frontier',
      'kilo-auto/balanced',
      'kilo-auto/small',
      'openrouter/free',
      'meta/muse-ember-1.1:free',
      'recursive/flint-v1.1:free',
      'scaledown/toolcall:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      '~z-ai/glm-latest:free',
      'z-ai/glm-5.3:free',
      'upstage/solar-mini-4-5-free',
      'tencent/hy3',
    ],
    maxContextLength: 256000,
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    transport: {
      streaming: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      // true keeps the Settings key field visible; the key itself is optional
      // for free models (`bearer-optional` in the YAML, both transports
      // tolerate an empty key — see the openrouter entry).
      authRequired: true,
      chatEndpoint: '/chat/completions',
      healthEndpoint: '/models',
    },
    // Seed models are the free tier — no per-token cost to cap.
    pricing: null,
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1 },
    supportsThinking: true,
    tooling: { functionChannel: 'native', wireToolShape: 'openai-functions' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
    capabilities: {
      reasoning: {
        supported: true,
        defaultEffort: 'high',
        allowedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      vision: { supported: false },
      search: { executor: 'none' },
    },
  },
};

export function getProviderProfile(providerId: string): ProviderProfile {
  // Normalize alias ids ('3d-llm' -> '3dllm') so lookups don't silently fall back to ollama.
  const key = (providerId in PROVIDER_PROFILES ? providerId : providerId.replace(/-/g, '')) as ProviderId;
  const base = PROVIDER_PROFILES[key] ?? PROVIDER_PROFILES.ollama;
  // YAML-managed overlay: a capability file may override individual fields
  // (e.g. `capabilities.experimentalSupportedTools`) while the hardcoded
  // profile stays the base. No overlay registered -> base is returned as-is.
  // (`@anchor:provider-capability-overlay`)
  return applyProviderOverlay(base);
}

/**
 * Split a `provider:model` id (e.g. `3dllm:deepseek-chat`) into its parts.
 * Returns an empty `baseProvider` for a plain model id. The `default` sentinel
 * (`ollama:default`) means "no explicit choice" and yields an empty model.
 * (`@anchor:selected-model-routing`)
 */
export function splitProviderModelId(modelId: string): { baseProvider: string; model: string } {
  const raw = (modelId || '').trim();
  const idx = raw.indexOf(':');
  if (idx <= 0) return { baseProvider: '', model: raw };
  // A bare gateway model id (`vendor/model:free`, OpenRouter) also contains a
  // ':' — but its pre-colon segment carries a '/' (or '.'), which no provider
  // id ever does. Only a prefix spelled like a provider id is a composite.
  const prefix = raw.slice(0, idx);
  if (prefix.includes('/') || prefix.includes('.')) return { baseProvider: '', model: raw };
  const baseProvider = getProviderProfile(prefix).id;
  const model = raw.slice(idx + 1);
  return { baseProvider, model: model === 'default' ? '' : model };
}

/**
 * One provider's settings block in `.vscode/i2-vision-settings.json`. Only the
 * fields the reconciliation owns are typed; everything else is preserved.
 */
export interface ProviderSettingsBlock {
  url?: { baseUrl?: string; [key: string]: unknown };
  authentication?: Record<string, unknown>;
  model?: {
    model?: string;
    temperature?: number;
    contextLength?: number;
    thinkingEnabled?: boolean;
    searchEnabled?: boolean;
    stream?: boolean;
    [key: string]: unknown;
  };
  modelProfiles?: unknown;
  rateLimiting?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ProviderSettingsReconcileResult {
  /** Provider ids whose settings block was rewritten. */
  changedProviders: string[];
  /** New settings record; the same object when nothing changed. */
  settings: Record<string, unknown>;
}

/**
 * Map a stored model id onto what `profile` actually serves: a live id stays,
 * a deprecated alias follows `staleModelAliases`, and anything else falls back
 * to `defaultModel` when the profile declares a fixed list. An empty id takes
 * the profile default. (`@anchor:provider-settings-reconcile`)
 */
export function reconcileModelId(profile: ProviderProfile, storedModelId: unknown): string {
  const id = typeof storedModelId === 'string' ? storedModelId.trim() : '';
  if (!id) return profile.defaultModel;
  const alias = profile.staleModelAliases?.[id];
  if (alias) return alias;
  if (profile.models && profile.models.length > 0 && !profile.models.includes(id)) {
    return profile.defaultModel;
  }
  return id;
}

/** `modelProfiles` is an array in the JSON but a JSON string in the panel. */
export function parseModelProfiles(value: unknown): Array<{ id?: unknown; model?: unknown }> {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw : [];
}

export function serializeModelProfiles(profiles: Array<{ id?: unknown; model?: unknown }>): string {
  return JSON.stringify(profiles);
}

/**
 * Rewrite `providers.<id>` onto what its profile declares. This keeps the
 * settings file, the Settings panel and the runtime naming the same model:
 * the JSON is the second place a provider's model is declared and the agent's
 * own stale-id repair only touches `.vision-ai/*-agent.yaml`.
 * (`@anchor:provider-settings-reconcile`)
 */
export function reconcileProviderSettings(settings: Record<string, unknown>): ProviderSettingsReconcileResult {
  const providers = settings?.providers as Record<string, ProviderSettingsBlock> | undefined;
  if (!providers || typeof providers !== 'object') {
    return { changedProviders: [], settings };
  }

  const nextProviders: Record<string, ProviderSettingsBlock> = {};
  const changedProviders: string[] = [];

  for (const [providerId, stored] of Object.entries(providers)) {
    // Existence is checked against the base inventory (getProviderProfile falls
    // back to ollama for unknown ids, which must not happen here). Known ids are
    // then read through the merged view so a YAML overlay's capabilities apply.
    if (!(providerId in PROVIDER_PROFILES) || !stored || typeof stored !== 'object') {
      nextProviders[providerId] = stored;
      continue;
    }
    const profile = getProviderProfile(providerId);

    const before = JSON.stringify(stored);
    const block: ProviderSettingsBlock = { ...stored };
    const model = { ...(block.model ?? {}) };

    model.model = reconcileModelId(profile, model.model);
    if (model.temperature === undefined) model.temperature = profile.modelDefaults.temperature;
    if (model.contextLength === undefined) model.contextLength = profile.maxContextLength;
    // Default search/thinking from YAML capabilities so Settings UI reflects provider intent
    if (model.searchEnabled === undefined) {
      const searchExec = profile.capabilities?.search?.executor;
      model.searchEnabled = searchExec !== undefined && searchExec !== 'none';
    }
    if (model.thinkingEnabled === undefined) {
      model.thinkingEnabled = profile.capabilities?.reasoning?.supported === true;
    }
    if (model.stream === undefined) model.stream = profile.transport.streaming;
    
    // Validate reasoningEffort against capabilities
    const caps = profile.capabilities;
    if (caps?.reasoning?.supported && model.reasoningEffort !== undefined) {
      const allowed = caps.reasoning.allowedEfforts || ['none', 'low', 'high', 'max'];
      const modelOverrides = caps.reasoning.modelOverrides?.[model.model];
      const effectiveAllowed = modelOverrides?.allowedEfforts || allowed;
      const effort = model.reasoningEffort as ReasoningEffort;
      if (!effectiveAllowed.includes(effort)) {
        model.reasoningEffort = caps.reasoning.defaultEffort ?? 'high';
      }
    }
    if (caps?.reasoning?.supported && model.reasoningEffort === undefined) {
      model.reasoningEffort = caps.reasoning.defaultEffort ?? 'high';
    }
    
    // Validate vision against capabilities
    if (caps?.vision?.supported && model.vision !== undefined) {
      const visionOverride = caps.vision.modelOverrides?.[model.model];
      if (visionOverride === false) {
        model.vision = false;
      }
    }
    if (caps?.vision?.supported && model.vision === undefined) {
      model.vision = false; // default off
    }
    
    // Validate custom params against capabilities
    if (caps?.custom?.params) {
      for (const [paramName, paramCap] of Object.entries(caps.custom.params)) {
        const modelSupports = !paramCap.models || paramCap.models.includes(model.model);
        if (modelSupports && model[paramName] === undefined && paramCap.default !== undefined) {
          model[paramName] = paramCap.default;
        }
      }
    }
    
    block.model = model;

    // A `modelProfiles` entry is a user-defined custom profile: its `model`
    // field may legitimately name any model served via a custom baseUrl, so
    // only stale-alias migration is applied here — never the defaultModel
    // fallback that `reconcileModelId()` uses for the provider's active model.
    if (block.modelProfiles !== undefined) {
      const profiles = parseModelProfiles(block.modelProfiles);
      let profilesChanged = false;
      const fixed = profiles.map((entry) => {
        const stored = entry.model;
        const id = typeof stored === 'string' ? stored.trim() : '';
        let nextModel: unknown = id;
        if (id && profile.staleModelAliases?.[id]) {
          nextModel = profile.staleModelAliases[id];
        }
        if (nextModel !== stored) profilesChanged = true;
        return nextModel === stored ? entry : { ...entry, model: nextModel };
      });
      if (profilesChanged) {
        block.modelProfiles = Array.isArray(block.modelProfiles)
          ? fixed
          : serializeModelProfiles(fixed);
      }
    }

    if (JSON.stringify(block) !== before) changedProviders.push(providerId);
    nextProviders[providerId] = block;
  }

  if (changedProviders.length === 0) {
    return { changedProviders, settings };
  }
  return {
    changedProviders,
    settings: { ...settings, providers: { ...providers, ...nextProviders } },
  };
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
  return profile.prompt?.toolRules;
}

/**
 * The rule to add on a search turn, if any. `searchEnabled === false` or a
 * `none` backend yields `undefined`, so a provider without search never claims
 * web access. (`@anchor:search-capability`)
 */
export function getSearchTurnRule(profile: ProviderProfile, searchEnabled: boolean): string | undefined {
  if (!searchEnabled) return undefined;
  const executor = getSearchExecutor(profile);
  if (executor === 'none') return undefined;
  return profile.capabilities?.search?.systemRule ?? SEARCH_TURN_RULES[executor];
}

/**
 * Validate the tooling/search descriptors so an inconsistent profile fails at
 * load instead of degrading silently mid-turn. Returns the problems found; the
 * module logs them and the test suite asserts the list is empty.
 * (`@anchor:tooling-descriptor`)
 */
export function validateProviderProfiles(): string[] {
  const problems: string[] = [];
  for (const [id, profile] of Object.entries(PROVIDER_PROFILES) as [string, ProviderProfile][]) {
    const tooling = getTooling(profile);
    if (tooling.functionChannel === 'native' && tooling.wireToolShape !== 'openai-functions') {
      problems.push(`${id}: native function channel needs 'openai-functions' wire shape`);
    }
    if (tooling.functionChannel !== 'native' && tooling.wireToolShape === 'openai-functions') {
      problems.push(`${id}: 'openai-functions' wire shape without a native function channel`);
    }
    const executor = getSearchExecutor(profile);
    const search = profile.capabilities?.search;
    if (executor === 'server' && !(search?.serverTools?.length)) {
      problems.push(`${id}: server executor without serverTools`);
    }
    if (executor !== 'server' && search?.serverTools?.length) {
      problems.push(`${id}: serverTools declared for a non-server executor`);
    }
    if (executor === 'client' && tooling.wireToolShape !== 'openai-functions') {
      problems.push(`${id}: client search executor needs a function-tool wire shape`);
    }
    if (search?.coexistWithFunctions && tooling.wireToolShape !== 'openai-functions') {
      problems.push(`${id}: coexistWithFunctions needs a function-tool wire shape`);
    }
  }
  return problems;
}

/** Logged once at module load; `validateProviderProfiles()` is the source. */
const PROFILE_PROBLEMS = validateProviderProfiles();
if (PROFILE_PROBLEMS.length > 0) {
  // eslint-disable-next-line no-console
  console.warn('[ProviderProfile] inconsistent tooling/search descriptors:\n' + PROFILE_PROBLEMS.join('\n'));
}

/** Stable marker around the search-turn rule so re-injection can replace it. */
export const SEARCH_TURN_RULE_BEGIN = '<!-- i2vision:search-turn:begin -->';
export const SEARCH_TURN_RULE_END = '<!-- i2vision:search-turn:end -->';

/** Wrap a search-turn rule in the replaceable block delimiters. */
export function wrapSearchTurnRule(rule: string): string {
  return `${SEARCH_TURN_RULE_BEGIN}\n${rule}\n${SEARCH_TURN_RULE_END}`;
}

/**
 * Remove a previously injected search-turn block, if any. Returns the input
 * unchanged when the block is absent. Idempotent, so callers can strip before
 * deciding whether the current turn still needs it. (`@anchor:search-capability`)
 */
export function stripSearchTurnRule(text: string): string {
  const begin = text.indexOf(SEARCH_TURN_RULE_BEGIN);
  if (begin < 0) return text;
  const end = text.indexOf(SEARCH_TURN_RULE_END, begin);
  const tail = end < 0 ? '' : text.slice(end + SEARCH_TURN_RULE_END.length);
  const head = text.slice(0, begin).trimEnd();
  const rest = tail.replace(/^\s*\n/, '').trim();
  return [head, rest].filter(Boolean).join('\n\n');
}
