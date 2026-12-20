/**
 * SessionManager - Provider-agnostic interface for managing LLM session lifecycle.
 *
 * Different providers have different session semantics:
 * - Ollama / DeepSeek: stateless per-request (no-op)
 * - 3D LLM proxy: session-based with TTL and message limits
 *
 * Implementations handle provider-specific session discovery, reset,
 * message compaction, and health monitoring.
 */

import { getProviderProfile } from '../providers/ProviderProfile';

export interface ProxySessionState {
  /** Proxy-assigned session identifier */
  id: string | null;

  /** Messages consumed in this session */
  messageCount: number;

  /** Session creation timestamp */
  createdAt: number;

  /** Upstream account identifier (if available) */
  accountId: string | null;

  /** Last known history buffer from proxy */
  history: Array<{ user: string; assistant: string }>;

  /** Number of auto-continuations detected */
  continuityCounter: number;

  /** Retry / reset attempts this session */
  retryAttempts: number;

  /** Token usage tracking */
  tokenUsage?: {
    prompt: number;
    completion: number;
    total: number;
    lastUpdated: number;
  };

  /** Context exhaustion flags */
  contextExhausted?: boolean;
  lastContextWarning?: number;
}

export interface SessionHealth {
  healthy: boolean;
  /** Provider-specific diagnostics */
  diagnostics: Record<string, any>;
  warnings: string[];
}

export interface SessionLimits {
  maxMessages: number;
  ttlMs: number;
  maxPromptChars: number;
  maxHistoryLength: number;
  maxHistoryChars: number;

  /** Token-based compaction thresholds (Phase 2 optimization) */
  maxPromptTokens?: number;       // Trigger compaction when prompt exceeds this
  targetPromptTokens?: number;    // Compact down to this many tokens

  /** Proactive reset triggers (before hard limits) */
  autoResetTriggers: {
    messageCount: number;
    ageMinutes: number;
    continuationLimit: number;
    tokenUsagePercentage?: number;
    maxTokenUsage?: number;
  };
}

export interface SessionManager {
  /** Human-readable name */
  readonly name: string;

  /** Provider this manager serves */
  readonly provider: string;

  /** Configure with provider-specific base URL and optional overrides */
  configure(baseUrl: string, limits?: Partial<SessionLimits>): void;

  /** Discover current session state from provider */
  syncSession(agentId: string): Promise<void>;

  /** Get the currently known session state (null if not yet synced) */
  getSessionState(): ProxySessionState | null;

  /** Get the configured limits */
  getLimits(): SessionLimits | null;

  /** Check provider health */
  checkHealth(): Promise<SessionHealth>;

  /**
   * Proactively manage messages before sending.
   * Returns potentially compacted / restructured messages.
   */
  manageMessages<T extends { role: string; content: string }>(messages: T[]): Promise<T[]>;

  /** Reset the upstream session */
  resetSession(agentId: string): Promise<boolean>;

  /** Record that an auto-continuation occurred */
  recordContinuation(): void;

  /** Record that a retry was needed */
  recordRetry(): void;

  /** Estimate how many messages remain before auto-reset */
  getMessagesRemaining(): number | null;

  /** Estimate time remaining before TTL expiry */
  getTimeRemaining(): number | null;

  /** Serialize state for persistence */
  serialize(): object;

  /** Deserialize state from persisted data */
  deserialize(data: any): void;
}

/**
 * NullSessionManager - No-op implementation for stateless providers
 * (Ollama, standard DeepSeek, OpenAI, etc.)
 */
export class NullSessionManager implements SessionManager {
  readonly name = 'Null';
  readonly provider: string;

  constructor(provider: string) {
    this.provider = provider;
  }

  configure(): void { /* no-op */ }

  async syncSession(): Promise<void> { /* no-op */ }

  getSessionState(): null { return null; }

  getLimits(): null { return null; }

  async checkHealth(): Promise<SessionHealth> {
    return { healthy: true, diagnostics: {}, warnings: [] };
  }

  async manageMessages<T extends { role: string; content: string }>(messages: T[]): Promise<T[]> { return messages; }

  async resetSession(): Promise<boolean> { return true; }

  recordContinuation(): void { /* no-op */ }

  recordRetry(): void { /* no-op */ }

  getMessagesRemaining(): null { return null; }

  getTimeRemaining(): null { return null; }

  serialize(): object { return { provider: this.provider }; }

  deserialize(): void { /* no-op */ }
}

/** The subset of settings the session URL depends on. */
export interface SessionUrlSettings {
  proxy?: { baseUrl?: string };
  deepseek?: { baseUrl?: string };
  mistral?: { baseUrl?: string };
  inception?: { baseUrl?: string };
  /** Normalized provider blocks (`.vscode/i2-vision-settings.json` `providers.<id>`). */
  providers?: Record<string, { url?: { baseUrl?: string } } | undefined>;
}

/**
 * The backend URL a provider talks to, resolved from settings by profile id.
 *
 * This used to be two divergent `switch (provider)` ladders (AgentBridge had
 * `3d-llm` pointed at the *mistral* URL). Returning `undefined` means "use the
 * provider's own default" — for Ollama that is the local daemon, whose settings
 * URL is not a proxy.
 * (`@anchor:session-manager-routing`)
 */
export function resolveProviderBaseUrl(providerId: string, settings: SessionUrlSettings): string | undefined {
  const profile = getProviderProfile(providerId);
  const fromProviders = settings.providers?.[profile.id]?.url?.baseUrl;
  if (fromProviders) return fromProviders;
  switch (profile.id) {
    case '3dllm':
    case 'free-deepseek':
      // Both are the FreeDeepseekAPI / WebDeepSeek proxy.
      return settings.proxy?.baseUrl;
    case 'deepseek':
      // Official API — never the proxy.
      return settings.deepseek?.baseUrl;
    case 'mistral':
      return settings.mistral?.baseUrl;
    case 'inception':
      return settings.inception?.baseUrl;
    case 'ollama':
    default:
      return undefined;
  }
}

/**
 * Factory that creates the right SessionManager for a provider.
 */
export function createSessionManager(provider: string, baseUrl?: string): SessionManager {
  // The provider profile decides whether the backend keeps session state —
  // including for id spellings that are not profile keys ('3d-llm'). A base URL
  // alone does not imply a proxy: pointing the proxy manager at api.deepseek.com
  // made its `/v1/sessions` probe answer 401 and reported every turn as
  // "Session unhealthy". (`@anchor:session-manager-routing`)
  if (getProviderProfile(provider).transport.sessionManagement) {
    const { ProxySessionManager } = require('./ProxySessionManager');
    const mgr = new ProxySessionManager();
    if (baseUrl) mgr.configure(baseUrl);
    return mgr;
  }
  return new NullSessionManager(provider);
}
