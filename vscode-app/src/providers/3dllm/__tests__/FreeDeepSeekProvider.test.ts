/*
 * Tests for the FreeDeepSeek provider's wire-model + options contract.
 *
 * The proxy does NOT serve the logical model name (`deepseek-v4.1-flash`):
 * it answers `400 invalid_model` with its own id list. So the wire contract
 * is a served base id plus request options, and the id changes ONLY for the
 * `expert` tier (the proxy serves that family as `deepseek-v4-pro`):
 *
 *   body = { model: 'deepseek-chat', thinking, search, mode: 'flash', ... }
 *
 * Thinking / search toggles must never select a `*-search` / `deepseek-reasoner`
 * wire id here — that is the 3dllm scheme. (`@anchor:free-deepseek-real-model`)
 */

import {
  resolveProxyAlias,
  resolveFreeDeepSeekMode,
  isFreeDeepSeekLogicalModel,
  FreeDeepSeekProvider,
  FREE_DEEPSEEK_REAL_MODEL,
  FREE_DEEPSEEK_WIRE_MODEL,
  FREE_DEEPSEEK_EXPERT_WIRE_MODEL,
} from '../FreeDeepSeekProvider';

describe('resolveProxyAlias - only proxy-served ids reach the wire', () => {
  it('never returns the logical model name the proxy rejects', () => {
    expect(isFreeDeepSeekLogicalModel(FREE_DEEPSEEK_REAL_MODEL)).toBe(true);
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL)).not.toBe(FREE_DEEPSEEK_REAL_MODEL);
  });

  it('resolves the Flash tier to the base id the proxy serves', () => {
    for (const id of [FREE_DEEPSEEK_REAL_MODEL, 'deepseek-chat', 'deepseek-reasoner-search', '']) {
      expect(resolveProxyAlias(id)).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    }
  });

  it('resolves the Expert tier to its own served id', () => {
    expect(resolveProxyAlias('deepseek-v4-pro', 'expert')).toBe(FREE_DEEPSEEK_EXPERT_WIRE_MODEL);
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, 'expert')).toBe(FREE_DEEPSEEK_EXPERT_WIRE_MODEL);
  });
});

describe('resolveFreeDeepSeekMode', () => {
  it('reads the tier from the logical id before any option is applied', () => {
    expect(resolveFreeDeepSeekMode(FREE_DEEPSEEK_REAL_MODEL)).toBe('flash');
    expect(resolveFreeDeepSeekMode('deepseek-v4-flash')).toBe('flash');
    expect(resolveFreeDeepSeekMode('deepseek-v4-pro')).toBe('expert');
    expect(resolveFreeDeepSeekMode('deepseek-expert')).toBe('expert');
    // A thinking / search id is still the Flash family.
    expect(resolveFreeDeepSeekMode('deepseek-reasoner-search')).toBe('flash');
    expect(resolveFreeDeepSeekMode('deepseek-r1-search')).toBe('flash');
    expect(resolveFreeDeepSeekMode('deepseek-chat-search')).toBe('flash');
    expect(resolveFreeDeepSeekMode('')).toBeUndefined();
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

  it('sends a served base id with search enabled as an option', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    expect(body.search).toBe(true);
    expect(body.search_enabled).toBe(true);
    expect(body.options.search).toBe(true);
    expect(body.mode).toBe('flash');
  });

  it('honors the search_enabled alias field', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search_enabled: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    expect(body.search).toBe(true);
  });

  it('sends thinking as an option without switching to a reasoner id', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'why?' }],
      thinking: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    expect(body.thinking).toBe(true);
    expect(body.thinking_enabled).toBe(true);
    expect(body.search).toBe(false);
  });

  it('keeps the same wire id with both toggles off', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: false,
      search: false,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    expect(body.thinking).toBe(false);
    expect(body.search).toBe(false);
  });

  it('derives options from a proxy id but still sends the base id', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: 'deepseek-reasoner-search',
      messages: [{ role: 'user', content: 'hello' }],
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_WIRE_MODEL);
    expect(body.thinking).toBe(true);
    expect(body.search).toBe(true);
  });

  it('sends the Expert wire id when the selected model is deepseek-v4-pro', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: 'deepseek-v4-pro',
      messages: [{ role: 'user', content: 'hello' }],
      thinking: true,
    } as any);

    const body = sentBody();
    expect(body.model).toBe(FREE_DEEPSEEK_EXPERT_WIRE_MODEL);
    expect(body.mode).toBe('expert');
    expect(body.options.mode).toBe('expert');
  });

  it('never sends a model id outside the proxy id list', async () => {
    const served = new Set([
      FREE_DEEPSEEK_WIRE_MODEL,
      FREE_DEEPSEEK_EXPERT_WIRE_MODEL,
    ]);
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    for (const [model, thinking, search] of [
      [FREE_DEEPSEEK_REAL_MODEL, true, true],
      [FREE_DEEPSEEK_REAL_MODEL, false, true],
      ['deepseek-v4-pro', true, true],
    ] as Array<[string, boolean, boolean]>) {
      fetchSpy.mockClear();
      await provider.callAPI({
        model,
        messages: [{ role: 'user', content: 'hello' }],
        thinking,
        search,
      } as any);
      expect(served.has(sentBody().model)).toBe(true);
    }
  });
});
