/**
 * SSE tool-call accumulation must survive gateway variations observed on the
 * Atria gateway path (``): argument fragments without `index`,
 * `arguments` sent as a parsed object instead of a JSON string, `data:` lines
 * without the space after the colon, and streams ending mid-arguments.
 * Previously: index-less fragments were dropped (OpenAIProvider) or collapsed
 * onto slot 0 (CLI), object arguments became "[object Object]", partial JSON
 * threw out of the terminal yield, and the CLI flush only accepted `data: `.
 * (`@anchor:sse-tool-accumulation`)
 */

jest.mock('vscode', () => {
  const noop = () => undefined;
  const recursive: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : recursive),
    apply: () => recursive,
    construct: () => recursive,
  });
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'workspace') {
        return {
          workspaceFolders: [{ uri: { fsPath: process.cwd() }, name: 'ws' }],
          getConfiguration: () => ({ get: (_k: string, d?: any) => d, update: async () => {}, has: () => false, inspect: () => undefined }),
          onDidChangeWorkspaceFolders: () => ({ dispose: noop }),
          onDidChangeConfiguration: () => ({ dispose: noop }),
        };
      }
      if (prop === 'window') {
        return {
          createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
          showErrorMessage: noop,
          showInformationMessage: noop,
          showWarningMessage: noop,
        };
      }
      if (prop === 'extensions') return { getExtension: () => undefined, all: [] };
      if (prop === 'Uri') {
        return {
          file: (p: string) => ({ fsPath: p, scheme: 'file', path: p }),
          parse: (p: string) => ({ fsPath: p }),
          joinPath: (u: any, ...p: string[]) => ({ fsPath: ((u && u.fsPath) || '') + '/' + p.join('/') }),
        };
      }
      return recursive;
    },
  });
}, { virtual: true });

import { CLI } from '../../cliIntegration';
import { OpenAIProvider } from '../openai/OpenAIProvider';

function sseStream(payload: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(payload));
      controller.close();
    },
  });
}

async function collect(gen: AsyncGenerator<any>): Promise<any[]> {
  const chunks: any[] = [];
  for await (const c of gen) chunks.push(c);
  return chunks;
}

const frame = (delta: any, finish?: string, withSpace = true): string =>
  `data:${withSpace ? ' ' : ''}${JSON.stringify({ choices: [{ delta, finish_reason: finish ?? null }] })}\n\n`;

describe('CLI.parseSSEStream tool-call accumulation', () => {
  const cli: any = new CLI(process.cwd());

  it('accumulates index-less fragments, object arguments and spaceless data: lines', async () => {
    const payload = [
      frame({ role: 'assistant', content: '' }),
      frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_directory' } }] }),
      frame({ tool_calls: [{ index: 0, function: { arguments: '{"path": "vscode-app/src"' } }] }, undefined, false),
      // No index, no id: continuation fragment for the last slot.
      frame({ tool_calls: [{ function: { arguments: ', "recursive": true}' } }] }),
      // Arguments as a parsed object (some gateways never stringify).
      frame({ tool_calls: [{ index: 1, id: 'call_2', type: 'function', function: { name: 'search_files', arguments: { pattern: 'AgentTabManager' } } }] }),
      frame({}, 'tool_calls'),
      'data: [DONE]\n\n',
    ].join('');
    const chunks = await collect(cli.parseSSEStream(sseStream(payload), 'Atria-Dawn'));
    const withTools = chunks.find(c => Array.isArray(c.toolCalls) && c.toolCalls.length > 0);
    expect(withTools).toBeDefined();
    expect(withTools.toolCalls).toHaveLength(2);
    expect(withTools.toolCalls[0].name).toBe('list_directory');
    expect(withTools.toolCalls[0].arguments).toEqual({ path: 'vscode-app/src', recursive: true });
    expect(withTools.toolCalls[1].name).toBe('search_files');
    expect(withTools.toolCalls[1].arguments).toEqual({ pattern: 'AgentTabManager' });
  });

  it('does not throw when the stream ends mid-arguments', async () => {
    const payload = [
      frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_directory', arguments: '{"path":' } }] }),
    ].join('');
    const chunks = await collect(cli.parseSSEStream(sseStream(payload), 'Atria-Dawn'));
    const withTools = chunks.find(c => Array.isArray(c.toolCalls) && c.toolCalls.length > 0);
    expect(withTools).toBeDefined();
    expect(withTools.toolCalls[0].name).toBe('list_directory');
    expect(withTools.toolCalls[0].arguments).toEqual({});
  });
});

describe('OpenAIProvider.streamResponse tool-call accumulation', () => {
  const errorHandler = { handleError: async (fn: () => any) => fn() } as any;
  const provider: any = new OpenAIProvider('https://example.com/v1', 'test-key', 'Atria-Dawn', errorHandler);

  it('keeps index-less fragments and flushes tool_calls from the trailing line', async () => {
    const head = [
      frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'search_files' } }] }),
      frame({ tool_calls: [{ index: 0, function: { arguments: '{"pattern": "scroll' } }] }),
    ].join('');
    // Trailing line with no newline: only reachable via the flush path.
    const tail = `data: ${JSON.stringify({
      choices: [{ delta: { tool_calls: [{ function: { arguments: '", "path": "vscode-app/src"}' } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })}`;
    const chunks = await collect(provider.streamResponse(new Response(sseStream(head + tail)), 'Atria-Dawn', {}));
    const final = chunks[chunks.length - 1];
    expect(final.done).toBe(true);
    expect(final.tool_calls).toHaveLength(1);
    expect(final.tool_calls[0].function.name).toBe('search_files');
    expect(JSON.parse(final.tool_calls[0].function.arguments)).toEqual({ pattern: 'scroll', path: 'vscode-app/src' });
    expect(final.usage?.totalTokens).toBe(15);
  });
});

