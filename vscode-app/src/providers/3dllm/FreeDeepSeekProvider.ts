/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * FreeDeepSeek provider — standalone, option-driven DeepSeek provider.
 *
 * The UI exposes a SINGLE logical model (deepseek-v4.1-flash) plus option
 * toggles (thinking / search / vision). At the wire boundary those options
 * are mapped onto one of the proxy's accepted aliases:
 *
 *   thinking  search   -> model id sent to the proxy
 *   ------------------    -------------------------------
 *   false     false   ->  deepseek-chat
 *   true      false   ->  deepseek-reasoner
 *   false     true    ->  deepseek-chat-search
 *   true      true    ->  deepseek-reasoner-search
 *
 * This provider does NOT extend ThreeDLlmProvider (that class keeps its own
 * 11-alias flow untouched). It re-implements the transport machinery
 * (sanitization, retries, SSE streaming, tool extraction) so it is fully
 * independent.
 */

import {LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse} from '../../types/provider-types';
import {ErrorHandler} from '../../core/ErrorHandler';
import {ErrorContext} from '../../core/types';
import {extractToolCallFromText} from '../common/toolCalls';

/** The single logical model exposed in the UI. */
export const FREE_DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash';

/** Default model-type hint sent alongside the model id. */
export const FREE_DEEPSEEK_MODEL_TYPE = 'default';

/** Aliases the proxy accepts (per its /v1/model-capabilities list). */
export const FREE_DEEPSEEK_PROXY_ALIASES: string[] = [
  'deepseek-chat',
  'deepseek-v3',
  'deepseek-default',
  'deepseek-reasoner',
  'deepseek-r1',
  'deepseek-chat-search',
  'deepseek-default-search',
  'deepseek-reasoner-search',
  'deepseek-r1-search',
  'deepseek-expert',
  'deepseek-v4-pro',
];

export interface FreeDeepSeekSelection {
  thinking: boolean;
  search: boolean;
  vision: boolean;
}

/**
 * Preset capability flags for each accepted proxy alias. Used when a caller
 * still passes a concrete alias instead of the logical model id.
 */
const ALIAS_PRESETS: Record<string, FreeDeepSeekSelection> = {
  'deepseek-chat': { thinking: false, search: false, vision: false },
  'deepseek-v3': { thinking: false, search: false, vision: false },
  'deepseek-default': { thinking: false, search: false, vision: false },
  'deepseek-reasoner': { thinking: true, search: false, vision: false },
  'deepseek-r1': { thinking: true, search: false, vision: false },
  'deepseek-expert': { thinking: true, search: false, vision: false },
  'deepseek-v4-pro': { thinking: true, search: false, vision: false },
  'deepseek-chat-search': { thinking: false, search: true, vision: false },
  'deepseek-default-search': { thinking: false, search: true, vision: false },
  'deepseek-reasoner-search': { thinking: true, search: true, vision: false },
  'deepseek-r1-search': { thinking: true, search: true, vision: false },
};

/** Map the UI options onto the proxy alias that represents them. */
export function resolveProxyAlias(
  model: string,
  opts: { thinking?: boolean; search?: boolean; vision?: boolean } = {},
): string {
  const key = (model || '').trim().toLowerCase();
  const preset = ALIAS_PRESETS[key];

  const thinking = opts.thinking ?? preset?.thinking ?? false;
  const search = opts.search ?? preset?.search ?? false;

  if (thinking && search) return 'deepseek-reasoner-search';
  if (thinking) return 'deepseek-reasoner';
  if (search) return 'deepseek-chat-search';
  return 'deepseek-chat';
}

export class FreeDeepSeekProvider implements LLMProvider {
  private baseUrl: string;
  private defaultModel: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private readonly REQUEST_TIMEOUT_MS: number = 120000;
  private readonly MAX_RETRY_ATTEMPTS: number = 3;
  private readonly BASE_RETRY_DELAY_MS: number = 1000;
  private readonly MAX_RETRY_DELAY_MS: number = 10000;

  constructor(
    baseUrl: string,
    defaultModel: string = FREE_DEEPSEEK_REAL_MODEL,
    errorHandler: ErrorHandler = new ErrorHandler(),
    outputChannel?: any,
  ) {
    this.baseUrl = (baseUrl || '').replace(/\/$/, '');
    this.defaultModel = defaultModel || FREE_DEEPSEEK_REAL_MODEL;
    this.errorHandler = errorHandler;
    this.outputChannel = outputChannel;
  }

  getProviderName(): string {
    return 'FreeDeepSeek';
  }

