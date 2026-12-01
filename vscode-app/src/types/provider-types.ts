/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Type definitions for LLM providers
 */

/**
 * A single web source returned by a search backend (proxy `sources` or a
 * server-tool result). Rendered by the search-card. (`@anchor:search-capability`)
 */
export interface WebSource {
  title: string;
  url: string;
  /** Short snippet/summary when the backend provides one. */
  snippet?: string;
  /** Source site name (e.g. domain) when available. */
  site?: string;
}

/**
 * One server-tool invocation echoed by the provider's API (e.g.
 * `deepseek_web_search`). The client never executes these; it renders
 * `sources` and MUST pass the whole record back unchanged on the next turn
 * so the API can pair it with its result. (`@anchor:search-capability`)
 */
export interface ServerToolCall {
  /** Server tool name, e.g. 'deepseek_web_search' | 'deepseek_read_url'. */
  name: string;
  /** API-assigned call id used to pair with the result turn. */
  id?: string;
  /** 'search' | 'read' | provider-specific action label. */
  kind?: string;
  /** The action/query the model issued (search query or URL). */
  action?: string;
  /** Sources discovered by this call. */
  sources?: WebSource[];
  /** Provider signature that must be echoed back verbatim. */
  signature?: string;
  /** Raw provider payload, preserved for exact round-trip. */
  raw?: any;
}

/**
 * A citation annotation linking a span of the assistant answer to a source.
 * Round-tripped unchanged alongside `server_tool_calls`. (`@anchor:search-capability`)
 */
export interface MessageAnnotation {
  /** Index into the assistant text where the citation starts. */
  start?: number;
  /** Index into the assistant text where the citation ends. */
  end?: number;
  /** The cited URL. */
  url: string;
  /** Human-readable title of the cited source. */
  title?: string;
  /** Raw provider payload, preserved for exact round-trip. */
  raw?: any;
}

export interface LLMMessage {
  role: string;
  content: string;
  /**
   * Assistant thinking trace. DeepSeek REQUIRES it to be echoed back on every
   * assistant turn when `tools` is sent, otherwise the request fails with 400.
   * (`@anchor:reasoning-round-trip`)
   */
  reasoning_content?: string;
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
   * Server-tool invocations produced by the provider's API (e.g. DeepSeek's
   * `deepseek_web_search`). Unlike `tool_calls` these are executed server-side;
   * the client never fulfils them and MUST echo them back unchanged on the
   * next turn so the API can pair them with their results. (`@anchor:search-capability`)
   */
  server_tool_calls?: ServerToolCall[];
  /**
   * Citation annotations attached to the assistant message (maps a span of the
   * answer back to a source). Round-tripped unchanged alongside
   * `server_tool_calls`. (`@anchor:search-capability`)
   */
  annotations?: MessageAnnotation[];
}

export type Message =
  | { type: 'thinkingChunk'; text: string }
  | { type: 'thinkingComplete' }
  | { type: 'assistantChunk'; text: string }
  | { type: 'assistantComplete' };

export interface LLMRequest {
  prompt: string;
  model?: string;
  /** Structured messages array — preferred over flat prompt string when available */
  messages?: LLMMessage[];
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  timeoutSeconds?: number;
  tools?: any[]; // Tool definitions for function calling
  random_seed?: number; // Random seed for reproducibility
  /** Enable extended thinking / reasoning mode (provider-specific) */
  thinking?: boolean;
  /** Enable web/search augmentation (provider-specific) */
  search?: boolean;
  /** Enable vision / image understanding (provider-specific) */
  vision?: boolean;
  [key: string]: any; // Allow provider-specific options
}

export interface LLMResponse {
  text: string;
  model: string;
  provider: string;
  /** Reasoning trace, typically from reasoning-capable models */
  reasoning?: string;
  /** Structured tool calls when the provider returns function calls */
  tool_calls?: {
    id: string;
    type?: string;
    function: {
      name: string;
      arguments: string;
    };
  }[];
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens?: number;
  };
  /**
   * Server-tool invocations the provider executed during this turn
   * (`deepseek_web_search` / `deepseek_read_url`). Distinct from `tool_calls`:
   * the agent loop must NOT try to run these — it renders their `sources` and
   * feeds citations into the search-card path. (`@anchor:search-capability`)
   */
  server_tool_calls?: ServerToolCall[];
  /** Citation annotations for the assistant answer. (`@anchor:search-capability`) */
  annotations?: MessageAnnotation[];
  [key: string]: any; // Allow provider-specific response data
}

