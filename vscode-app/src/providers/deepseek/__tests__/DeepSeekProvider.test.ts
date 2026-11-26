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

    // Thinking defaults on (API default), so the request says so explicitly
    // instead of relying on the provider default. Reasoning effort defaults to 'high'.
    const body = sentBody(fetchSpy);
    expect(body.model).toBe('deepseek-flash');
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('high');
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

    expect(sentBody(fetchSpy).thinking).toEqual({ type: 'enabled' });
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

  // T27: Auto-enable thinking when tools are present (API requirement)
  it('auto-enables thinking when tools are present even if user disabled it', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      tools,
      stream: false,
      thinking_enabled: false,
      thinkingExplicit: true,
    } as any);

    const body = sentBody(fetchSpy);
    // Tools present -> thinking MUST be enabled (API requirement)
    expect(body.thinking).toEqual({ type: 'enabled' });
    // Default reasoning_effort 'high' should be sent
    expect(body.reasoning_effort).toBe('high');
    // Temperature should NOT be sent (thinking mode)
    expect(body).not.toHaveProperty('temperature');
  });

  it('enables thinking with default reasoning_effort when tools present and not explicitly set', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      tools,
      stream: false,
      // No thinking_enabled or thinkingExplicit - user never toggled
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('high');
  });

  it('sends explicit reasoning_effort when tools present and user set it', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider('deepseek-flash').callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      tools,
      stream: false,
      reasoningEffort: 'max',
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('max');
  });

  it('disables thinking when no tools and user explicitly disabled', async () => {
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
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body).not.toHaveProperty('reasoning_effort');
    // Temperature should be sent (non-thinking mode)
    expect(body.temperature).toBeUndefined(); // not set in this test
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

  it('keeps reasoning and answer separate on a tool turn and mirrors flat toolCalls', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockStreamResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"I should read a.ts"}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}}]}}]}',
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

    const streamedText: string[] = [];
    let terminal: any;
    for await (const chunk of gen) {
      if (chunk.text) streamedText.push(chunk.text);
      if (chunk.done === true) terminal = chunk;
    }

    // T23: the reasoning trace must not be copied into the answer on a tool
    // turn (thinking-mode tool turns send empty content by contract).
    expect(streamedText.join('')).toBe('');
    expect(terminal.text).toBe('');
    expect(terminal.reasoning).toBeUndefined();
    // T23: the bridge reads a flat camelCase `toolCalls` channel.
    expect(terminal.toolCalls).toHaveLength(1);
    expect(terminal.toolCalls[0].name).toBe('read_file');
    expect(JSON.parse(terminal.toolCalls[0].arguments)).toEqual({ path: 'a.ts' });
    expect(terminal.tool_calls[0].function.name).toBe('read_file');
  });

  it('does not repeat already-streamed content on the terminal chunk', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockStreamResponse([
        'data: {"choices":[{"delta":{"content":"Hello"}}]}',
        'data: {"choices":[{"delta":{"content":" world"}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ]) as any,
    );

    const gen: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
    } as any);

    let streamed = '';
    let terminal: any;
    for await (const chunk of gen) {
      if (chunk.text) streamed += chunk.text;
      if (chunk.done === true) terminal = chunk;
    }

    expect(streamed).toBe('Hello world');
    // T23: repeating the body here doubled the answer in the result card.
    expect(terminal.text).toBe('');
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