  getCapabilities(): LLMProviderCapabilities {
    return {
      streaming: true,
      nativeToolCalls: false,
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: false,
      maxContextLength: 64000,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
    };
  }

  validateConfiguration(): void {
    if (!this.baseUrl) {
      throw new Error('FreeDeepSeek base URL is required');
    }
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[FreeDeepSeek] ${message}`);
    }
  }

  private sanitizeMessages(messages: { role: string; content: string; [k: string]: any }[]) {
    return messages.map((msg) => {
      if (typeof msg.content !== 'string') return msg;
      let content = msg.content;
      content = content.replace(/<file_action[\s\S]*?<\/file_action>/gi, '');
      content = content.replace(/```(?:xml|tool_call|file_action)[\s\S]*?```/gi, '');
      content = content.replace(/<tool_call[\s\S]*?<\/tool_call>/gi, '');
      return { ...msg, content: content.trim() };
    });
  }

  async callAPI(request: LLMRequest): Promise<LLMResponse | AsyncGenerator<any>> {
    const reqOpts = request as any;
    const rawModel = request.model || this.defaultModel;

    // Map the single logical model + selected options onto a proxy alias.
    const alias = resolveProxyAlias(rawModel, {
      thinking: reqOpts.thinking ?? reqOpts.thinking_enabled,
      search: reqOpts.search ?? reqOpts.search_enabled,
      vision: reqOpts.vision,
    });

    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} logical=${rawModel} alias=${alias}`);

