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
 * (`@task:T27`)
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
    let wantThinking = request.thinking ??
      (request.thinkingExplicit ? request.thinking_enabled : undefined);
    const searchTurn = request.search === true || (request as any).search_enabled === true;
    const toolsPresent = (Array.isArray(request.tools) && request.tools.length > 0) || searchTurn;
    
    // CRITICAL: DeepSeek API requires thinking mode ON whenever `tools` are present.
    // If tools are present and user didn't explicitly enable thinking, we must enable it.
    // Only respect explicit disable when NO tools are present. (`@task:T27`)
    if (toolsPresent && wantThinking !== true) {
      wantThinking = true;
    }
    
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
            // the reasoning round-trip rule applies to it as well. (`@anchor:search-capability`)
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
                    ...(msg.tool_calls && msg.tool_calls.length > 0 ? { tool_calls: msg.tool_calls } : {}),
                    ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
                    // Web-tool steps must be passed back **unchanged** (incl.
                    // `kind` and `signature`, which restores read pages into
                    // the context). They are not `tool_calls` and must not be
                    // treated as such. (`@anchor:search-capability`)
                    ...((msg as any).server_tool_calls ? { server_tool_calls: (msg as any).server_tool_calls } : {}),
                    ...((msg as any).annotations ? { annotations: (msg as any).annotations } : {}),
                  };
                })
              : [{ role: 'user', content: request.prompt }];

            // Sanitize messages before sending (strip XML/file_action contamination).
            messages = this.sanitizeMessages(messages);

            // The API rejects a request whose LAST message is an assistant
            // message ("to continue it, set `prefix: true`" -> 400). That
            // happens when the agent drops unanswered tool results from the
            // history. Continuing an assistant message is never intended here,
            // so close the turn with a user message instead of failing.
            {
              const last: any = messages[messages.length - 1];
              if (last && last.role === 'assistant' && !(last.tool_calls && last.tool_calls.length > 0)) {
                this.log('last message is `assistant`; appending a user message so the API does not reject it (400)');
                messages = [...messages, { role: 'user', content: 'Continue.' }];
              }
            }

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
            // The DeepSeek API defaults thinking ON (effort: high); we mirror that.
            // CRITICAL: When tools are present, thinking MUST be enabled (API requirement).
            // Only send `thinking: {type: 'disabled'}` when NO tools and user explicitly disabled. (`@task:T27`)
            body.thinking = { type: selection.thinking ? 'enabled' : 'disabled' };
            // When thinking is enabled (including auto-enabled for tools), send reasoning_effort
            // Default to 'high' (API default) if not explicitly set and thinking is on. (`@task:T27`)
            if (selection.thinking) {
              const effort = selection.reasoningEffort ?? 'high';
              if (effort !== 'none') {
                body.reasoning_effort = effort;
              }
            }

            // Sampling: `temperature` has no effect in thinking mode. `top_p`
            // is ignored for deepseek-v4-pro in thinking mode, but for
            // deepseek-flash it takes effect in thinking mode (range 0.95–1.0).
            // Send both only when thinking is off (keeps the request honest).
            if (!selection.thinking) {
              if (request.temperature !== undefined) body.temperature = request.temperature;
              if (request.topP !== undefined) body.top_p = request.topP;
            }

            // Warn when `tools` are present but a prior assistant turn carries
            // no reasoning_content: the API requires it back on every prior
            // assistant turn when tools are sent, otherwise 400. (`@anchor:reasoning-round-trip`)
            if (toolsPresent) {
              const missing = messages.filter((m, idx) =>
                m.role === 'assistant'
                && idx > 0
                && idx < messages.length - 1
                && typeof (m as any).reasoning_content !== 'string'
                && typeof (m as any).reasoning !== 'string'
                && (m.content ?? '').trim().length === 0,
              );
              if (missing.length > 0) {
                this.log(`warning: ${missing.length} prior assistant turn(s) lack reasoning_content while tools are present — API may reject with 400`);
              }
            }

            // The request's `tools` array is composed ONCE by
            // `ToolRequestComposer` from the provider profile: it already
            // carries function tools, server-tool declarations, or both in the
            // documented shape. This class only puts it on the wire.
            // (`@anchor:tooling-descriptor`) (`@anchor:search-capability`)
            if (request.tools && request.tools.length > 0) {
              body.tools = request.tools;
            }
            if (request.tool_choice !== undefined) {
              body.tool_choice = request.tool_choice;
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
                errorMessage = 'DeepSeek API error: 400 Bad Request';
              } else if (response.status === 402) {
                errorMessage = 'DeepSeek API error: 402 Payment Required - insufficient credits.';
              } else if (response.status === 401) {
                errorMessage = 'DeepSeek API error: 401 Unauthorized - invalid API key.';
              } else if (response.status === 429) {
                errorMessage = 'DeepSeek API error: 429 Too Many Requests - rate limited.';
              }
              const hint = response.status === 400
                ? ' (hint: check model id, options, message order and the reasoning_content round-trip)'
                : '';
              const err: any = new Error(errorMessage + (errorText ? ` - ${errorText}` : '') + hint);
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
        // ErrorHandler wraps errors and may drop `status`; recover it from the
        // wrapped error or from our own "DeepSeek API error: NNN" message.
        const status: number | undefined =
          error?.status ?? error?.originalError?.status ?? error?.cause?.status ??
          (() => {
            const m = /DeepSeek API error: (\d{3})/.exec(String(error?.message ?? ''));
            return m ? Number(m[1]) : undefined;
          })();
        const looksLikeNetworkError = /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|aborted|timeout/i
          .test(String(error?.message ?? '') + ' ' + String(error?.cause?.code ?? ''));
        // 4xx (400/401/402/422...) are deterministic: repeating the same
        // request cannot succeed. Only 429, 5xx and network failures retry.
        const isTransient = status === 429 || (typeof status === 'number' && status >= 500) ||
          (status === undefined && looksLikeNetworkError);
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
    // @task:T23 — set once any `content` delta was forwarded; the terminal
    // chunk must then not repeat the body.
    let textStreamed = false;
    let usage: any = undefined;
    let finishReason: string | undefined;
    // Server-tool calls + citations streamed by a search turn. Collected in
    // order and echoed into the terminal response. (`@anchor:search-capability`)
    const serverToolCalls: any[] = [];
    const annotations: any[] = [];
    // Progress from `choice.server_tool_event` (step_reasoning_done /
    // call_started / call_completed). The documented chunks carry no thinking
    // and no text, so without this a search step looks like an idle stream.
    const serverToolEvents: any[] = [];
    // Streamed tool calls arrive as deltas: the first chunk of each call
    // carries id/name, later chunks only append `arguments` fragments.
    const toolCallAcc = new Map<number, { id?: string; name?: string; arguments: string }>();

    /**
     * Absorb one `server_tool_event` and return the streamed text it implies.
     *
     * Documented as extensions of `choice`, but a gateway may wrap them in
     * `delta`; both are read. Only `call_completed` yields display text — the
     * sources of that call. Reasoning steps carry no text, so they never
     * become part of the answer. (`@verify:2026-11-16`)
     */
    const consumeServerToolEvent = (event: any): string | undefined => {
      if (!event || typeof event !== 'object') return undefined;
      serverToolEvents.push(event);
      if (event.type !== 'call_completed') return undefined;
      const call = event.call ?? {};
      const kind = call.kind ?? '';
      const existing = serverToolCalls.findIndex((c) => c && call.id && c.id === call.id);
      if (existing >= 0) serverToolCalls[existing] = call;
      else serverToolCalls.push(call);
      const titles: string[] = Array.isArray(call.sources)
        ? call.sources.map((s: any) => s?.title || s?.url).filter(Boolean)
        : [call.page?.url || call.page?.title].filter(Boolean);
      if (titles.length === 0) return undefined;
      const label = kind === 'read_link' ? 'Read' : 'Searched';
      return `${label}: ${titles.slice(0, 5).join(' · ')}`;
    };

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
        textStreamed = true;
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
          const choice = chunk.choices?.[0];
          const delta = choice?.delta;
          const emitted = consumeDelta(delta);
          if (emitted.text) yield { text: emitted.text, done: false };
          if (emitted.reasoning) yield { reasoning: emitted.reasoning, done: false };
          // Search progress (`server_tool_event`). `call_completed` also carries
          // the call's sources — they are echoed into the terminal response and
          // summarised as text so the turn is not an empty stream.
          const eventText = consumeServerToolEvent(
            choice?.server_tool_event ?? delta?.server_tool_event
          );
          if (eventText) yield { text: eventText, done: false };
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
          const finalChoice = chunk.choices?.[0];
          const finalDelta = finalChoice?.delta;
          const emitted = consumeDelta(finalDelta);
          if (emitted.text) yield { text: emitted.text, done: false };
          if (emitted.reasoning) yield { reasoning: emitted.reasoning, done: false };
          const eventText = consumeServerToolEvent(
            finalChoice?.server_tool_event ?? finalDelta?.server_tool_event
          );
          if (eventText) yield { text: eventText, done: false };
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
    //
    // It IS marked `done: true`: without that flag a consumer of the stream has
    // no way to tell "the answer ended" from "the stream stopped". The agent
    // loop reads the flag, so its search-card branch and its history write-back
    // run on the official API too, not only on proxy providers. It also carries
    // `sources` (flattened citations) and `text` — when the model produced no
    // `content` at all, the answer text is the only thing that exists in
    // `reasoning`, and dropping it left the turn with an empty answer.
    const terminal: any = this.toResponse(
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
    terminal.done = true;
    // @task:T23 — the agent loop reads a FLAT camelCase `toolCalls` channel
    // (`AgentBridge` stream drain). This response carries the OpenAI-style
    // nested `tool_calls`; without the flat mirror the loop saw no tool call,
    // fell back to parsing prose out of `responseText` and rendered bogus
    // tool cards between answer fragments.
    const hasToolCalls = Array.isArray(terminal.tool_calls) && terminal.tool_calls.length > 0;
    if (hasToolCalls) {
      terminal.toolCalls = terminal.tool_calls
        .map((tc: any) => ({
          id: tc.id,
          name: tc.function?.name ?? '',
          arguments: tc.function?.arguments ?? '{}',
        }))
        .filter((tc: any) => !!tc.name);
    }
    // @task:T23 — content was already yielded delta-by-delta. The loop appends
    // every `chunk.text` to its answer buffer, so repeating the body on the
    // terminal chunk rendered the whole answer twice in the result card.
    if (textStreamed) terminal.text = '';
    // Search turns (declared server tools) sometimes answer entirely inside
    // `reasoning_content` and send an empty `content`. Yield that text as the
    // answer instead of leaving the turn blank — but ONLY on a pure answer
    // turn. On a thinking-mode TOOL turn `content` is empty by contract, and
    // copying the trace into `text` made the result card show the same text
    // as the reasoning card. (`@task:T23`, `@verify:2026-11-16`)
    if (!hasToolCalls && !textStreamed && !String(terminal.text || '').trim() && fullReasoning.trim()) {
      terminal.text = fullReasoning;
      // Every reasoning delta was already yielded and callers concatenate the
      // `reasoning` channel: repeating the trace here doubled it. Only the
      // answer text is repeated.
      delete terminal.reasoning;
    }
    yield terminal;
  }

  /**
   * Flatten server-tool citations into the provider-neutral `{title,url,snippet}`
   * channel every downstream consumer already understands. Search calls carry
   * `sources[]`; read/open calls carry a single `page`. De-duplicated by URL.
   * (`@verify:2026-11-16`)
   */
  private flattenSources(
    serverToolCalls?: any[],
    annotations?: any[],
  ): Array<{ title?: string; url: string; snippet?: string }> {
    const out: Array<{ title?: string; url: string; snippet?: string }> = [];
    const seen = new Set<string>();
    const push = (url?: string, title?: string, snippet?: string) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push({ url, title, snippet });
    };
    for (const record of serverToolCalls ?? []) {
      // One record per STEP (`{index, reasoning_content, calls[]}`); a flat call
      // record is accepted too. (`@verify:2026-11-16`)
      const calls: any[] = Array.isArray(record?.calls) ? record.calls : [record];
      for (const call of calls) {
        for (const source of (call?.sources ?? []) as any[]) {
          push(source?.url, source?.title, source?.snippet);
        }
        push(call?.page?.url, call?.page?.title, call?.page?.snippet);
      }
    }
    for (const ann of annotations ?? []) {
      const citation = ann?.url_citation ?? ann;
      push(citation?.url, citation?.title, citation?.snippet);
    }
    return out;
  }

  /**
   * Normalize raw `message.server_tool_calls[]` from the API into the shared
   * `ServerToolCall` shape. One entry per STEP: `{index, reasoning_content,
   * calls[]}`, each call being `{id, type, kind, action{…}, status, sources |
   * page, signature}` (api-docs/guides/web_tools → Chat Completions). A flat
   * call record (no `calls[]`) is accepted too, so a gateway that flattens the
   * array still works. Unknown fields are preserved on `raw` so the exact
   * record can be echoed back unchanged on the next turn. (`@verify:2026-11-16`)
   */
  private normalizeServerToolCalls(raw: any[]): any[] {
    return raw.map((record) => {
      const calls: any[] = Array.isArray(record?.calls) ? record.calls : [record];
      return {
        ...record,
        calls: calls.map((call) => {
          // The API may already return a nested `sources` array or a single
          // `source`; normalize both to `WebSource[]`.
          const sources = Array.isArray(call?.sources)
            ? call.sources
            : (call?.source ? [call.source] : undefined);
          const action = call?.action;
          // Only overwrite a field when the API actually sent it: spreading the
          // call first and then writing `sources: undefined` erased the array.
          const normalized: any = {
            ...call,
            name: call?.name ?? call?.tool ?? call?.type ?? '',
            id: call?.id,
            kind: call?.kind ?? call?.action_type,
            action,
            raw: call,
          };
          if (sources) normalized.sources = sources;
          if (call?.page) normalized.page = call.page;
          if (call?.signature) normalized.signature = call.signature;
          return normalized;
        }),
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
    // raw (they are echoed back verbatim, `kind`/`signature` included) plus
    // normalized `calls[]` for display. (`@verify:2026-11-16`)
    if (Array.isArray(serverToolCalls) && serverToolCalls.length > 0) {
      response.server_tool_calls = this.normalizeServerToolCalls(serverToolCalls);
    }
    if (Array.isArray(annotations) && annotations.length > 0) {
      response.annotations = annotations;
    }
    const sources = this.flattenSources(response.server_tool_calls, response.annotations);
    if (sources.length > 0) response.sources = sources;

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
