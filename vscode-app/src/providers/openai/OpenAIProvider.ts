/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * OpenAI Provider implementation – follows the official OpenAI Chat Completions API.
 *
 * Supports streaming via SSE, native tool calls, structured messages, and vision
 * (multi-modal input). Requires an API key (OPENAI_API_KEY or model options).
 */

import { LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse } from '../../types/provider-types';
import { ErrorHandler } from '../../core/ErrorHandler';
import { ErrorContext } from '../../core/types';
import { extractToolCallFromText } from '../common/toolCalls';

/** Request-shape values a model profile may pin for its endpoint. */
export interface OpenAIRequestDefaults {
  /** Force streaming on/off; unset keeps the caller's choice. */
  stream?: boolean;
  /** Thinking toggle the endpoint understands (`enable_thinking`). */
  thinkingEnabled?: boolean;
  /** Output cap in tokens. */
  maxOutputTokens?: number;
  /** Search toggle pinned for this endpoint; `CLI` reads it via `searchPreference()`. */
  searchEnabled?: boolean;
  /** Reasoning effort level for models that support it (e.g., o1, Atria-Dawn). */
  reasoningEffort?: string;
  /** Vision enablement for multimodal models. */
  vision?: boolean;
  /**
   * The endpoint accepts keyless calls (YAML `auth.type: bearer-optional`,
   * e.g. OpenRouter free models): an empty API key is valid configuration and
   * no `Authorization` header is sent.
   */
  authOptional?: boolean;
}

export class OpenAIProvider implements LLMProvider {
  private baseUrl: string;
  private apiKey: string;
  private defaultModel: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private requestDefaults: OpenAIRequestDefaults;
  private readonly REQUEST_TIMEOUT_MS: number = 120000; // 2 min
  // Per-read idle timeout for the SSE body. A gateway that opens the stream and
  // then goes silent mid-reasoning (Atria-Dawn does exactly this) would otherwise
  // leave reader.read() pending until the agent's outer 30s watchdog fires. Ending
  // the stream at the source lets the non-streaming fallback / nudge path run
  // promptly. Any received bytes (including SSE keep-alives) reset the timer.
  private readonly STREAM_IDLE_TIMEOUT_MS: number = 20000;
  // Body-read ceiling for a NON-streaming call. The handshake timeout above only
  // covers headers; a gateway that sends headers then stalls the body (Atria-Dawn
  // non-streaming does this) would otherwise hang response.json() unbounded. This
  // is a fallback ceiling, not a generation budget. (`@anchor:non-stream-body-timeout`)
  private readonly NON_STREAM_BODY_TIMEOUT_MS: number = 30000;
  private readonly MAX_RETRY_ATTEMPTS: number = 3;
  private readonly BASE_RETRY_DELAY_MS: number = 1000;
  private readonly MAX_RETRY_DELAY_MS: number = 10000;

  constructor(
    baseUrl: string,
    apiKey: string,
    defaultModel: string,
    errorHandler: ErrorHandler,
    outputChannel?: any,
    requestDefaults: OpenAIRequestDefaults = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.defaultModel = defaultModel;
    this.errorHandler = errorHandler;
    this.outputChannel = outputChannel;
    this.requestDefaults = requestDefaults;
  }

  getProviderName(): string {
    return 'OpenAI';
  }

  /** A profile/provider search switch the caller must not override. */
  searchPreference(): boolean | undefined {
    return this.requestDefaults.searchEnabled;
  }

  getCapabilities(): LLMProviderCapabilities {
    return {
      streaming: true,
      nativeToolCalls: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      maxContextLength: 128000,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    };
  }

  validateConfiguration(): void {
    if (!this.baseUrl) {
      throw new Error('OpenAI base URL is required');
    }
    if (!this.apiKey && !this.requestDefaults.authOptional) {
      throw new Error('OpenAI API key is required');
    }
  }

