/*
 * Tests for the FreeDeepSeek provider's real-model + options contract.
 *
 * free-deepseek is NOT the 3dllm alias scheme: the wire model is always the
 * single real id (`deepseek-v4.1-flash`) and thinking/search are request
 * options. These tests pin both:
 *   1. the model id never changes with the toggles, and
 *   2. callAPI() actually sends the toggles on the wire.
 * (`@anchor:free-deepseek-real-model`)
 */

import {
  resolveProxyAlias,
  FreeDeepSeekProvider,
  FREE_DEEPSEEK_REAL_MODEL,
} from '../FreeDeepSeekProvider';

describe('resolveProxyAlias - free-deepseek keeps the real model id', () => {
  it('returns the real model id for the logical model', () => {
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL)).toBe(FREE_DEEPSEEK_REAL_MODEL);
  });

  it('never rewrites a legacy alias into another wire id', () => {
    for (const alias of ['deepseek-chat', 'deepseek-reasoner', 'deepseek-chat-search']) {
      expect(resolveProxyAlias(alias)).toBe(FREE_DEEPSEEK_REAL_MODEL);
    }
  });
});

describe('FreeDeepSeekProvider.callAPI - options reach the wire', () => {
  let fetchSpy: jest.SpyInstance;

  const okResponse = () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({
      choices: [{ message: { role: 'assistant', content: 'stub reply' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    text: async () => '',
  });

  beforeEach(() => {
    fetchSpy = jest
      .spyOn(globalThis as any, 'fetch')
      .mockResolvedValue(okResponse() as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sentBody = (): any => {
    const call = fetchSpy.mock.calls[0];
    const init = call[1] as any;
    return typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  };

  it('sends the real model id with search enabled as an option', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_REAL_MODEL);
    expect(body.search).toBe(true);
    expect(body.search_enabled).toBe(true);
    expect(body.options.search).toBe(true);
  });

  it('honors the search_enabled alias field', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search_enabled: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_REAL_MODEL);
    expect(body.search).toBe(true);
  });

  it('sends thinking as an option without changing the model id', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'why?' }],
      thinking: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_REAL_MODEL);
    expect(body.thinking).toBe(true);
    expect(body.thinking_enabled).toBe(true);
    expect(body.search).toBe(false);
  });

  it('keeps the real model id with both toggles off', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: false,
      search: false,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_REAL_MODEL);
    expect(body.thinking).toBe(false);
    expect(body.search).toBe(false);
  });

  it('derives options from a legacy alias id but still sends the real model', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: 'deepseek-reasoner-search',
      messages: [{ role: 'user', content: 'hello' }],
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_REAL_MODEL);
    expect(body.thinking).toBe(true);
    expect(body.search).toBe(true);
  });
});
