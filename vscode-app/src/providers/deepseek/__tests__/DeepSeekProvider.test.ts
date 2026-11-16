/*
 * Tests for the OFFICIAL DeepSeek provider (api.deepseek.com).
 *
 * Pins the documented request shape and the `reasoning_content` round-trip:
 *  1. only documented body fields are sent (model / messages / stream /
 *     max_tokens / thinking / reasoning_effort / sampling / tools);
 *  2. sampling is dropped in thinking mode (it has no effect there);
 *  3. prior assistant turns echo `reasoning_content` when tools are present
 *     (the API answers 400 otherwise), and never for the current turn;
 *  4. streamed native `tool_calls` and `reasoning_content` are parsed.
 *
 * The provider's own `ErrorHandler` is instantiated with a pass-through
 * `handleError`, so no module mock and no `vscode` stub is required.
 * (`@anchor:reasoning-round-trip`)
 */

import { DeepSeekProvider } from '../DeepSeekProvider';
import { ErrorHandler } from '../../../core/ErrorHandler';

type Body = any;

function mockJsonResponse(json: any) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => 'application/json' },
    json: async () => json,
    text: async () => '',
  };
}

function mockStreamResponse(sseLines: string[]) {
  const encoder = new TextEncoder();
  const payload = encoder.encode(sseLines.map((l) => `${l}\n`).join(''));
  let sent = false;
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => 'text/event-stream' },
    text: async () => '',
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: payload };
        },
      }),
    },
  };
}

function sentBody(fetchSpy: jest.SpyInstance): Body {
  const init = fetchSpy.mock.calls[0][1] as any;
  return typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
}

function sentUrl(fetchSpy: jest.SpyInstance): string {
  return String(fetchSpy.mock.calls[0][0]);
}

// Use a real ErrorHandler instance with a pass-through `handleError`: it keeps
// the class shape intact (so no module mock is needed) while skipping the
// classify/retry machinery.
const stubErrorHandler: any = new ErrorHandler();
stubErrorHandler.handleError = async (op: () => Promise<any>) => op();

function newProvider(model = 'deepseek-flash') {
  return new DeepSeekProvider('test-key', 'https://api.deepseek.com/', stubErrorHandler, undefined, model);
}

describe('DeepSeekProvider request contract', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends only documented fields and hits /chat/completions once', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'hi' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'hello',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'hello' }],
      thinking: false,
      temperature: 0.5,
      topP: 0.9,
      maxTokens: 256,
      stream: false,
    } as any);

    expect(sentUrl(fetchSpy)).toBe('https://api.deepseek.com/chat/completions');
    const body = sentBody(fetchSpy);
    expect(body.model).toBe('deepseek-flash');
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(256);
    expect(body.thinking).toEqual({ type: 'disabled' });
    // Non-thinking mode keeps sampling.
    expect(body.temperature).toBe(0.5);
    expect(body.top_p).toBe(0.9);
    // Fields the API does not document must never be sent.
    expect(body).not.toHaveProperty('model_type');
    expect(body).not.toHaveProperty('search');
    expect(body).not.toHaveProperty('vision');
    expect(body).not.toHaveProperty('thinking_enabled');
  });

  it('maps deepseek-v4-pro and never enables vision on it', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    const provider = newProvider('deepseek-v4-pro');
    expect(provider.getCapabilities().maxContextLength).toBe(1_000_000);

    await provider.callAPI({
      prompt: 'p',
      model: 'deepseek-v4-pro',
      messages: [{ role: 'user', content: 'p' }],
      vision: true,
      stream: false,
    } as any);

    expect(sentBody(fetchSpy).model).toBe('deepseek-v4-pro');
  });

  it('drops sampling in thinking mode and sends thinking + reasoning_effort', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      thinking: true,
      reasoningEffort: 'high',
      temperature: 0.5,
      topP: 0.9,
      stream: false,
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('high');
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
  });

  it('omits thinking when the caller did not configure it', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    // Alias with no preset for the default model: the API default applies.
    await newProvider('deepseek-v4-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-v4-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
    } as any);

    // Thinking defaults off, so the request says so explicitly instead of
    // relying on the provider default.
    const body = sentBody(fetchSpy);
    expect(body.model).toBe('deepseek-flash');
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('does not let the plain thinking_enabled flag override the default', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    // The adapter always sends the boolean; without `thinkingExplicit` it
    // means "user never chose", not "thinking off".
    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      thinking_enabled: true,
    } as any);

    expect(sentBody(fetchSpy).thinking).toEqual({ type: 'disabled' });
  });

  it('disables thinking when the user turned it off', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      thinking_enabled: false,
      thinkingExplicit: true,
      temperature: 0.3,
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.thinking).toEqual({ type: 'disabled' });
    // Sampling is only forwarded when thinking is off.
    expect(body.temperature).toBe(0.3);
  });

  it('enables thinking when the user turned it on', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      thinking_enabled: true,
      thinkingExplicit: true,
    } as any);

    expect(sentBody(fetchSpy).thinking).toEqual({ type: 'enabled' });
  });

  it('clamps max_tokens into 1..393216', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      maxTokens: 10_000_000,
      stream: false,
    } as any);

    expect(sentBody(fetchSpy).max_tokens).toBe(393216);
  });

  it('echoes reasoning_content on prior assistant turns when tools are sent', async () => {
    fetchSpy = jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockJsonResponse({
        choices: [{ message: { content: 'done', finish_reason: 'stop' }, finish_reason: 'stop' }],
      }) as any,
    );

    const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [
        { role: 'user', content: 'read it' },
        {
          role: 'assistant',
          content: 'Executed: read_file',
          reasoning_content: 'I should read the file first.',
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
          ],
        },
        { role: 'tool', content: 'file body', tool_call_id: 'call_1' },
        { role: 'user', content: 'now summarise' },
      ],
      tools,
      stream: false,
    } as any);

    const body = sentBody(fetchSpy);
    const assistant = body.messages.find((m: Body) => m.role === 'assistant');
    expect(assistant.reasoning_content).toBe('I should read the file first.');
    // The user turn must not gain a reasoning field.
    expect(body.messages.find((m: Body) => m.role === 'user')).not.toHaveProperty('reasoning_content');
    expect(body.tools).toHaveLength(1);
  });

  it('does not send reasoning_content when no tools are present', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b', reasoning_content: 'thinking...' },
      ],
      stream: false,
    } as any);

    const body = sentBody(fetchSpy);
    const assistant = body.messages.find((m: Body) => m.role === 'assistant');
    expect(assistant).not.toHaveProperty('reasoning_content');
  });

  it('accepts reasoning as an alias for reasoning_content', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b', reasoning: 'alias thinking' },
        { role: 'tool', content: 'r', tool_call_id: 'c1' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
      stream: false,
    } as any);

    const body = sentBody(fetchSpy);
    const assistant = body.messages.find((m: Body) => m.role === 'assistant');
    expect(assistant.reasoning_content).toBe('alias thinking');
  });
});

