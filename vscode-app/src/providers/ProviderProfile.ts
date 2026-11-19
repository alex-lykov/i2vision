import type { LLMProviderCapabilities } from '../types/provider-types';
import { DEEPSEEK_MODELS } from './deepseek/DeepSeekModels';

export type ProviderId = 'mistral' | 'ollama' | 'deepseek' | 'free-deepseek' | '3dllm' | 'inception' | 'openai';

/**
 * The transport-level part of `LLMProviderCapabilities` — everything the agent
 * loop needs that does not come from the profile's own top-level fields.
 */
export type ProviderProfileCapabilities = Pick<
  LLMProviderCapabilities,
  'streaming' | 'nativeToolCalls' | 'structuredMessages' | 'sessionManagement'
  | 'contextCompaction' | 'authRequired' | 'chatEndpoint' | 'healthEndpoint'
  | 'maxContextLength' | 'pricing' | 'defaultModel' | 'staleModelAliases'
>;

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

/** Which search implementation a provider profile exposes. (`@anchor:search-capability`) */
export type SearchBackendKind = 'proxy-sources' | 'server-tools' | 'none';

/** Server-tool names a provider may declare in `tools`. (`@anchor:search-capability`) */
export type ProviderServerToolName = 'deepseek_web_search' | 'deepseek_read_url';

/**
 * Declarative search capability. (`@anchor:search-capability`)
 *
 * - `proxy-sources` — the proxy runs the search and returns `sources` on the
 *   response (client just renders them).
 * - `server-tools`  — the provider's API runs its own server tools; the model
 *   decides when to search and the request must not carry function tools.
 * - `none`          — the provider cannot search at all; `web_search` is hidden.
 */
export interface ProviderSearchConfig {
  backend: SearchBackendKind;
  /** Only meaningful when `backend === 'server-tools'`. */
  serverTools?: ProviderServerToolName[];
  /**
   * One-line capability statement injected into the prompt **only on search
   * turns**. Without it the model reasons from the workspace tool catalog
   * (file / git / terminal / build) and concludes it has no web access, even
   * though the request carries search. (`@anchor:search-capability`)
   */
  systemRule?: string;
}

/**
 * What the model is told on a turn where search is enabled. Phrased to fit both
 * backends: on `proxy-sources` the provider searches for the answer itself, on
 * `server-tools` the model's own search tool runs on the API side. Either way
 * the model must not answer "I have no web access".
 *
 * Phrasing matters: the workspace tool rules say "use only tools that are
 * currently available", and that sentence is what made a search turn answer
 * "none of the tools in this workspace can fetch it". The rule therefore
 * positively instructs the model to answer web-fact questions itself instead of
 * deferring to the user. (`@anchor:search-capability`)
 */
export const SEARCH_TURN_RULES: Record<Exclude<SearchBackendKind, 'none'>, string> = {
  'server-tools':
    'WEB SEARCH IS ON for this turn. The service has already enabled web search ' +
    '(`deepseek_web_search`, `deepseek_read_url`) for this request: searching needs ' +
    'no function call from you and no confirmation from the user, and the service ' +
    'decides when it runs. So when the question depends on current facts ' +
    '(weather, prices, news, releases, documentation changes), answer it — never ' +
    'reply that you have no web access and never tell the user to check a site ' +
    'themselves. Thinking is enabled this turn, so search runs as deep thinking ' +
    'search over several steps; state what you searched for and cite the URLs.',
  'proxy-sources':
    'WEB SEARCH IS ON for this turn: the service runs the search for this request ' +
    'and returns the findings with the answer — it needs no function call from you ' +
    'and no confirmation from the user. When the question depends on current ' +
    'facts (weather, prices, news, releases, documentation changes), answer it ' +
    'from that search; never reply that you have no web access and never tell the ' +
    'user to check a site themselves.',
};

/**
 * Resolve a profile's search backend. `undefined` / legacy `supportsSearch`
 * fall back to the pre-T12 semantics so old configs keep working. (`@anchor:search-capability`)
 */
