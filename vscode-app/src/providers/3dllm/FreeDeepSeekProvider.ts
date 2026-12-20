/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * FreeDeepSeek provider — standalone, option-driven DeepSeek provider.
 *
 * Since the Sep-2026 DeepSeek Web unification the proxy serves a SINGLE model,
 * `deepseek-v4.1-flash`. The UI exposes exactly that id, and thinking / web
 * search are request options — never other model ids:
 *
 *   body = { model: 'deepseek-v4.1-flash', thinking: ..., search: ... }
 *
 * This is the deliberate opposite of the `3dllm` provider, which still selects
 * a wire alias (`deepseek-chat`, `deepseek-reasoner`, `*-search`) from the same
 * toggles. No alias is ever sent from here: the legacy proxy ids are accepted
 * on input (a stored config may still name one) and only seed the option
 * defaults via `ALIAS_PRESETS`.
 *
 * This provider does NOT extend ThreeDLlmProvider; it re-implements the
 * transport machinery (sanitization, retries, SSE streaming, tool extraction)
 * so it is fully independent. (`@anchor:free-deepseek-real-model`)
 */

import {LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse} from '../../types/provider-types';
import {ErrorHandler} from '../../core/ErrorHandler';
import {ErrorContext} from '../../core/types';
import {extractToolCallFromText} from '../common/toolCalls';

/** The single logical model exposed in the UI, sent verbatim on the wire. */
export const FREE_DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash';

/**
 * True for the retired logical id spellings (`deepseek-v4.1-flash`,
 * `deepseek-v4-flash`). Kept for callers that still test a stored id.
 * (`@anchor:free-deepseek-real-model`)
 */
export function isFreeDeepSeekLogicalModel(modelId: string): boolean {
  return /^deepseek-v4[.-]1?[.-]?flash$/i.test((modelId || '').trim());
}

/**
 * True for legacy proxy ids that the reworked proxy marks `supported: false`
 * (expert-search, vision). Callers should not enable thinking/search for these
 * beyond what ALIAS_PRESETS supplies. (`@anchor:free-deepseek-unsupported-aliases`)
 */
export function isDeprecatedUnsupportedAlias(modelId: string): boolean {
  const key = (modelId || '').trim().toLowerCase();
  return key === 'deepseek-expert-search' || key === 'deepseek-vision';
}

export interface FreeDeepSeekSelection {
  thinking: boolean;
  search: boolean;
  vision: boolean;
}

/**
 * Preset capability flags for a legacy proxy id. Used only as INPUT defaults
 * when a stored config still names one; it never selects a wire model.
 * (`@anchor:free-deepseek-legacy-presets`)
 */
const ALIAS_PRESETS: Record<string, Omit<FreeDeepSeekSelection, 'vision'> & { vision?: boolean }> = {
  // Canonical model — no preset flags needed, defaults stay off.
  'deepseek-v4.1-flash': { thinking: false, search: false },
  'deepseek-v4-flash': { thinking: false, search: false },
  // Legacy input-only aliases. Values mirror server.js LEGACY_MODEL_ALIASES
  // exactly; they only seed defaults when a stored config still names one.
  'deepseek-chat': { thinking: false, search: false },
  'deepseek-v3': { thinking: false, search: false },
  'deepseek-default': { thinking: false, search: false },
  'deepseek-coder': { thinking: false, search: false },
  'deepseek-reasoner': { thinking: true, search: false },
  'deepseek-r1': { thinking: true, search: false },
  // NOTE: expert mode is rejected upstream (server.js: { thinking: false }).
  'deepseek-expert': { thinking: false, search: false },
  'deepseek-v4-pro': { thinking: true, search: false },
  'deepseek-chat-search': { thinking: false, search: true },
  'deepseek-default-search': { thinking: false, search: true },
  // NOTE: expert-search is unsupported upstream; preset reflects proxy defaults
  // so a stale config does not silently enable thinking.
  'deepseek-expert-search': { thinking: false, search: true },
  'deepseek-reasoner-search': { thinking: true, search: true },
  'deepseek-r1-search': { thinking: true, search: true },
  // NOTE: vision is `supported: false` upstream (backend_err_by_model).
  'deepseek-vision': { thinking: false, search: false },
};

/**
 * The model id sent on the wire: always `deepseek-v4.1-flash`, whatever the
 * caller passes. A stored legacy alias is mapped here too, so an old config can
 * never put a proxy id (`deepseek-chat`, `deepseek-v4-pro`, `*-search`) on the
 * wire — those ids belong to the `3dllm` scheme.
 * (`@anchor:free-deepseek-wire-id`)
 * (`@anchor:free-deepseek-real-model`)
 */