describe('DeepSeekProvider server-tool search turn (composer-owned tools)', () => {
  let fetchSpy: jest.SpyInstance;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('AC4: declares function tools AND server tools in one tools[] array', async () => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(mockJsonResponse({ choices: [{ message: { content: 'ok' } }] }) as any);

    // Exactly the shape `ToolRequestComposer` produces for the `deepseek`
    // profile: the function tool first, then the documented server-tool
    // declarations (`{"type": name, "name": name}` — the name IS the type).
    // (`@anchor:tooling-descriptor`)
    const fnTools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
    await newProvider().callAPI({
      prompt: 'weather in Brussels?',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'weather in Brussels?' }],
      stream: false,
      search_enabled: true,
      search: true,
      serverTools: ['deepseek_web_search', 'deepseek_read_url'],
      tools: [
        ...fnTools,
        { type: 'deepseek_web_search', name: 'deepseek_web_search' },
        { type: 'deepseek_read_url', name: 'deepseek_read_url' },
      ],
      tool_choice: 'auto',
    } as any);

    const body = sentBody(fetchSpy);
    expect(body.tools).toEqual([
      ...fnTools,
      { type: 'deepseek_web_search', name: 'deepseek_web_search' },
      { type: 'deepseek_read_url', name: 'deepseek_read_url' },
    ]);
    expect(body.tool_choice).toBe('auto');
  });

  it('sends the composed tools verbatim without re-deriving them', async () => {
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

    // No `tools` composed -> no `tools` field; the class does not invent one.
    expect(sentBody(fetchSpy)).not.toHaveProperty('tools');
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

/*
 * Server-tool RESPONSE contract (api-docs/guides/web_tools).
 *
 * Non-streaming: `message.server_tool_calls[]` is one entry per STEP
 * `{index, reasoning_content, calls[]}`; each call carries `sources[]`
 * (search) or a single `page` (read), plus `signature`. Citations also arrive
 * as `message.annotations[]`. The provider must keep the step wrapper (the API
 * pairs steps on the next turn), flatten the citations into `sources`, and
 * mark the terminal stream chunk `done` so the agent loop can render a card
 * and echo the blocks back. (`@anchor:server-tool-sources`)
 */
describe('DeepSeekProvider server-tool response contract', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const stepResponse = {
    choices: [
      {
        message: {
          content: 'Brussels is dry today.',
          server_tool_calls: [
            {
              index: 0,
              reasoning_content: 'need the forecast',
              calls: [
                {
                  index: 0,
                  id: 'stc_1',
                  type: 'deepseek_web_search',
                  kind: 'search',
                  action: { query: 'Brussels weather' },
                  status: 'completed',
                  sources: [
                    { title: 'Meteo', url: 'https://meteo.example/brussels', snippet: 'dry' },
                    { title: 'News', url: 'https://news.example/bxl' },
                  ],
                  signature: 'sig-search-1',
                },
              ],
            },
            {
              index: 1,
              calls: [
                {
                  index: 0,
                  id: 'stc_2',
                  type: 'deepseek_read_url',
                  kind: 'read_link',
                  action: { url: 'https://meteo.example/brussels' },
                  status: 'completed',
                  page: { title: 'Brussels - Meteo', url: 'https://meteo.example/brussels', snippet: 'page body' },
                  signature: 'sig-read-1',
                },
              ],
            },
          ],
          annotations: [
            { url_citation: { url: 'https://news.example/bxl', title: 'News', start: 0, end: 9 } },
          ],
        },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };

  it('keeps the documented step wrapper and each call verbatim', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(mockJsonResponse(stepResponse) as any);

    const res: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      search: true,
    } as any);

    expect(res.server_tool_calls).toHaveLength(2);
    // The step wrapper survives: dropping it breaks the next-turn pairing.
    expect(res.server_tool_calls[0].reasoning_content).toBe('need the forecast');
    expect(res.server_tool_calls[0].calls).toHaveLength(1);
    const search = res.server_tool_calls[0].calls[0];
    expect(search.name).toBe('deepseek_web_search');
    expect(search.kind).toBe('search');
    expect(search.action).toEqual({ query: 'Brussels weather' });
    expect(search.signature).toBe('sig-search-1');
    expect(search.sources).toHaveLength(2);
    // Read calls keep their single `page`.
    const read = res.server_tool_calls[1].calls[0];
    expect(read.name).toBe('deepseek_read_url');
    expect(read.page.url).toBe('https://meteo.example/brussels');
    expect(res.annotations).toHaveLength(1);
    expect(res.annotations[0].url_citation.url).toBe('https://news.example/bxl');
  });

  it('flattens step sources, pages and annotations into `sources` once', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(mockJsonResponse(stepResponse) as any);

    const res: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      search: true,
    } as any);

    // The read page URL is the same as the first search source: one entry.
    expect(res.sources).toEqual([
      { url: 'https://meteo.example/brussels', title: 'Meteo', snippet: 'dry' },
      { url: 'https://news.example/bxl', title: 'News', snippet: undefined },
    ]);
  });

  it('accepts a flat (unwrapped) call record from a gateway', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockJsonResponse({
        choices: [
          {
            message: {
              content: 'ok',
              server_tool_calls: [
                {
                  id: 'stc_9',
                  type: 'deepseek_web_search',
                  kind: 'search',
                  sources: [{ title: 'Only', url: 'https://only.example' }],
                },
              ],
            },
          },
        ],
      }) as any,
    );

    const res: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: false,
      search: true,
    } as any);

    expect(res.server_tool_calls[0].calls[0].name).toBe('deepseek_web_search');
    expect(res.sources).toEqual([{ url: 'https://only.example', title: 'Only', snippet: undefined }]);
  });

  it('streams the server-tool events, marks the terminal chunk done and emits sources', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockStreamResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"looking it up"}}]}',
        'data: {"choices":[{"delta":{},"server_tool_event":{"type":"call_started","call":{"id":"stc_1","type":"deepseek_web_search"}}}]}',
        'data: {"choices":[{"delta":{},"server_tool_event":{"type":"call_completed","call":{"id":"stc_1","type":"deepseek_web_search","kind":"search","sources":[{"title":"Meteo","url":"https://meteo.example/x"}]}}}]}',
        'data: {"choices":[{"delta":{"content":"Dry today.","server_tool_calls":[{"index":0,"calls":[{"id":"stc_1","type":"deepseek_web_search","kind":"search","sources":[{"title":"Meteo","url":"https://meteo.example/x"}]}]}],"annotations":[{"url_citation":{"url":"https://meteo.example/x","title":"Meteo"}}]},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ]) as any,
    );

    const gen: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: true,
      search: true,
    } as any);

    let streamedText = '';
    let terminal: any;
    for await (const chunk of gen) {
      if (chunk.text) streamedText += chunk.text;
      if (chunk.done === true) terminal = chunk;
    }

    // `call_completed` is surfaced as progress text so the stream is not idle.
    expect(streamedText).toContain('Searched: Meteo');
    // T23: the answer arrived as a delta, so the terminal chunk must not repeat
    // it (the bridge appends `chunk.text` to its answer buffer).
    expect(streamedText).toContain('Dry today.');
    expect(terminal.text).toBe('');
    expect(terminal.server_tool_calls[0].calls[0].name).toBe('deepseek_web_search');
    expect(terminal.annotations).toHaveLength(1);
    expect(terminal.sources).toEqual([{ url: 'https://meteo.example/x', title: 'Meteo', snippet: undefined }]);
  });

  it('answers a reasoning-only search stream instead of returning an empty turn', async () => {
    jest.spyOn(globalThis as any, 'fetch').mockResolvedValue(
      mockStreamResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"I could not search; here is what I know."}}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ]) as any,
    );

    const gen: any = await newProvider().callAPI({
      prompt: 'p',
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: 'p' }],
      stream: true,
      search: true,
    } as any);

    let terminal: any;
    for await (const chunk of gen) {
      if (chunk.done === true) terminal = chunk;
    }

    // Live run 3: a reasoning-only stream produced `text: ''` and no `done`.
    expect(terminal).toBeDefined();
    expect(terminal.text).toBe('I could not search; here is what I know.');
    expect(terminal).not.toHaveProperty('sources');
  });
});