    const context: ErrorContext = {
      request: {
        model: alias,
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
            let messages = request.messages && request.messages.length > 0
              ? request.messages.map((msg) => ({
                  role: msg.role,
                  content: msg.content,
                  ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
                  ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
                }))
              : [{ role: 'user', content: request.prompt }];

            messages = this.sanitizeMessages(messages);

            const useStream = reqOpts.stream !== undefined ? reqOpts.stream : true;

            // Send the proxy-accepted ALIAS, never the logical id.
            const body: any = {
              model: alias,
              messages,
              stream: useStream,
              temperature: request.temperature || 0.2,
              top_p: request.topP || 0.95,
              max_tokens: request.maxTokens || 4096,
            };
            // Forward the option flags explicitly. The alias encodes them, but the
            // proxy also gates `reasoning_content` on an explicit `thinking_enabled`
            // field; without it no reasoning deltas are ever emitted. Fall back to
            // the resolved alias so a reasoner alias always sends the flag even when
            // the caller does not stamp `thinking` onto the request.
            const thinkingEnabled = reqOpts.thinking ?? reqOpts.thinking_enabled ?? /reasoner|think/i.test(alias);
            if (thinkingEnabled !== undefined) {
              body.thinking_enabled = thinkingEnabled;
            }
            // Mirror the alias fallback onto `search_enabled` (parity with the
            // `thinking_enabled` line above). Without this a `*-search` alias could
            // be sent with no `search_enabled` field at all.
            const searchEnabled = reqOpts.search ?? reqOpts.search_enabled ?? /search/i.test(alias);
            if (searchEnabled !== undefined) {
              body.search_enabled = searchEnabled;
            }

            // New contract: explicit capability flags alongside the legacy alias.
            // The proxy normalizes `options.*` first, falling back to the legacy
            // `*_enabled` fields and finally the alias, so this is purely additive.
            body.options = {
              search: searchEnabled,
              thinking: thinkingEnabled,
              vision: (reqOpts as any).vision ?? false,
            };

            // Reuse one proxy-side web session across continuations/retries.
            // Absent -> the proxy derives a key from the message prefix.
            const sessionId = (reqOpts as any).session_id ?? (request as any).sessionId;
            if (sessionId) {
              body.session_id = sessionId;
            }
            if (request.tools && request.tools.length > 0) {
              body.tools = request.tools;
            }

            this.log(`Sending to ${this.baseUrl}/v1/chat/completions: model=${alias}, messages=${messages.length}`);

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);

            let response: Response;
            try {
              response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: controller.signal,
              });
            } finally {
              clearTimeout(timeout);
            }

            if (!response.ok) {
              const errorText = await response.text().catch(() => '');
              let errorMessage = `FreeDeepSeek API error: ${response.status} ${response.statusText}`;
              if (response.status === 402) {
                errorMessage = 'FreeDeepSeek API error: 402 Payment Required - insufficient credits.';
              } else if (response.status === 401) {
                errorMessage = 'FreeDeepSeek API error: 401 Unauthorized.';
              } else if (response.status === 429) {
                errorMessage = 'FreeDeepSeek API error: 429 Too Many Requests - rate limited.';
              }
              // Surface the proxy's structured error code (e.g. `session_expired`)
              // so callers can react to a stale web session instead of a generic 401.
              let errorCode: string | undefined;
              if (errorText) {
                try {
                  const parsed = JSON.parse(errorText);
                  if (parsed && typeof parsed.code === 'string') {
                    errorCode = parsed.code;
                  }
                } catch {
                  // errorText is not JSON — keep the raw text only.
                }
              }
              if (!errorCode && response.status === 401) {
                errorCode = 'session_expired';
              }
              const err: any = new Error(errorMessage + (errorText ? ` - ${errorText}` : ''));
              err.status = response.status;
              if (errorCode) err.code = errorCode;
              throw err;
            }

            if (!useStream) {
              const json: any = await response.json();
              const text = json.choices?.[0]?.message?.content || '';
              const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
              const jsonSources = this.extractSources(json);
              return this.toResponse(text, alias, reasoning, json.usage, jsonSources);
            }

            const innerStream = this.streamResponse(response, alias);

            // Synthetic web_search activity: the proxy performs search
            // server-side, so there is no client tool call to render. Emit a
            // start/end pair around the stream so the web_search card can show
            // the query and any returned sources (with a truthful fallback when
            // the proxy returns none).
            const searchOn = body.search_enabled === true;
            const onActivity = reqOpts.onActivity as
              | ((evt: { phase: 'start' | 'end'; query?: string; sources?: Array<{ title?: string; url?: string; snippet?: string }>; fallback?: string; callId?: string; toolName?: string }) => void)
              | undefined;
            if (!searchOn || typeof onActivity !== 'function') {
              return innerStream;
            }
            const lastUser = [...messages].reverse().find((m: any) => m.role === 'user');
            const query = typeof lastUser?.content === 'string' ? lastUser.content.slice(0, 500) : undefined;
            // Unique id shared by the start/end pair so the UI can key exactly
            // one web_search card and never merge/split it with other events.
            const callId = `websearch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const toolName = 'web_search';
            return (async function* () {
              // Do NOT wrap the stream: interleaving a long-lived start/end pair
              // with the assistant token stream causes the web_search card to
              // swallow unrelated model text and to split surrounding result
              // cards. Instead, collect sources while streaming and emit a
              // single self-contained start+end pair AFTER the stream ends.
              let sources: Array<{ title?: string; url?: string; snippet?: string }> | undefined;
              try {
                for await (const chunk of innerStream) {
                  if (chunk && chunk.done && Array.isArray(chunk.sources)) {
                    sources = chunk.sources;
                  }
                  yield chunk;
                }
              } finally {
                const hasSources = Array.isArray(sources) && sources.length > 0;
                const fallback = hasSources
                  ? undefined
                  : `Web search enabled (alias=${alias}) — no structured citations returned by proxy.`;
                // Emit as an atomic pair so the UI renders exactly one card.
                onActivity({ phase: 'start', query, callId, toolName });
                onActivity({ phase: 'end', query, sources: hasSources ? sources : undefined, fallback, callId, toolName });
              }
            })();
          },
          'FreeDeepSeek',
          context,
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
          this.MAX_RETRY_DELAY_MS,
        );
        this.log(`Transient error (attempt ${attempt + 1}/${this.MAX_RETRY_ATTEMPTS + 1}), retrying in ${delay}ms: ${error?.message || error}`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw lastError || new Error('FreeDeepSeek API call failed after retries');
  }

  private async *streamResponse(response: Response, model: string): AsyncGenerator<any> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('FreeDeepSeek API error: response body is not readable');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let fullReasoning = '';
    let usage: any = undefined;
    // Server-side web search: the proxy MAY attach references/citations to a
    // chunk. Collect them; empty if the proxy returns none (observed case).
    const sources: Array<{ title?: string; url?: string; snippet?: string }> = [];

    // Streamed tool calls arrive as OpenAI-style deltas keyed by `index`.
    const toolCallAcc = new Map<number, { id: string; name: string; arguments: string }>();
    let streamedText = false;
    let streamedReasoning = false;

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
          const content = delta?.content || '';
          const reasoning = delta?.reasoning_content || '';
          if (content) {
            fullContent += content;
            streamedText = true;
            yield { text: content, done: false };
          }
          if (reasoning) {
            fullReasoning += reasoning;
            streamedReasoning = true;
            yield { reasoning, done: false };
          }
          const tcDeltas = delta?.tool_calls;
          if (Array.isArray(tcDeltas)) {
            for (const d of tcDeltas) {
              const idx = typeof d?.index === 'number' ? d.index : toolCallAcc.size;
              const acc = toolCallAcc.get(idx) || { id: '', name: '', arguments: '' };
              if (d?.id) acc.id = d.id;
              if (d?.function?.name) acc.name += d.function.name;
              if (d?.function?.arguments) acc.arguments += d.function.arguments;
              toolCallAcc.set(idx, acc);
            }
          }
          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens || 0,
              completionTokens: chunk.usage.completion_tokens || 0,
              totalTokens: chunk.usage.total_tokens || 0,
            };
          }
          // Harvest references/citations if the proxy supplies them. Accept
          // both top-level and choices[0] shapes, and both field names.
          const refs = chunk.references || chunk.citations || chunk.choices?.[0]?.references || chunk.choices?.[0]?.citations;
          if (Array.isArray(refs)) {
            for (const r of refs) {
              if (!r) continue;
              sources.push({
                title: r.title || r.name || undefined,
                url: r.url || r.link || r.href || undefined,
                snippet: r.snippet || r.text || r.content || undefined,
              });
            }
          }
        } catch (e) {
          // ignore malformed SSE line
        }
      }
    }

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
        } catch (e) {
          // ignore
        }
      }
    }

    // The proxy may buffer the entire body, in which case nothing was yielded
    // per-token. Emit whatever we accumulated so the reasoning/text cards still
    // populate instead of silently rendering nothing.
    if (!streamedReasoning && fullReasoning) {
      yield { reasoning: fullReasoning, done: false };
    }
    if (!streamedText && fullContent) {
      yield { text: fullContent, done: false };
    }

    let finalToolCalls = Array.from(toolCallAcc.values())
      .filter((tc) => tc.name)
      .map((tc, i) => ({
        id: tc.id || `call_${i}`,
        name: tc.name,
        arguments: tc.arguments,
      }));

    // Some proxies emit tool calls as text rather than deltas — reuse the same
    // extractor the non-streaming path relies on.
    if (finalToolCalls.length === 0 && fullContent) {
      try {
        const extracted = extractToolCallFromText(fullContent);
        if (extracted && extracted.length > 0) {
          finalToolCalls = extracted.map((tc, i) => ({
            id: tc.id || `call_${i}`,
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          }));
        }
      } catch (e) {
        // best-effort
      }
    }

    // Empty-200 guard: a stale proxy web session answers 200 with an empty
    // body. Treat "no text, no reasoning, no tool calls, no sources" as a typed
    // `session_expired` error so callers can re-authenticate instead of
    // rendering an empty card.
    const hasAnyOutput =
      streamedText ||
      streamedReasoning ||
      fullContent.length > 0 ||
      fullReasoning.length > 0 ||
      finalToolCalls.length > 0 ||
      sources.length > 0;
    if (!hasAnyOutput) {
      const err: any = new Error('FreeDeepSeek API error: empty response body (likely a stale proxy session).');
      err.status = 401;
      err.code = 'session_expired';
      throw err;
    }

    // Terminal chunk. MUST use camelCase `toolCalls` and MUST NOT be an
    // LLMResponse — that object uses `text`/`tool_calls` and the bridge drain
    // loop would re-append the whole body and drop the tool calls.
    yield {
      done: true,
      toolCalls: finalToolCalls.length > 0 ? finalToolCalls : undefined,
      tokenUsage: usage
        ? { prompt: usage.promptTokens, completion: usage.completionTokens }
        : undefined,
      sources: sources.length > 0 ? sources : undefined,
    };
  }

  /** Harvest references/citations from a non-stream JSON body (top-level or choices[0]). */
  private extractSources(json: any): Array<{ title?: string; url?: string; snippet?: string }> | undefined {
    const refs = json?.references || json?.citations || json?.choices?.[0]?.references || json?.choices?.[0]?.citations;
    if (!Array.isArray(refs)) return undefined;
    const out: Array<{ title?: string; url?: string; snippet?: string }> = [];
    for (const r of refs) {
      if (!r) continue;
      out.push({
        title: r.title || r.name || undefined,
        url: r.url || r.link || r.href || undefined,
        snippet: r.snippet || r.text || r.content || undefined,
      });
    }
    return out.length > 0 ? out : undefined;
  }

  private toResponse(
    text: string,
    model: string,
    reasoning: string,
    usage: any,
    sources?: Array<{ title?: string; url?: string; snippet?: string }>,
  ): LLMResponse {
    const response: LLMResponse = {
      text,
      model,
      provider: 'FreeDeepSeek',
    };
    if (reasoning) response.reasoning = reasoning;
    if (usage) response.usage = usage;
    if (sources && sources.length > 0) (response as any).sources = sources;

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
      // best-effort
    }

    return response;
  }
}
