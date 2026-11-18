/**
 * Tests for the OpenAI-compatible endpoint join.
 *
 * A `modelProfiles[]` entry may name a gateway that already carries the API
 * version (`.../compatible-mode/v1`). The provider must not append a second
 * `/v1`, or every turn reaches `.../v1/v1/chat/completions` and 404s.
 * (`@anchor:provider-config-resolution`)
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