// Regression (T45): the HTTP shim must drive the wire `stream` flag and the
// response parser from one effective decision. Regression: provider
// settings `stream:true` reached the shim (T44 `providers` map) while a
// deliberately non-streaming fallback iteration still selected the JSON
// parser, so an SSE body failed with
// `Unexpected token 'd', "data: {..." is not valid JSON`.
describe('CLI.callHTTPProvider stream agreement', () => {
  const cli: any = new CLI(process.cwd());
  const originalFetch = global.fetch;
  const bodies: any[] = [];

  afterEach(() => {
    global.fetch = originalFetch;
    bodies.length = 0;
  });

  const jsonToolResponse = () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: '',
        tool_calls: [{
          id: 'call_1', type: 'function',
          function: { name: 'list_directory', arguments: '{"path":"vscode-app/src","recursive":true}' },
        }],
      },
    }],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const mockFetch = (makeResponse: () => Response) => {
    global.fetch = jest.fn(async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return makeResponse();
    }) as any;
  };

  const call = (config: any, request: any) =>
    cli.callHTTPProvider('atria', 'https://gw.example/v1', config, 'Atria-Dawn', {
      messages: [{ role: 'user', content: 'list it' }],
      ...request,
    });

  const atriaConfig = (stream: any) => ({ stream, atriaApiKey: 'test-key', openAi: true });

  it('sends stream:false and parses JSON when the caller forces non-streaming despite settings stream:true', async () => {
    mockFetch(jsonToolResponse);
    const result: any = await call(atriaConfig(true), { stream: false });
    expect(bodies[0].stream).toBe(false);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].name).toBe('list_directory');
    expect(result.toolCalls[0].arguments).toEqual({ path: 'vscode-app/src', recursive: true });
  });

  it('drains an SSE body through the SSE parser even when the request was non-streaming', async () => {
    const payload = [
      frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_directory', arguments: '{"path":"vscode-app/src"}' } }] }),
      frame({}, 'tool_calls'),
      'data: [DONE]\n\n',
    ].join('');
    mockFetch(() => new Response(sseStream(payload), {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }));
    const result: any = await call(atriaConfig(true), { stream: false });
    expect(bodies[0].stream).toBe(false);
    const chunks = await collect(result);
    const withTools = chunks.find((c: any) => Array.isArray(c.toolCalls) && c.toolCalls.length > 0);
    expect(withTools).toBeDefined();
    expect(withTools.toolCalls[0].arguments).toEqual({ path: 'vscode-app/src' });
  });

  it('pins streaming off when settings stream:false, even if the caller asks to stream', async () => {
    mockFetch(jsonToolResponse);
    const result: any = await call(atriaConfig(false), { stream: true });
    expect(bodies[0].stream).toBe(false);
    expect(result.toolCalls[0].arguments).toEqual({ path: 'vscode-app/src', recursive: true });
  });

  it('parses a JSON answer as JSON even when the caller asked to stream', async () => {
    mockFetch(jsonToolResponse);
    const result: any = await call(atriaConfig(true), { stream: true });
    expect(bodies[0].stream).toBe(true);
    expect(typeof result?.[Symbol.asyncIterator]).not.toBe('function');
    expect(result.toolCalls[0].name).toBe('list_directory');
  });
});