  /**
   * The configured URL may already end in the API version (`.../compatible-mode/v1`
   * on a MaaS gateway), so only append what is missing — otherwise the request
   * goes to `.../v1/v1/chat/completions` and the gateway answers 404.
   * (`@anchor:provider-config-resolution`)
   */
  private chatCompletionsUrl(): string {
    const base = this.baseUrl.replace(/\/+$/, '');
    // Already the full path — `.../v1/chat/completions` must not gain another
    // `/chat/completions`.
    if (/\/chat\/completions$/.test(base)) {
      return base;
    }
    // Already carries the API version — `.../compatible-mode/v1` must not gain
    // a `/v1`.
    if (/\/v\d+$/.test(base)) {
      return `${base}/chat/completions`;
    }
    return `${base}/v1/chat/completions`;
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[OpenAI] ${message}`);
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    // An empty `Bearer ` is never valid — keyless-capable endpoints
    // (`bearer-optional`) get no Authorization header at all.
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  async callAPI(request: LLMRequest): Promise<LLMResponse | AsyncGenerator<any>> {
    const model = request.model || this.defaultModel;
    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} model=${model}`);
    this.log(`POST ${this.chatCompletionsUrl()}`);

    const context: ErrorContext = {
      request: {
        model,
        prompt: request.prompt,
        options: {
          temperature: request.temperature,
          top_p: request.topP,
          max_tokens: request.maxTokens,
        },
      },
    } as ErrorContext;

    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.MAX_RETRY_ATTEMPTS; attempt++) {
      try {
        return await this.errorHandler.handleError(
          async () => {
            // Build messages – fallback to a single user message if none supplied.
            let messages = request.messages && request.messages.length > 0
              ? request.messages.map((msg) => ({
                  role: msg.role,
                  content: msg.content,
                  ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
                  ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
                }))
              : [{ role: 'user', content: request.prompt }];

            // A profile that pins the request shape wins over the caller's
            // default, so a gateway configured as `stream: false` is not
            // streamed anyway.
            const requestedStream = (request as any).stream;
            const useStream = this.requestDefaults.stream ??
              (requestedStream !== undefined ? requestedStream : true);

            const body: any = {
              model,
              messages,
              stream: useStream,
              temperature: request.temperature ?? 0.7,
              top_p: request.topP ?? 1,
              max_tokens: request.maxTokens ?? this.requestDefaults.maxOutputTokens ?? 4096,
            };

            // Include tools if provided (native tool calling support).
            if (request.tools && request.tools.length > 0) {
              body.tools = request.tools;
            }

            // Support custom provider-specific parameters (e.g., enable_thinking for Qwen)
            // These can be passed via request object or model.options
            const options = request as any;

            // `enable_thinking` is what an OpenAI-compatible gateway (e.g. the
            // Alibaba MaaS model studio) reads; the official API ignores it.
            // `CLI.callLLM` sends the toggle as `thinking_enabled`, and
            // `AgentBridge` as `thinking` — accept every spelling so a
            // configured switch is not silently dropped.
            // Per-request toggle wins over the provider-level default: a user
            // who flips Reasoning off in the UI must not have a stale
            // `requestDefaults.thinkingEnabled=true` re-enable it on the wire.
            // (`@anchor:thinking-precedence`)
            const thinking = options.enable_thinking ??
              options.thinking_enabled ??
              request.thinking ??
              this.requestDefaults.thinkingEnabled;
            if (thinking !== undefined) {
              body.enable_thinking = thinking;
            }

            // Reasoning effort for models that support it (e.g., o1, o3-mini, Atria-Dawn)
            // Accepts multiple spellings: reasoning_effort, reasoningEffort, reasoning
            const reasoningEffort = this.requestDefaults.reasoningEffort ??
              options.reasoning_effort ??
              options.reasoningEffort ??
              options.reasoning ??
              request.reasoningEffort;
            if (reasoningEffort !== undefined) {
              body.reasoning_effort = reasoningEffort;
            }

            // Vision enablement for multimodal models
            const vision = this.requestDefaults.vision ??
              options.vision ??
              request.vision;
            if (vision !== undefined) {
              body.vision = vision;
            }

            // Forward any extra_body parameters if provided
            if (options.extra_body && typeof options.extra_body === 'object') {
              Object.assign(body, options.extra_body);
            }

            // Forward any other custom parameters from model.options
            if (options.customParams && typeof options.customParams === 'object') {
              Object.assign(body, options.customParams);
            }

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);

            let response: Response;
            try {
              response = await fetch(this.chatCompletionsUrl(), {
                method: 'POST',
                headers: this.buildHeaders(),
                body: JSON.stringify(body),
                signal: controller.signal,
              });
            } catch (e) {
              clearTimeout(timeout);
              throw e;
            }

            if (!response.ok) {
              clearTimeout(timeout);
              const errorText = await response.text().catch(() => '');
              const err: any = new Error(`OpenAI API error: ${response.status} ${response.statusText}${errorText ? ' - ' + errorText : ''}`);
              err.status = response.status;
              throw err;
            }

            if (!useStream) {
              // Bound the body read: the handshake timeout is cleared only after
              // the body is fully read, so a stalled body aborts within
              // NON_STREAM_BODY_TIMEOUT_MS instead of hanging. (`@anchor:non-stream-body-timeout`)
              const bodyTimer = setTimeout(() => controller.abort(), this.NON_STREAM_BODY_TIMEOUT_MS);
              try {
                const json: any = await response.json();
                const text = json.choices?.[0]?.message?.content || '';
                const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
                const toolCalls = json.choices?.[0]?.message?.tool_calls;
                return this.toResponse(text, model, reasoning, json.usage, request, toolCalls);
              } finally {
                clearTimeout(bodyTimer);
                clearTimeout(timeout);
              }
            }

            // Streaming – return async generator. Clear the handshake timeout;
            // streamResponse() enforces its own per-read idle guard.
            clearTimeout(timeout);
            return this.streamResponse(response, model, request);
          },
          'OpenAI',
          context
        );
      } catch (error: any) {
        lastError = error;
        const status = error?.status;
        // An abort is our own timeout (handshake or non-stream body), not a
        // transient 5xx — retrying it just stacks more 30s waits. Fail fast.
        const isAbort = error?.name === 'AbortError' || /aborted/i.test(error?.message || '');
        const isTransient = !isAbort && (status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || !status);
        if (!isTransient || attempt === this.MAX_RETRY_ATTEMPTS) {
          throw error;
        }
        const delay = Math.min(
          this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt) + Math.floor(Math.random() * 250),
          this.MAX_RETRY_DELAY_MS
        );
        this.log(`Transient error (attempt ${attempt + 1}/${this.MAX_RETRY_ATTEMPTS + 1}), retrying in ${delay}ms: ${error?.message || error}`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError || new Error('OpenAI API call failed after retries');
  }

  /** Parse streaming SSE response into incremental chunks. */
  private async *streamResponse(response: Response, model: string, request: LLMRequest): AsyncGenerator<any> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('OpenAI API error: response body is not readable');
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let fullReasoning = '';
    let usage: any = undefined;
    let toolCalls: any[] = [];
    // Gateways that omit `index` on continuation fragments used to
    // lose every argument fragment (the old guard required index !==
    // undefined). Fall back to id-keyed slots, then the last slot; object
    // arguments are stringified instead of coerced to "[object Object]".
    // (`@anchor:sse-tool-accumulation`)
    let lastToolIndex = -1;
    const indexById = new Map<string, number>();
    const collectToolDeltas = (delta: any): void => {
      if (!delta?.tool_calls || !Array.isArray(delta.tool_calls)) return;
      for (const tc of delta.tool_calls) {
        let idx: number;
        if (tc.index !== undefined && tc.index !== null) idx = tc.index;
        else if (tc.id && indexById.has(tc.id)) idx = indexById.get(tc.id) as number;
        else if (tc.id) idx = toolCalls.length;
        else idx = lastToolIndex >= 0 ? lastToolIndex : 0;
        lastToolIndex = idx;
        if (tc.id) indexById.set(tc.id, idx);
        if (!toolCalls[idx]) {
          toolCalls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        }
        if (tc.id) toolCalls[idx].id = tc.id;
        const fnName = tc.function?.name || tc.name;
        if (fnName) toolCalls[idx].function.name = fnName;
        const rawArgs = tc.function?.arguments ?? tc.arguments;
        if (typeof rawArgs === 'string' && rawArgs) toolCalls[idx].function.arguments += rawArgs;
        else if (rawArgs && typeof rawArgs === 'object') toolCalls[idx].function.arguments = JSON.stringify(rawArgs);
      }
    };

    while (true) {
      // Idle-timeout guard (see STREAM_IDLE_TIMEOUT_MS): race the read against a
      // timer so a silent body ends the stream instead of hanging.
      let idleTimer: any;
      const timeoutPromise = new Promise<never>((_, reject) => {
        idleTimer = setTimeout(
          () => reject(new Error('OpenAI stream idle timeout')),
          this.STREAM_IDLE_TIMEOUT_MS,
        );
      });
      let readResult: any;
      try {
        readResult = await Promise.race([reader.read(), timeoutPromise]);
      } catch (e) {
        this.log(`[OpenAI] Stream idle for ${this.STREAM_IDLE_TIMEOUT_MS}ms — ending stream early`);
        try { void reader.cancel?.(); } catch { /* ignore */ }
        break;
      } finally {
        clearTimeout(idleTimer);
      }
      const { done, value } = readResult;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload);
          const delta = chunk.choices?.[0]?.delta;
          const content = delta?.content || '';
          const reasoning = delta?.reasoning_content || '';
          if (content) {
            fullContent += content;
            yield { text: content, done: false };
          }
          if (reasoning) {
            fullReasoning += reasoning;
            yield { reasoning, done: false };
          }
          // Collect tool call deltas during streaming.
          collectToolDeltas(delta);
          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens || 0,
              completionTokens: chunk.usage.completion_tokens || 0,
              totalTokens: chunk.usage.total_tokens || 0,
            };
          }
        } catch (e) {
          // ignore malformed line
        }
      }
    }

    // Flush any remaining buffer line.
    const finalLine = buffer.trim();
    if (finalLine.startsWith('data:')) {
      const payload = finalLine.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const chunk = JSON.parse(payload);
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content) {
            fullContent += delta.content;
            yield { text: delta.content, done: false };
          }
          if (delta?.reasoning_content) {
            fullReasoning += delta.reasoning_content;
            yield { reasoning: delta.reasoning_content, done: false };
          }
          // The flush previously ignored tool_calls/usage in the
          // trailing line, losing a final-fragment call or its usage.
          collectToolDeltas(delta);
          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens || 0,
              completionTokens: chunk.usage.completion_tokens || 0,
              totalTokens: chunk.usage.total_tokens || 0,
            };
          }
        } catch (e) {
          // ignore
        }
      }
    }

    // Emit final aggregated response. Marked `done: true` so the agent loop
    // treats it as the terminal chunk and suppresses the text/reasoning that was
    // already delivered as deltas (otherwise the REASONING card renders twice).
    // (`@anchor:reasoning-dedupe`)
    yield {
      ...this.toResponse(fullContent, model, fullReasoning, usage, request, toolCalls.length > 0 ? toolCalls : undefined),
      done: true,
    };
  }

  /** Build final LLMResponse, extracting tool calls from native format or text. */
  private toResponse(
    text: string,
    model: string,
    reasoning: string,
    usage: any,
    request: LLMRequest,
    nativeToolCalls?: any[],
  ): LLMResponse {
    const response: LLMResponse = {
      text,
      model,
      provider: 'OpenAI',
    };
    if (reasoning) response.reasoning = reasoning;
    if (usage) response.usage = usage;

    // Use native tool calls if available, otherwise extract from text.
    if (nativeToolCalls && nativeToolCalls.length > 0) {
      response.tool_calls = nativeToolCalls.map((tc) => ({
        id: tc.id || 'unknown',
        type: tc.type || 'function',
        function: {
          name: tc.function?.name || '',
          arguments: tc.function?.arguments || '{}',
        },
      }));
    } else {
      try {
        const extracted = extractToolCallFromText(text);
        if (extracted && extracted.length > 0) {
          response.tool_calls = extracted.map((tc, i) => ({
            id: tc.id || `call_${i}`,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments ?? {}),
            },
          }));
        }
      } catch (e) {
        // best-effort – ignore extraction errors
      }
    }
    return response;
  }
}
