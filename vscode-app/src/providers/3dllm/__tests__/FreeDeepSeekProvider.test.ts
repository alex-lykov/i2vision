/*
 * Tests for the FreeDeepSeek provider's wire-model + options contract.
 *
 * Since the Sep-2026 DeepSeek Web unification the proxy serves ONE model,
 * `deepseek-v4.1-flash`, and thinking / web search are request options
 * (`thinking_enabled` / `search_enabled`). No toggle may select another model
 * id, and no legacy proxy id (`deepseek-chat`, `deepseek-reasoner`, `*-search`,
 * `deepseek-v4-pro`) may reach the wire — that alias axis is the `3dllm`
 * scheme. (`@anchor:free-deepseek-real-model`)
 */

import {
  resolveProxyAlias,
  FreeDeepSeekProvider,
  FREE_DEEPSEEK_REAL_MODEL,
} from '../FreeDeepSeekProvider';

/** Proxy ids of the 3dllm alias scheme; none may be sent by this provider. */
const PROXY_ALIAS_IDS = [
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
  'deepseek-expert-search',
  'deepseek-v4-pro',
];

describe('resolveProxyAlias - one logical model', () => {
  it('resolves every input id to the single exposed model', () => {
    for (const id of [FREE_DEEPSEEK_REAL_MODEL, ...PROXY_ALIAS_IDS, 'deepseek-v4-flash', '']) {
      expect(resolveProxyAlias(id)).toBe(FREE_DEEPSEEK_REAL_MODEL);
    }
  });

  it('never picks an id from the proxy alias scheme', () => {
    expect(PROXY_ALIAS_IDS).not.toContain(FREE_DEEPSEEK_REAL_MODEL);
  });
});

describe('FreeDeepSeekProvider.callAPI - options reach the wire, the id does not move', () => {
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

  it('AC2/AC3: sends the single model id with search as an option', async () => {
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
    expect(body.mode).toBeUndefined();
    expect(body.options.mode).toBeUndefined();
  });

  it('AC3: honors the search_enabled alias field', async () => {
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

  it('AC3: sends thinking as an option on the same id', async () => {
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

  it('keeps the same id with both toggles off', async () => {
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

  it('AC3: never puts tools on the wire (prompt channel)', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    await provider.callAPI({
      model: FREE_DEEPSEEK_REAL_MODEL,
      messages: [{ role: 'user', content: 'read it' }],
      search: true,
      tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
    } as any);

    // The prompt channel has no `tools[]`: the catalog lives in the system
    // prompt, composed by `ToolRequestComposer`.
    // (`@anchor:tooling-descriptor`)
    const body = sentBody();
    expect(body.tools).toBeUndefined();
    expect(body.search).toBe(true);
  });

  it('AC4: a stored legacy id seeds the options but is never sent', async () => {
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

  it('AC2: never puts a proxy alias id on the wire', async () => {
    const provider = new FreeDeepSeekProvider('http://localhost:9999');

    for (const id of [...PROXY_ALIAS_IDS, 'deepseek-v4.1-flash']) {
      for (const [thinking, search] of [[false, false], [true, false], [false, true], [true, true]] as Array<[boolean, boolean]>) {
        fetchSpy.mockClear();
        await provider.callAPI({
          model: id,
          messages: [{ role: 'user', content: 'hello' }],
          thinking,
          search,
        } as any);
        expect(sentBody().model).toBe(FREE_DEEPSEEK_REAL_MODEL);
      }
    }
  });
});
