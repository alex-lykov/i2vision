/*
 * Inception Provider implementation – placeholder for the Inception LLM service.
 *
 * This provider mirrors the DeepSeekProvider but assumes a simple API key‑less
 * endpoint that follows the OpenAI chat‑completion contract (JSON request/response,
 * optional streaming via Server‑Sent Events). It is intended as a starting point for
 * integration with the Inception service.
 */

import { LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse } from '../../types/provider-types';
import { ErrorHandler } from '../../core/ErrorHandler';
import { ErrorContext } from '../../core/types';
import { extractToolCallFromText } from '../common/toolCalls';

export class InceptionProvider implements LLMProvider {
  private baseUrl: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private readonly REQUEST_TIMEOUT_MS: number = 120000; // 2 min
  private readonly MAX_RETRY_ATTEMPTS: number = 3;
  private readonly BASE_RETRY_DELAY_MS: number = 1000;
  private readonly MAX_RETRY_DELAY_MS: number = 10000;

  constructor(baseUrl: string, errorHandler: ErrorHandler, outputChannel?: any) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.errorHandler = errorHandler;
    this.outputChannel = outputChannel;
  }

  getProviderName(): string {
    return 'Inception';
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
      throw new Error('Inception base URL is required');
    }
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[Inception] ${message}`);
    }
  }

  /** Strip any XML / tool‑call artefacts that could appear in assistant messages. */
  private sanitizeMessages(messages: { role: string; content: string; [k: string]: any }[]): { role: string; content: string; [k: string]: any }[] {
    return messages.map((msg) => {
      if (typeof msg.content !== 'string') return msg;
      let content = msg.content;
      content = content.replace(/<file_action[\s\S]*?<\/file_action>/gi, '');
      content = content.replace(/```(?:xml|tool_call|file_action)[\s\S]*?```/gi, '');
      content = content.replace(/<tool_call[\s\S]*?<\/tool_call>/gi, '');
      return { ...msg, content: content.trim() };
    });
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
    };
  }

  async callAPI(request: LLMRequest): Promise<LLMResponse | AsyncGenerator<any>> {
    const model = request.model || 'inception-default';
    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} model=${model}`);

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

            messages = this.sanitizeMessages(messages);

            const useStream = (request as any).stream !== undefined ? (request as any).stream : true;

            const body: any = {
              model,
              messages,
              stream: useStream,
              temperature: request.temperature ?? 0.2,
              top_p: request.topP ?? 0.95,
              max_tokens: request.maxTokens ?? 4096,
            };

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);

            let response: Response;
            try {
              response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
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
              const err: any = new Error(`Inception API error: ${response.status} ${response.statusText}${errorText ? ' - ' + errorText : ''}`);
              err.status = response.status;
              throw err;
            }

            if (!useStream) {
              const json: any = await response.json();
              const text = json.choices?.[0]?.message?.content || '';
              const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
              return this.toResponse(text, model, reasoning, json.usage, request);
            }

            // Streaming – return async generator.
            return this.streamResponse(response, model, request);
          },
          'Inception',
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
    throw lastError || new Error('Inception API call failed after retries');
  }

  /** Parse streaming SSE response into incremental chunks. */
  private async *streamResponse(response: Response, model: string, request: LLMRequest): AsyncGenerator<any> {
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Inception API error: response body is not readable');
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let fullReasoning = '';
    let usage: any = undefined;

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
            yield { text: content, done: false };
          }
          if (reasoning) {
            fullReasoning += reasoning;
            yield { reasoning, done: false };
          }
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
        } catch (e) {
          // ignore
        }
      }
    }

    // Emit final aggregated response.
    yield this.toResponse(fullContent, model, fullReasoning, usage, request);
  }

  /** Build final LLMResponse, extracting tool calls from the accumulated text. */
  private toResponse(text: string, model: string, reasoning: string, usage: any, request: LLMRequest): LLMResponse {
    const response: LLMResponse = {
      text,
      model,
      provider: 'Inception',
    };
    if (reasoning) response.reasoning = reasoning;
    if (usage) response.usage = usage;

    // Extract tool calls from text (prompt‑emulated).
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
      // best‑effort – ignore extraction errors
    }
    return response;
  }
}