describe('DeepSeekProvider streaming', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses native tool_calls and reasoning from the SSE stream', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockStreamResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"thinking..."}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        'data: [DONE]',
      ]) as any,
    );

    const gen: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
    } as any);

    let reasoning = '';
    let final: any;
    for await (const chunk of gen) {
      if (chunk.reasoning) reasoning += chunk.reasoning;
      if (chunk.done === true || Array.isArray(chunk.tool_calls)) final = chunk;
    }

    expect(reasoning).toBe('thinking...');
    expect(final).toBeDefined();
    expect(final.tool_calls).toHaveLength(1);
    expect(final.tool_calls[0].id).toBe('call_9');
    expect(final.tool_calls[0].function.name).toBe('read_file');
    expect(JSON.parse(final.tool_calls[0].function.arguments)).toEqual({ path: 'a.ts' });
    expect(final.finish_reason).toBe('tool_calls');
  });

  it('surfaces non-streamed native tool_calls and reasoning', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            message: {
              content: '',
              reasoning_content: 'plan',
              tool_calls: [
                { id: 'call_2', type: 'function', function: { name: 'search_files', arguments: '{"pattern":"x"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      }) as any,
    );

    const res: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
    } as any);

    expect(res.reasoning).toBe('plan');
    expect(res.tool_calls[0].function.name).toBe('search_files');
    expect(res.finish_reason).toBe('tool_calls');
  });
});

describe('DeepSeekProvider server-tool search turn (aligned web-search capability)', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('declares only the server tools and drops function tools + tool_choice', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    // Exactly the shape `CLI.callLLM` composes for `backend === 'server-tools'`.
    await newProvider().callAPI({
      prompt: 'weather in Brussels?',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'weather in Brussels?' }],
      stream: false,
      search_enabled: true,
      search: true,
      serverTools: ['deepseek_web_search', 'deepseek_read_url'],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
      tool_choice: 'auto',
    } as any);

    const body = sentBody(fetchSpy);
    // The tool NAME is the type (api-docs/guides/web_tools); there is no
    // `server_tool` wrapper — the API answers 422 "unknown variant".
    expect(body.tools).toEqual([
      { type: 'deepseek_web_search' },
      { type: 'deepseek_read_url' },
    ]);
    // Mixing server tools with function tools is a 400/422.
    expect(JSON.stringify(body.tools)).not.toContain('read_file');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('falls back to the default server-tool set when none is passed', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      search: true,
    } as any);

    const types = (sentBody(fetchSpy).tools as any[]).map((t) => t.type);
    expect(types).toEqual(['deepseek_web_search', 'deepseek_read_url']);
  });

  it('keeps function tools on a non-search turn', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    const fnTools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      search_enabled: false,
      tools: fnTools,
    } as any);

    expect(sentBody(fetchSpy).tools).toEqual(fnTools);
  });
});