/**
 * Declares what a provider supports. AgentBridge reads these capabilities to
 * adapt its behavior (streaming, tool injection, session management, etc.)
 * instead of checking provider strings.
 */
export interface LLMProviderCapabilities {
  /** Whether the provider supports SSE streaming via callAPI */
  streaming: boolean;
  /** Whether the LLM API natively returns tool_calls in structured format */
  nativeToolCalls: boolean;
  /** Whether the provider accepts structured messages[] instead of flat prompt */
  structuredMessages: boolean;
  /** Whether the provider maintains server-side session state */
  sessionManagement: boolean;
  /** Whether the provider supports server-side context compaction/reset
   *  (e.g. POST /reset-session, message summarization). When true,
   *  AgentBridge delegates compaction to the session manager rather than
   *  trimming locally via trimMessagesToBudget. */
  contextCompaction: boolean;
  /** Whether the provider requires an API key / Bearer token */
  authRequired: boolean;
  /** Maximum token count for the model's context window */
  maxContextLength: number;
  /** The chat completions endpoint path (e.g. '/v1/chat/completions') */
  chatEndpoint: string;
  /** The health/models endpoint for liveness checks */
  healthEndpoint?: string;

  /**
   * Per-1k-token pricing. `null` = free provider (Ollama, free DeepSeek/3d-llm).
   * Generic policies read this flag and self-disable when null.
   */
  pricing?: { inputPer1k: number; outputPer1k: number } | null;

  /** Default model id — avoids provider-name ladders in the agent. */
  defaultModel?: string;

  /** Stale model-id migration map, applied on config load. */
  staleModelAliases?: Record<string, string>;
}

export interface LLMProvider {
  /**
   * Get the name of the provider
   */
  getProviderName(): string;

  /**
   * Declare what this provider supports so AgentBridge can adapt without
   * provider-specific branches.
   */
  getCapabilities(): LLMProviderCapabilities;

  /**
   * Validate provider configuration
   * @throws Error if configuration is invalid
   */
  validateConfiguration(): void;

  /**
   * Make an API call to the LLM provider
   * @param request The LLM request
   * @returns Promise with LLM response
   */
  callAPI(request: LLMRequest): Promise<LLMResponse | AsyncGenerator<any>>;

  /**
   * Check if the provider is available
   * @returns Promise with availability status
   */
  isAvailable?(): Promise<boolean>;

  /**
   * The provider id a transport ended up speaking, when that is not the id the
   * caller asked for. `CLI` builds proxy shims from the model id alone, so the
   * requested id never reaches them; this lets the call log name the real
   * provider instead of the shim's default. (`@anchor:selected-model-routing`)
   */
  requestedProvider?(): string;

  /**
   * A web-search switch pinned by the selected model profile or provider
   * settings. `undefined` leaves the caller's choice in charge; `false` forces
   * search off for this provider.
   */
  searchPreference?(): boolean | undefined;

  /**
   * Get list of available models
   * @returns Promise with list of model names
   */
  listModels?(): Promise<string[]>;
}

import { getProviderProfile, getTooling } from '../providers/ProviderProfile';

/**
 * Returns LLMProviderCapabilities for a given provider string.
 * Used by AgentBridge to resolve capabilities without needing
 * a live LLMProvider instance.
 */
export function getProviderCapabilities(provider: string, modelId?: string): LLMProviderCapabilities {
  // Capabilities are profile data, not a provider-name switch: the profile is
  // the single inventory, so adding or retuning a provider never needs an edit
  // here. `nativeToolCalls` is derived from the tooling descriptor so the two
  // cannot disagree. (`@anchor:provider-list`) (`@anchor:tooling-descriptor`)
  const profile = getProviderProfile(provider);
  return {
    ...profile.transport,
    // One fact, one owner: the function channel decides whether the endpoint
    // returns structured tool calls. A per-model override (e.g. Atria-Dawn on
    // an OpenAI-compatible gateway) must win when a model id is supplied.
    nativeToolCalls: getTooling(profile, modelId).functionChannel === 'native',
    maxContextLength: profile.maxContextLength,
    pricing: profile.pricing,
    defaultModel: profile.defaultModel,
    staleModelAliases: profile.staleModelAliases,
  };
}