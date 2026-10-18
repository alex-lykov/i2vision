/*
 * Tests for the FreeDeepSeek provider's web-search option.
 *
 * The search toggle is resolved by the pure `resolveProxyAlias()` helper and
 * then carried into the outgoing request as `model`. These tests pin both:
 *   1. the option -> alias truth table, and
 *   2. that callAPI() actually sends the search alias on the wire.
 */

import {
  resolveProxyAlias,
  FreeDeepSeekProvider,
  FREE_DEEPSEEK_REAL_MODEL,
} from '../FreeDeepSeekProvider';

describe('resolveProxyAlias - search option', () => {
  it('returns deepseek-chat when nothing is enabled', () => {
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, {})).toBe('deepseek-chat');
    expect(
      resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, { thinking: false, search: false }),
    ).toBe('deepseek-chat');
  });

  it('returns deepseek-chat-search when only search is enabled', () => {
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, { search: true })).toBe(
      'deepseek-chat-search',
    );
    expect(
      resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, { thinking: false, search: true }),
    ).toBe('deepseek-chat-search');
  });

  it('returns deepseek-reasoner when only thinking is enabled', () => {
    expect(resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, { thinking: true })).toBe(
      'deepseek-reasoner',
    );
  });

  it('returns deepseek-reasoner-search when thinking AND search are enabled', () => {
    expect(
      resolveProxyAlias(FREE_DEEPSEEK_REAL_MODEL, { thinking: true, search: true }),
    ).toBe('deepseek-reasoner-search');
  });

  it('derives search from an alias preset when opts.search is undefined', () => {
    // Passing a concrete alias whose preset enables search should keep search on.
    expect(resolveProxyAlias('deepseek-chat-search', {})).toBe('deepseek-chat-search');
    expect(resolveProxyAlias('deepseek-r1-search', {})).toBe('deepseek-reasoner-search');
  });

  it('lets explicit opts override the alias preset', () => {
    // Explicitly disabling search overrides a search-enabled preset.
    expect(
      resolveProxyAlias('deepseek-chat-search', { search: false }),
    ).toBe('deepseek-chat');
  });
});

describe('FreeDeepSeekProvider.callAPI - search option reaches the wire', () => {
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

  const sentBodyModel = (): string => {
    const call = fetchSpy.mock.calls[0];
    const init = call[1] as any;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    return body.model;
  };

  it('sends deepseek-chat-search in the request body when search=true', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search: true,
    } as any);

    expect(fetchSpy).toHaveBeenCalled();
    expect(sentBodyModel()).toBe('deepseek-chat-search');
  });

  it('honors the search_enabled alias field', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'latest news?' }],
      search_enabled: true,
    } as any);

    expect(sentBodyModel()).toBe('deepseek-chat-search');
  });

  it('sends deepseek-chat in the request body when search=false', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'hello' }],
      search: false,
    } as any);

    expect(sentBodyModel()).toBe('deepseek-chat');
  });
});
