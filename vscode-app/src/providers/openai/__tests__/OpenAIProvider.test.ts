/**
 * Tests for the OpenAI-compatible request shape.
 *
 * A `modelProfiles[]` entry may name a gateway that already carries the API
 * version (`.../compatible-mode/v1`). The provider must not append a second
 * `/v1`, or every turn reaches `.../v1/v1/chat/completions` and 404s.
 * (`@anchor:provider-config-resolution`)
 *
 * A profile may also pin the request switches (`stream`, thinking,
 * `maxOutputTokens`, search); those describe the endpoint and must beat the
 * caller's own values.
 */

import { OpenAIProvider } from '../OpenAIProvider';

const errorHandler = { handleError: async (fn: () => any) => fn() } as any;

function providerWith(baseUrl: string): any {
  return new OpenAIProvider(baseUrl, 'test-key', 'kimi-k2.7-code', errorHandler);
}

describe('OpenAIProvider endpoint', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const captured: string[] = [];

  beforeEach(() => {
    captured.length = 0;
    global.fetch = jest.fn(async (url: any) => {
      captured.push(String(url));
      return {
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => '',
      } as any;
    }) as any;
  });

  const cases: Array<[string, string]> = [
    ['https://api.openai.com', 'https://api.openai.com/v1/chat/completions'],
    [
      'https://ws-d7ot27740iv0ffmm.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
      'https://ws-d7ot27740iv0ffmm.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    ],
    [
      'https://example.com/compatible-mode/v1/',
      'https://example.com/compatible-mode/v1/chat/completions',
    ],
    [
      'https://gateway.example.com/compatible-mode/v1/chat/completions',
      'https://gateway.example.com/compatible-mode/v1/chat/completions',
    ],
  ];

  cases.forEach(([baseUrl, expected]) => {
    it(`joins ${baseUrl} into the chat completions path`, async () => {
      await expect(
        providerWith(baseUrl).callAPI({ model: 'kimi-k2.7-code', messages: [], stream: false } as any),
      ).rejects.toBeTruthy();
      expect(captured[0]).toBe(expected);
    });
  });
});

describe('OpenAIProvider request shape', () => {
  const originalFetch = global.fetch;
  const bodies: any[] = [];

  beforeEach(() => {
    bodies.length = 0;
    global.fetch = jest.fn(async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return { ok: false, status: 400, statusText: 'Bad Request', text: async () => '' } as any;
    }) as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const call = async (provider: any, request: any) => {
    await expect(provider.callAPI(request)).rejects.toBeTruthy();
    return bodies[0];
  };

  it('sends a profile-pinned stream:false even when the caller asked to stream', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler, undefined, {
      stream: false,
    });
    const body = await call(provider, { model: 'm', messages: [], stream: true });
    expect(body.stream).toBe(false);
  });

  it('keeps the caller choice when the profile pins no stream', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler);
    const body = await call(provider, { model: 'm', messages: [], stream: false });
    expect(body.stream).toBe(false);
  });

  it('sends enable_thinking from the profile thinking switch', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler, undefined, {
      thinkingEnabled: false,
    });
    const body = await call(provider, { model: 'm', messages: [], stream: false });
    expect(body.enable_thinking).toBe(false);
  });

  it('accepts thinking_enabled — the spelling CLI.callLLM actually sends', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler);
    const body = await call(provider, {
      model: 'm',
      messages: [],
      stream: false,
      thinking_enabled: true,
    });
    expect(body.enable_thinking).toBe(true);
  });

  it('falls back to the profile maxOutputTokens when the caller sends none', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler, undefined, {
      maxOutputTokens: 32768,
    });
    const body = await call(provider, { model: 'm', messages: [], stream: false });
    expect(body.max_tokens).toBe(32768);
  });

  it('exposes the pinned search switch instead of deciding search itself', async () => {
    const provider = new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler, undefined, {
      searchEnabled: true,
    });
    expect(provider.searchPreference()).toBe(true);
    expect(new OpenAIProvider('https://gw.example/v1', 'k', 'm', errorHandler).searchPreference()).toBeUndefined();
  });
});