export function resolveProxyAlias(model: string): string {
  void model;
  return FREE_DEEPSEEK_REAL_MODEL;
}


export class FreeDeepSeekProvider implements LLMProvider {
  private baseUrl: string;
  private defaultModel: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private readonly REQUEST_TIMEOUT_MS: number = 120000;
  /** Disabled for free-deepseek: the proxy blocks/auth-fails immediately and
   *  returns errors to the client, so client-side retries only add latency
   *  without helping. Set to 0 = exactly one attempt, no retry. */
  private readonly MAX_RETRY_ATTEMPTS: number = 0;
  private readonly BASE_RETRY_DELAY_MS: number = 1000;
  private readonly MAX_RETRY_DELAY_MS: number = 10000;
  /** The prompt channel has no `tools[]`; report the fact once, never per call. */
  private warnedUnsupportedTools = false;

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

    // ONE wire model; thinking / search travel as options. A stored legacy id
    // only seeds the option defaults, it is never sent.
    // (`@anchor:free-deepseek-real-model`)
    const preset = ALIAS_PRESETS[(rawModel || '').trim().toLowerCase()];
    const selection: FreeDeepSeekSelection = {
      thinking: reqOpts.thinking ?? reqOpts.thinking_enabled ?? preset?.thinking ?? false,
      search: reqOpts.search ?? reqOpts.search_enabled ?? preset?.search ?? false,
      vision: reqOpts.vision ?? preset?.vision ?? false,
    };
    const model = resolveProxyAlias(rawModel);

    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} requested=${rawModel} model=${model} thinking=${selection.thinking} search=${selection.search}`);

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

            // ONE model id; thinking/search/vision are options on it.
            // (`@anchor:free-deepseek-real-model`)
            const body: any = {
              model,
              messages,
              stream: useStream,
              temperature: request.temperature || 0.2,
              top_p: request.topP || 0.95,
              max_tokens: request.maxTokens || 4096,
              // The proxy gates `reasoning_content` / server-side search on
              // these flags; the `*_enabled` spellings are mirrored for proxy
              // builds that only read one of the two names.
              thinking: selection.thinking,
              search: selection.search,
              thinking_enabled: selection.thinking,
              search_enabled: selection.search,
            };
            if (selection.vision) {
              body.vision = true;
            }

            // Additive capability block (newer proxy contract).
            body.options = {
              search: selection.search,
              thinking: selection.thinking,
              vision: selection.vision,
            };

            // Reuse one proxy-side web session across continuations/retries.
            // Absent -> the proxy derives a key from the message prefix.
            const sessionId = (reqOpts as any).session_id ?? (request as any).sessionId;
            if (sessionId) {
              body.session_id = sessionId;
            }
            // Prompt channel: tools travel in the system prompt, never on the
            // wire. `ToolRequestComposer` must not hand us `tools`; if a direct
            // caller does, say so once instead of silently dropping it.
            // (`@anchor:tooling-descriptor`)
            if (request.tools && request.tools.length > 0 && !this.warnedUnsupportedTools) {
              this.warnedUnsupportedTools = true;
              this.log(`ignoring ${request.tools.length} tools: free-deepseek uses the prompt channel (no tools[] on the wire)`);
            }

            this.log(`Sending to ${this.baseUrl}/v1/chat/completions: model=${model}, thinking=${selection.thinking}, search=${selection.search}, messages=${messages.length}`);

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
              return this.toResponse(text, model, reasoning, json.usage, jsonSources);
            }

            const innerStream = this.streamResponse(response, model);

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
            const searchCardFallback =
              `Web search enabled (model=${model}, thinking=${selection.thinking}) — no structured citations returned by proxy.`;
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
                const fallback = hasSources ? undefined : searchCardFallback;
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
    let reasoningBuffer = '';
    let lastReasoningYield = Date.now();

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
            reasoningBuffer += reasoning;
            const now = Date.now();
            if (now - lastReasoningYield >= 100) {
              yield { reasoning: reasoningBuffer, done: false };
              reasoningBuffer = '';
              lastReasoningYield = now;
            }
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
            streamedReasoning = true;
            reasoningBuffer += delta.reasoning_content;
          }
        } catch (e) {
          // ignore
        }
      }
    }

    // Flush any batched reasoning not yet yielded at end of stream.
    if (reasoningBuffer.length > 0) {
      yield { reasoning: reasoningBuffer, done: false };
      reasoningBuffer = '';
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
