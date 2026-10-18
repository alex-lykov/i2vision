/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek Provider implementation with unified error handling.
 *
 * This is a standalone provider that mirrors the 3D-LLM provider's machinery
 * (message sanitization, exponential-backoff retries, streaming SSE parsing,
 * tool-call extraction) but targets the REAL DeepSeek API and authenticates
 * with an apiKey via the Authorization header.
 *
 * Differences vs. ThreeDLlmProvider: auth (apiKey + baseUrl) only.
 */

import {LLMProvider, LLMProviderCapabilities, LLMRequest, LLMResponse} from '../../types/provider-types';
import {ErrorHandler} from '../../core/ErrorHandler';
import {ErrorContext} from '../../core/types';
import {extractToolCallFromText} from '../common/toolCalls';
import {
  resolveDeepSeekSelection,
  DeepSeekModelSelection,
} from './DeepSeekModels';

export class DeepSeekProvider implements LLMProvider {
  private apiKey: string;
  private baseUrl: string;
  private errorHandler: ErrorHandler;
  private outputChannel?: any;
  private defaultModel: string;
  private readonly REQUEST_TIMEOUT_MS: number = 120000; // 2 min for full chat completion (streaming)
  private readonly MAX_RETRY_ATTEMPTS: number = 3;
  private readonly BASE_RETRY_DELAY_MS: number = 1000; // 1 second base delay
  private readonly MAX_RETRY_DELAY_MS: number = 10000; // 10 seconds max delay

  constructor(apiKey: string, baseUrl: string, errorHandler: ErrorHandler, outputChannel?: any, defaultModel: string = 'deepseek-chat') {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.errorHandler = errorHandler;
    this.outputChannel = outputChannel;
    this.defaultModel = defaultModel;
  }

  getProviderName(): string {
    return 'DeepSeek';
  }

  getCapabilities(): LLMProviderCapabilities {
    return {
      streaming: true,
      nativeToolCalls: false,   // prompt-emulated tools; extract from text
      structuredMessages: true,
      sessionManagement: false,
      contextCompaction: false,
      authRequired: true,
      maxContextLength: 64000,
      chatEndpoint: '/v1/chat/completions',
      healthEndpoint: '/v1/models',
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
      this.outputChannel.appendLine(`[DeepSeek] ${message}`);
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
    const selection: DeepSeekModelSelection = resolveDeepSeekSelection(rawModel, {
      thinking: request.thinking,
      search: request.search,
      vision: request.vision,
    });
    // Real model id + discrete option flags (NOT an alias-combined id).
    const model = selection.model;
    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 6)}`;
    this.log(`callAPI START id=${callId} model=${model}`);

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
            let messages = request.messages && request.messages.length > 0
              ? request.messages.map((msg) => ({
                  role: msg.role,
                  content: msg.content,
                  ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
                  ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
                }))
              : [{ role: 'user', content: request.prompt }];

            // Sanitize messages before sending (strip XML/file_action contamination).
            messages = this.sanitizeMessages(messages);

            this.log(`Sending to ${this.baseUrl}/v1/chat/completions: model=${model}, messages=${messages.length}, roles=[${messages.map((m) => m.role).join(',')}]`);

            const useStream = (request as any).stream !== undefined ? (request as any).stream : true;

            const body: any = {
              model: selection.model,
              model_type: selection.modelType,
              messages: messages,
              stream: useStream,
              temperature: request.temperature || 0.2,
              top_p: request.topP || 0.95,
              max_tokens: request.maxTokens || 4096,
            };
            if (selection.thinking) body.thinking = true;
            if (selection.search) body.search = true;
            if (selection.vision) body.vision = true;

            // Forward tools if provided (OpenAI-compatible tools parameter).
            if (request.tools && request.tools.length > 0) {
              body.tools = request.tools;
            }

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
              let errorMessage = `DeepSeek API error: ${response.status} ${response.statusText}`;
              if (response.status === 402) {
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
              const text = json.choices?.[0]?.message?.content || '';
              const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
              return this.toResponse(text, model, reasoning, json.usage, request);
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

    // Emit final aggregated result (with tool calls extracted from text).
    yield this.toResponse(fullContent, model, fullReasoning, usage, request);
  }

  /** Build the final LLMResponse, extracting prompt-emulated tool calls from text. */
  private toResponse(text: string, model: string, reasoning: string, usage: any, request: LLMRequest): LLMResponse {
    const response: LLMResponse = {
      text: text,
      model: model,
      provider: 'DeepSeek',
    };
    if (reasoning) response.reasoning = reasoning;
    if (usage) response.usage = usage;

    // Extract tool calls from text (5-strategy, shared with 3d-LLM provider).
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
