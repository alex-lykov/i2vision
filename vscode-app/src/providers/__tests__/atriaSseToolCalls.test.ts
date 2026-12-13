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
