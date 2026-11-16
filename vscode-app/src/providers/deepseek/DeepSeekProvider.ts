/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek Provider implementation for the OFFICIAL API
 * (https://api-docs.deepseek.com/).
 *
 * Authenticates with an apiKey via `Authorization: Bearer`, sends documented
 * request fields only (`model`, `messages`, `thinking`, `reasoning_effort`,
 * `tools`, sampling), parses SSE deltas and surfaces BOTH native
 * `tool_calls` and prompt-emulated JSON tool calls. (`@anchor:deepseek-official-routing`)
 *
 * Contract references: Models & Pricing (model ids, context, output cap),
 * Thinking Mode (toggle + effort + reasoning_content round-trip), Chat
 * Completions API (request/response fields).
 */

import {LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse} from '../../types/provider-types';
import {ErrorHandler} from '../../core/ErrorHandler';
import {ErrorContext} from '../../core/types';
import {extractToolCallFromText} from '../common/toolCalls';
import {
  resolveDeepSeekSelection,
  normalizeDeepSeekBaseUrl,
  clampDeepSeekMaxTokens,
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_MAX_CONTEXT_LENGTH,
  DeepSeekModelSelection,
} from './DeepSeekModels';

/** The chat path published by the API (`POST /chat/completions`). */
const CHAT_PATH = '/chat/completions';

export class DeepSeekProvider implements LLMProvider {
  private providerName: string;
  private apiKey: string;
  private baseUrl: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private defaultModel: string;
  private readonly REQUEST_TIMEOUT_MS: number = 120000; // 2 min for full chat completion (streaming)
  private readonly MAX_RETRY_ATTEMPTS: number = 3;
  private readonly BASE_RETRY_DELAY_MS: number = 1000; // 1 second base delay
  private readonly MAX_RETRY_DELAY_MS: number = 10000; // 10 seconds max delay

  constructor(
    apiKey: string,
    baseUrl: string,
    errorHandler: ErrorHandler,
    outputChannel?: any,
    defaultModel: string = DEEPSEEK_DEFAULT_MODEL,
    providerName: string = 'DeepSeek',
  ) {
    this.apiKey = apiKey;
    this.baseUrl = normalizeDeepSeekBaseUrl(baseUrl);
    this.errorHandler = errorHandler;
    this.outputChannel = outputChannel;
    this.defaultModel = defaultModel;
    this.providerName = providerName;
  }

  getProviderName(): string {
    return this.providerName;
  }

  getCapabilities(): LLMProviderCapabilities {
    return {
      streaming: true,
      // The API returns structured `tool_calls`; prompt-emulated JSON is also
      // parsed as a fallback, but the agent should not be told it is text-only.
      nativeToolCalls: true,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      maxContextLength: DEEPSEEK_MAX_CONTEXT_LENGTH,
      chatEndpoint: CHAT_PATH,
      healthEndpoint: '/models',
    };
  }

  validateConfiguration(): void {
    if (!this.apiKey) {
      throw new Error('DeepSeek API key is required');
    }
    if (!this.baseUrl) {
      throw new Error('DeepSeek base URL is required');
    }
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[${this.providerName}] ${message}`);
    }
  }

  /**
   * Strip XML / file_action contamination that can leak into message content
   * when tool calls are prompt-emulated. Mirrors ThreeDLlmProvider.sanitizeMessages.
   */
  private sanitizeMessages(messages: { role: string; content: string; [k: string]: any }[]): { role: string; content: string; [k: string]: any }[] {
    return messages.map((msg) => {
      if (typeof msg.content !== 'string') return msg;
      let content = msg.content;
      // Remove fenced file_action / tool-call XML blocks from assistant text.
      content = content.replace(/<file_action[\s\S]*?<\/file_action>/gi, '');
      content = content.replace(/```(?:xml|tool_call|file_action)[\s\S]*?```/gi, '');
      content = content.replace(/<tool_call[\s\S]*?<\/tool_call>/gi, '');
      return { ...msg, content: content.trim() };
    });
  }

  /** Server tools the official API exposes for web search. (`@task:T12`) */
  private static readonly SERVER_TOOLS = ['deepseek_web_search', 'deepseek_read_url'];

  /**
   * Resolve which server tools a request should declare. A request opts into
   * server-tool search via `search: true`; an explicit `serverTools` array
   * overrides the default set. Returns `[]` for non-search turns. (`@task:T12`)
   */
  private resolveServerTools(request: LLMRequest): string[] {
    // `search_enabled` is the wire field the adapter sets; `search` is the
    // typed alias. Either enables a server-tool (search) turn. (`@task:T12`)
    const wantSearch = request.search === true || (request as any).search_enabled === true;
    if (!wantSearch) return [];
    const declared = (request as any).serverTools;
    return Array.isArray(declared) && declared.length > 0 ? declared : DeepSeekProvider.SERVER_TOOLS;
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.apiKey}`,
    };
  }

  async callAPI(request: LLMRequest): Promise<LLMResponse | AsyncGenerator<any>> {
    // Speak in terms of REAL models + options instead of legacy aliases.
    const rawModel = request.model || this.defaultModel;
    // Only an explicit user choice disables thinking. `thinking_enabled`
    // arrives as a plain boolean (false when never toggled), so passing it
    // here would override the API default on every request. The adapter tells
    // us which one it is via `thinkingExplicit`. (`@anchor:thinking-flag`)
    const wantThinking = request.thinking ??
      (request.thinkingExplicit ? request.thinking_enabled : undefined);
    const selection: DeepSeekModelSelection = resolveDeepSeekSelection(rawModel, {
      thinking: wantThinking,
      reasoningEffort: request.reasoningEffort ?? request.reasoning_effort,
      vision: request.vision,
    });
    const model = selection.model;
    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} model=${model} thinking=${selection.thinking}` +
      `${selection.reasoningEffort ? ` effort=${selection.reasoningEffort}` : ''} vision=${selection.vision}`);

    const context: ErrorContext = {
      request: {
        model: model,
        prompt: request.prompt,
        options: {
          temperature: request.temperature,
          top_p: request.topP,
          max_tokens: request.maxTokens,
        },
      },
    } as ErrorContext;

    // Exponential backoff retry logic for transient errors.
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.MAX_RETRY_ATTEMPTS; attempt++) {
      try {
        return await this.errorHandler.handleError(
          async () => {
            // Use structured messages if available, otherwise fall back to flat prompt string.
            //
            // `reasoning_content` round-trip: when `tools` is present the API
            // rejects the request with 400 unless every PRIOR assistant turn
            // carries back its reasoning. Thinking output for the CURRENT turn
            // is produced by this request, so it is never echoed here.
            // (`@anchor:reasoning-round-trip`)
            // A server-tool (search) turn also implies `tools` is present, so
            // the reasoning round-trip rule applies to it as well. (`@task:T12`)
            const searchTurn = request.search === true || (request as any).search_enabled === true;
            const toolsPresent = (Array.isArray(request.tools) && request.tools.length > 0) || searchTurn;
            let messages = request.messages && request.messages.length > 0
              ? request.messages.map((msg) => {
                  const reasoning = (msg as any).reasoning_content ?? (msg as any).reasoning;
                  const echoReasoning = toolsPresent
                    && msg.role === 'assistant'
                    && typeof reasoning === 'string'
                    && reasoning.length > 0;
                  return {
                    role: msg.role,
                    content: msg.content,
                    ...(echoReasoning ? { reasoning_content: reasoning } : {}),
                    ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
                    ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
                    // Web-tool steps must be passed back **unchanged** (incl.
                    // `kind` and `signature`, which restores read pages into
                    // the context). They are not `tool_calls` and must not be
                    // treated as such. (`@task:T12`)
                    ...((msg as any).server_tool_calls ? { server_tool_calls: (msg as any).server_tool_calls } : {}),
                    ...((msg as any).annotations ? { annotations: (msg as any).annotations } : {}),
                  };
                })
              : [{ role: 'user', content: request.prompt }];

            // Sanitize messages before sending (strip XML/file_action contamination).
            messages = this.sanitizeMessages(messages);

            this.log(`Sending to ${this.baseUrl}${CHAT_PATH}: model=${model}, messages=${messages.length}, roles=[${messages.map((m) => m.role).join(',')}]`);

            const useStream = (request as any).stream !== undefined ? (request as any).stream : true;

            // Documented request fields only. (@anchor:deepseek-official-routing)
            const body: any = {
              model: selection.model,
              messages: messages,
              stream: useStream,
              max_tokens: clampDeepSeekMaxTokens(request.maxTokens, 8192),
            };

            // Thinking mode: `{type}` toggles it, `reasoning_effort` tunes it.
            // Our default is thinking OFF, which is not the API default, so the
            // toggle is always stated explicitly. (`@anchor:thinking-flag`)
            body.thinking = { type: selection.thinking ? 'enabled' : 'disabled' };
            if (selection.reasoningEffort) {
              body.reasoning_effort = selection.reasoningEffort;
            }

            // Sampling: documented to have NO effect in thinking mode, so it is
            // only sent when thinking is off (keeps the request honest).
            if (!selection.thinking) {
              if (request.temperature !== undefined) body.temperature = request.temperature;
              if (request.topP !== undefined) body.top_p = request.topP;
            }

            // Server-tool (search) turns and function-tool turns are MUTUALLY
            // EXCLUSIVE: the API returns 422/`tools: other tools cannot be used
            // together with deepseek_web_search…` for a mixed request. So a
            // search turn declares ONLY the server tools and drops function
            // tools + tool_choice entirely; a function-tool turn never declares
            // server tools. (`@task:T12`)
            //
            // Wire shape (api-docs/guides/web_tools → Chat Completions): the
            // tool name IS the type — `{"type":"deepseek_web_search"}`. There
            // is no `server_tool` wrapper type (the API answers
            // `tools[0].type: unknown variant 'server_tool', expected
            // 'function'`), and a duplicate `name` is rejected too.
            const serverTools = this.resolveServerTools(request);
            if (serverTools.length > 0) {
              body.tools = serverTools.map((name) => ({ type: name }));
              // tool_choice cannot force a server tool (400/`cannot be
              // forced`) — the model decides — so it is NOT sent on a search
              // turn. (`@task:T12`)
              this.log(`search turn: declaring server tools [${serverTools.join(',')}] (function tools dropped)`);
            } else {
              // Forward tools if provided (OpenAI-compatible tools parameter).
              // Note: `tool_choice: required` / named tools are rejected (400)
              // in thinking mode, so only `auto`/`none` are meaningful there.
              if (request.tools && request.tools.length > 0) {
                body.tools = request.tools;
              }
              if (request.tool_choice !== undefined) {
                body.tool_choice = request.tool_choice;
              }
            }

            // Vision: images travel as content parts; the API has no `vision`
            // flag. Only deepseek-flash accepts images at all.
            if (selection.vision) {
              this.log('vision requested: image input goes through content parts (deepseek-flash only)');
            }

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);

            let response: Response;
            try {
              response = await fetch(`${this.baseUrl}${CHAT_PATH}`, {
                method: 'POST',
                headers: this.buildHeaders(),
                body: JSON.stringify(body),
                signal: controller.signal,
              });
            } finally {
              clearTimeout(timeout);
            }

            if (!response.ok) {
              const errorText = await response.text().catch(() => '');
              let errorMessage = `DeepSeek API error: ${response.status} ${response.statusText}`;
              if (response.status === 400) {
                errorMessage = 'DeepSeek API error: 400 Bad Request - check model id, option and reasoning_content round-trip.';
              } else if (response.status === 402) {
                errorMessage = 'DeepSeek API error: 402 Payment Required - insufficient credits.';
              } else if (response.status === 401) {
                errorMessage = 'DeepSeek API error: 401 Unauthorized - invalid API key.';
              } else if (response.status === 429) {
                errorMessage = 'DeepSeek API error: 429 Too Many Requests - rate limited.';
              }
              const err: any = new Error(errorMessage + (errorText ? ` - ${errorText}` : ''));
              err.status = response.status;
              throw err;
            }

            // Non-streaming: parse a single JSON response.
            if (!useStream) {
              const json: any = await response.json();
              const message = json.choices?.[0]?.message || {};
              const text = message.content || '';
              const reasoning = message.reasoning_content || '';
              return this.toResponse(
                text,
                model,
                reasoning,
                json.usage,
                request,
                message.tool_calls,
                json.choices?.[0]?.finish_reason,
                message.server_tool_calls,
                message.annotations,
              );
            }

            // Streaming: return an async generator that yields incremental chunks.
            return this.streamResponse(response, model, request);
          },
          'DeepSeek',
          context
        );
      } catch (error: any) {
        lastError = error;
        const status = error?.status;
        const isTransient = status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || !status;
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

    throw lastError || new Error('DeepSeek API call failed after retries');
  }

  /** Parse a streaming SSE response into incremental `{ text, done }` chunks. */
  private async *streamResponse(response: Response, model: string, request: LLMRequest): AsyncGenerator<any> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('DeepSeek API error: response body is not readable');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let fullReasoning = '';
    let usage: any = undefined;
    let finishReason: string | undefined;
    // Server-tool calls + citations streamed by a search turn. Collected in
    // order and echoed into the terminal response. (`@task:T12`)
    const serverToolCalls: any[] = [];
    const annotations: any[] = [];
    // Streamed tool calls arrive as deltas: the first chunk of each call
    // carries id/name, later chunks only append `arguments` fragments.
    const toolCallAcc = new Map<number, { id?: string; name?: string; arguments: string }>();

    const consumeDelta = (delta: any): { text?: string; reasoning?: string } => {
      const out: { text?: string; reasoning?: string } = {};
      for (const tc of delta?.tool_calls || []) {
        const index = typeof tc.index === 'number' ? tc.index : toolCallAcc.size;
        const acc = toolCallAcc.get(index) || { arguments: '' };
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name = tc.function.name;
        if (tc.function?.arguments) acc.arguments += tc.function.arguments;
        toolCallAcc.set(index, acc);
      }
      if (delta?.content) {
        fullContent += delta.content;
        out.text = delta.content;
      }
      if (delta?.reasoning_content) {
        fullReasoning += delta.reasoning_content;
        out.reasoning = delta.reasoning_content;
      }
      return out;
    };

    const consumeUsage = (chunk: any) => {
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens || 0,
          completionTokens: chunk.usage.completion_tokens || 0,
          totalTokens: chunk.usage.total_tokens || 0,
        };
      }
    };

    while (true) {
      const { done, value } = await reader.read();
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
          const emitted = consumeDelta(delta);
          if (emitted.text) yield { text: emitted.text, done: false };
          if (emitted.reasoning) yield { reasoning: emitted.reasoning, done: false };
          // Server-tool events + citations arrive on the delta (search turns).
          if (Array.isArray(delta?.server_tool_calls)) {
            serverToolCalls.push(...delta.server_tool_calls);
          }
          if (Array.isArray(delta?.annotations)) {
            annotations.push(...delta.annotations);
          }
          consumeUsage(chunk);
        } catch (e) {
          // ignore malformed SSE line
        }
      }
    }

    // flush remaining buffer
    const finalLine = buffer.trim();
    if (finalLine.startsWith('data:')) {
      const payload = finalLine.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const chunk = JSON.parse(payload);
          const finalDelta = chunk.choices?.[0]?.delta;
          const emitted = consumeDelta(finalDelta);
          if (emitted.text) yield { text: emitted.text, done: false };
          if (emitted.reasoning) yield { reasoning: emitted.reasoning, done: false };
          if (Array.isArray(finalDelta?.server_tool_calls)) {
            serverToolCalls.push(...finalDelta.server_tool_calls);
          }
          if (Array.isArray(finalDelta?.annotations)) {
            annotations.push(...finalDelta.annotations);
          }
          consumeUsage(chunk);
        } catch (e) {
          // ignore
        }
      }
    }

    // Terminal result: native tool calls + text-emulated ones.
    //
    // The final chunk carries the aggregated text and tool calls. It does NOT
    // repeat `reasoning`: every reasoning delta was already yielded above, and
    // repeating the whole trace would make callers that concatenate reasoning
    // chunks see it twice. (`@anchor:reasoning-round-trip`)
    yield this.toResponse(
      fullContent,
      model,
      // Reasoning was streamed incrementally — do not re-send it.
      '',
      usage,
      request,
      Array.from(toolCallAcc.values())
        .filter((tc) => !!tc.name)
        .map((tc, i) => ({
          id: tc.id || `call_${i}`,
          type: 'function',
          function: { name: tc.name as string, arguments: tc.arguments || '{}' },
        })),
      finishReason,
      serverToolCalls.length > 0 ? serverToolCalls : undefined,
      annotations.length > 0 ? annotations : undefined,
    );
  }

  /**
   * Normalize raw `message.server_tool_calls[]` from the API into the shared
   * `ServerToolCall` shape. Unknown fields are preserved on `raw` so the exact
   * record can be echoed back unchanged on the next turn. (`@task:T12`)
   */
  private normalizeServerToolCalls(raw: any[]): any[] {
    return raw.map((call) => {
      // The API may already return a nested `sources` array or a single
      // `source`; normalize both to `WebSource[]`.
      const sources = Array.isArray(call?.sources)
        ? call.sources
        : (call?.source ? [call.source] : undefined);
      return {
        name: call?.name ?? call?.tool ?? '',
        id: call?.id,
        kind: call?.kind ?? call?.action_type,
        action: call?.action ?? call?.query ?? call?.url,
        sources,
        signature: call?.signature,
        raw: call,
      };
    });
  }

  /**
   * Build the final LLMResponse.
   *
   * Native `tool_calls` win; text-emulated JSON is the fallback. `reasoning`
   * is surfaced so the caller can round-trip `reasoning_content`, which the
   * API REQUIRES on every assistant turn when `tools` is present (400
   * otherwise). (`@anchor:deepseek-official-routing`)
   */
  private toResponse(
    text: string,
    model: string,
    reasoning: string,
    usage: any,
    request: LLMRequest,
    nativeToolCalls?: any[],
    finishReason?: string,
    serverToolCalls?: any[],
    annotations?: any[],
  ): LLMResponse {
    const response: LLMResponse = {
      text: text,
      model: model,
      provider: this.providerName,
    };
    if (reasoning) response.reasoning = reasoning;
    if (usage) response.usage = usage;
    if (finishReason) response.finish_reason = finishReason;

    // Server-tool records + citation annotations are surfaced so the agent
    // loop can render the search-card and round-trip them unchanged. Kept
    // raw + normalized so nothing the API needs is lost. (`@task:T12`)
    if (Array.isArray(serverToolCalls) && serverToolCalls.length > 0) {
      response.server_tool_calls = this.normalizeServerToolCalls(serverToolCalls);
    }
    if (Array.isArray(annotations) && annotations.length > 0) {
      response.annotations = annotations;
    }

    if (nativeToolCalls && nativeToolCalls.length > 0) {
      response.tool_calls = nativeToolCalls.map((tc: any, i: number) => ({
        id: tc.id || `call_${i}`,
        type: 'function',
        function: {
          name: tc.function?.name ?? tc.name ?? '',
          arguments: typeof tc.function?.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc.function?.arguments ?? tc.arguments ?? {}),
        },
      }));
      return response;
    }

    // Extract tool calls from text (3-strategy, shared with 3d-LLM provider).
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
      // best-effort; ignore extraction errors
    }

    return response;
  }
}