export function getSearchBackend(profile: ProviderProfile): SearchBackendKind {
  if (profile.search) return profile.search.backend;
  return profile.supportsSearch ? 'proxy-sources' : 'none';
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
   * @deprecated Superseded by `search.backend` (`@anchor:search-capability`). Kept only for
   * backward compatibility with older configs and readers; the search
   * descriptor below is the single source of truth.
   */
  supportsSearch?: boolean;
  /**
   * Declarative search capability — which backend satisfies the generic
   * `web_search` capability for this provider. `undefined` behaves like
   * `{ backend: 'none' }`. No provider-name branch is needed downstream.
   * (`@anchor:search-capability`)
   */
  search?: ProviderSearchConfig;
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
    maxContextLength: 32000,
    models: ['mistral-tiny', 'mistral-small', 'mistral-medium', 'mistral-large', 'mistral-embed'],
    transport: {
      streaming: false,
      nativeToolCalls: true,
      structuredMessages: false,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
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
    transport: {
      streaming: false,
      nativeToolCalls: false,
      structuredMessages: false,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: false,
      chatEndpoint: '/api/generate',
      healthEndpoint: '/api/tags',
    },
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
    search: { backend: 'server-tools', serverTools: ['deepseek_web_search', 'deepseek_read_url'] },
    maxContextLength: 1000000,
    // Must stay in sync with DeepSeekProvider.getCapabilities(): native
    // tool_calls, structured messages, stateless, `/chat/completions`.
    // (`@anchor:deepseek-official-routing`)
    transport: {
      streaming: true,
      nativeToolCalls: true,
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
    toolPolicy: { mode: 'native' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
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
    // The proxy executes the search and emits `sources`. (`@anchor:search-capability`)
    search: { backend: 'proxy-sources' },
    maxContextLength: 64000,
    transport: {
      streaming: true,
      nativeToolCalls: false,  // Proxy prompt-emulates tools; inject into system prompt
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
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },  // toolCallingFormat comes from the proxy profile
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
  '3dllm': {
    id: '3dllm',
    defaultModel: 'deepseek-chat',
    maxContextLength: 64000,
    // The proxy takes thinking/search as request options too, and executes
    // the search itself, emitting `sources`. (`@anchor:search-capability`)
    supportsThinking: true,
    supportsSearch: true,
    search: { backend: 'proxy-sources' },
    transport: {
      streaming: true,
      nativeToolCalls: false,  // Proxy prompt-emulates tools; inject into system prompt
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
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },  // Empty - toolCallingFormat in 3dllm.yaml is sufficient
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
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
      nativeToolCalls: false,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: false,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    },
    pricing: null,
    modelDefaults: { temperature: 0.2, maxTokens: 4096, topP: 0.95 },
    toolPolicy: { mode: 'prompt', promptRules: '' },
    prompt: { toolRules: '' },
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
  // OpenAI – official API with native tool calls, streaming, and vision support
  'openai': {
    id: 'openai',
    defaultModel: 'gpt-4o-mini',
    maxContextLength: 128000,
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-3.5-turbo', 'o1', 'o1-mini'],
    transport: {
      streaming: true,
      nativeToolCalls: true,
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
    search: { backend: 'none' },
    // Pricing per 1M tokens (gpt-4o-mini): $0.15 in / $0.60 out.
    pricing: { inputPer1k: 0.00015, outputPer1k: 0.0006 },
    modelDefaults: { temperature: 0.7, maxTokens: 4096, topP: 1 },
    toolPolicy: { mode: 'native' },
    prompt: {},
    sessionPolicy: { compactionThreshold: 0.9, resetOnProviderChange: RESET_SESSION },
  },
};

export function getProviderProfile(providerId: string): ProviderProfile {
  // Normalize alias ids ('3d-llm' -> '3dllm') so lookups don't silently fall back to ollama.
  const key = (providerId in PROVIDER_PROFILES ? providerId : providerId.replace(/-/g, '')) as ProviderId;
  return PROVIDER_PROFILES[key] ?? PROVIDER_PROFILES.ollama;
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
  const baseProvider = getProviderProfile(raw.slice(0, idx)).id;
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
    const profile = PROVIDER_PROFILES[providerId as ProviderId];
    if (!profile || !stored || typeof stored !== 'object') {
      nextProviders[providerId] = stored;
      continue;
    }

    const before = JSON.stringify(stored);
    const block: ProviderSettingsBlock = { ...stored };
    const model = { ...(block.model ?? {}) };

    model.model = reconcileModelId(profile, model.model);
    if (model.temperature === undefined) model.temperature = profile.modelDefaults.temperature;
    if (model.contextLength === undefined) model.contextLength = profile.maxContextLength;
    if (model.thinkingEnabled === undefined) model.thinkingEnabled = false;
    if (model.searchEnabled === undefined) model.searchEnabled = false;
    if (model.stream === undefined) model.stream = profile.transport.streaming;
    block.model = model;

    // A `modelProfiles` entry must name a model this provider serves; keeping a
    // stale alias there re-pins the picker to an id the profile retired.
    if (block.modelProfiles !== undefined) {
      const profiles = parseModelProfiles(block.modelProfiles);
      let profilesChanged = false;
      const fixed = profiles.map((entry) => {
        const nextModel = reconcileModelId(profile, entry.model);
        if (nextModel !== entry.model) profilesChanged = true;
        return nextModel === entry.model ? entry : { ...entry, model: nextModel };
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
  return profile.prompt?.toolRules ?? profile.toolPolicy.promptRules;
}

/**
 * The rule to add on a search turn, if any. `searchEnabled === false` or a
 * `none` backend yields `undefined`, so a provider without search never claims
 * web access. (`@anchor:search-capability`)
 */
export function getSearchTurnRule(profile: ProviderProfile, searchEnabled: boolean): string | undefined {
  if (!searchEnabled) return undefined;
  const search = profile.search;
  if (!search || search.backend === 'none') return undefined;
  return search.systemRule ?? SEARCH_TURN_RULES[search.backend];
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
