/**
 * A follow-up turn ("go on") must reach the model together with the replies it
 * already gave. The history pass used to drop every text-only assistant turn,
 * so the model saw only its own prompts and answered the oldest one again.
 * (`@anchor:continuation-context`)
 */

jest.mock('vscode', () => ({
  window: { createOutputChannel: () => ({ appendLine: jest.fn(), show: jest.fn(), dispose: jest.fn() }) },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: jest.fn() }), dispose: jest.fn() }),
  },
  RelativePattern: class { constructor(public base: any, public pattern: string) {} },
  Uri: { file: (p: string) => ({ fsPath: p }) },
}), { virtual: true });

jest.mock('../../vscode', () => ({
  log: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}), { virtual: true });

import { AgentBridge } from '../AgentBridge';
import { LLMAdapter } from '../AgentBridge.LLMAdapter';
import type { ChatMessage } from '../ConversationHistoryManager';

const user = (content: string): ChatMessage => ({ role: 'user', content, timestamp: 1 } as ChatMessage);
const assistant = (content: string, toolCalls?: ChatMessage['toolCalls']): ChatMessage =>
  ({ role: 'assistant', content, timestamp: 1, toolCalls } as ChatMessage);

const roles = (msgs: { role: string }[]) => msgs.map(m => m.role);

describe('AgentBridge.assembleHistory', () => {
  it('keeps a text-only assistant reply next to its question', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('optimize the provider settings'),
      assistant('I repointed the gateway.'),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toBe('I repointed the gateway.');
  });

  it('does not merge a user turn into the answer that preceded it', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('first question'),
      assistant('first answer'),
      user('second question'),
      assistant('second answer'),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages.map(m => m.content)).toEqual([
      'first question', 'first answer', 'second question', 'second answer',
    ]);
  });

  it('still merges user turns that nothing separates', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('first line'),
      user('second line'),
    ]);
    expect(roles(messages)).toEqual(['user']);
    expect(messages[0].content).toBe('first line\nsecond line');
  });

  it('drops an assistant message that carries no text at all', () => {
    const result = AgentBridge.assembleHistory([user('hi'), assistant('   ')]);
    expect(roles(result.messages)).toEqual(['user']);
    expect(result.skippedAssistants).toBe(1);
  });

  it('emits structured tool_calls + tool results with per-call ids for tool rounds', () => {
    const { messages, toolRounds } = AgentBridge.assembleHistory([
      user('read the config'),
      assistant('First look.', [{ toolName: 'read_file', args: { path: 'a.yaml' }, result: 'ok a' }] as any),
      assistant('', [{ toolName: 'read_file', args: { path: 'b.yaml' }, result: 'ok b' }] as any),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool']);
    expect((messages[1] as any).tool_calls[0].function.name).toBe('read_file');
    expect((messages[1] as any).tool_calls[0].function.arguments).toContain('a.yaml');
    expect(messages[2].content).toBe('ok a');
    expect(messages[4].content).toBe('ok b');
    // Each tool result references its OWN call id (previously every result
    // shared the last call's id).
    expect((messages[2] as any).tool_call_id).toBe((messages[1] as any).tool_calls[0].id);
    expect((messages[4] as any).tool_call_id).toBe((messages[3] as any).tool_calls[0].id);
    expect((messages[2] as any).tool_call_id).not.toBe((messages[4] as any).tool_call_id);
    expect(toolRounds).toBe(2);
  });

  it('keeps resumed tool results at the live caps, not a 200-char slice', () => {
    const longResult = 'x'.repeat(1500);
    const { messages } = AgentBridge.assembleHistory([
      user('read it'),
      assistant('', [{ toolName: 'read_file', args: { path: 'big.ts' }, result: longResult }] as any),
    ]);
    const toolMsg = messages.find(m => m.role === 'tool') as any;
    expect(toolMsg.content).toHaveLength(1500);
  });

  it('keeps an answer that follows a tool round as its own turn', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('read the config'),
      assistant('', [{ toolName: 'read_file', args: { path: 'a.yaml' } }] as any),
      assistant('The file pins stream: false.'),
      user('go on'),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant', 'assistant', 'user']);
    expect(messages[2].content).toBe('The file pins stream: false.');
  });

  it('renders argument-less historical calls as text, never structured "{}" tool_calls', () => {
    // Older sessions persisted every call with args:{} (AgentTabManager
    // dropped them). Re-emitting those as structured tool_calls taught the
    // model to emit name-only calls, which tool-guard then blocked to a
    // hard stop on resume (Atria-Dawn, 2026-12-12 session log).
    const { messages } = AgentBridge.assembleHistory([
      user('fix auto-scroll'),
      assistant('Exploring.', [
        { toolName: 'list_directory', args: {}, result: 'vscode-app/src/agent/' },
        { toolName: 'search_files', args: {}, result: 'no matches' },
      ] as any),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant']);
    expect((messages[1] as any).tool_calls).toBeUndefined();
    expect(messages[1].content).toContain('list_directory');
    expect(messages[1].content).toContain('vscode-app/src/agent/');
    expect(messages.some(m => m.role === 'tool')).toBe(false);
  });

  it('keeps structured tool_calls only for calls whose arguments survived', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('go'),
      assistant('', [
        { toolName: 'read_file', args: { path: 'a.ts' }, result: 'ok a' },
        { toolName: 'list_directory', args: {}, result: 'listing' },
      ] as any),
    ]);
    const assistantMsg = messages.find(m => m.role === 'assistant') as any;
    expect(assistantMsg.tool_calls).toHaveLength(1);
    expect(assistantMsg.tool_calls[0].function.name).toBe('read_file');
    expect(assistantMsg.content).toContain('list_directory');
    const toolMsgs = messages.filter(m => m.role === 'tool');
    expect(toolMsgs).toHaveLength(1);
    expect((toolMsgs[0] as any).content).toBe('ok a');
    expect((toolMsgs[0] as any).tool_call_id).toBe(assistantMsg.tool_calls[0].id);
  });

  it('caps structured replay of a mega-batch round at 12 calls and renders the excess as text excerpts', () => {
    // Regression (T46): one historical round carried 59 parallel
    // calls (~120k chars of results) and re-entered every resumed prompt
    // verbatim — one assistant followed by 59 `tool` messages in the
    // prepareMessages roles log, re-sent on every iteration.
    const calls = Array.from({ length: 15 }, (_, i) => ({
      toolName: 'read_file',
      args: { path: `file-${i}.ts` },
      result: `result ${i}`,
    }));
    const { messages } = AgentBridge.assembleHistory([
      user('fix auto-scroll'),
      assistant('', calls as any),
      user('go on'),
    ]);
    const assistantMsg = messages.find(m => m.role === 'assistant') as any;
    const toolMsgs = messages.filter(m => m.role === 'tool') as any[];
    expect(assistantMsg.tool_calls).toHaveLength(12);
    expect(toolMsgs).toHaveLength(12);
    // Structured ids still pair 1:1 with their results, in order.
    expect(toolMsgs.map(m => m.tool_call_id)).toEqual(assistantMsg.tool_calls.map((tc: any) => tc.id));
    // Excess calls survive as text: name + args + result excerpt.
    expect(assistantMsg.content).toContain('read_file({"path":"file-12.ts"})');
    expect(assistantMsg.content).toContain('result 14');
    expect(messages[messages.length - 1]).toMatchObject({ role: 'user', content: 'go on' });
  });

  it('structures an identical duplicate call only once and renders the repeat as an excerpt', () => {
    const { messages } = AgentBridge.assembleHistory([
      user('go'),
      assistant('', [
        { toolName: 'read_file', args: { path: 'a.ts' }, result: 'ok a' },
        { toolName: 'read_file', args: { path: 'a.ts' }, result: 'ok a again' },
        { toolName: 'read_file', args: { path: 'b.ts' }, result: 'ok b' },
      ] as any),
    ]);
    const assistantMsg = messages.find(m => m.role === 'assistant') as any;
    expect(assistantMsg.tool_calls).toHaveLength(2);
    expect(assistantMsg.tool_calls.map((tc: any) => tc.function.arguments)).toEqual([
      '{"path":"a.ts"}', '{"path":"b.ts"}',
    ]);
    expect(messages.filter(m => m.role === 'tool')).toHaveLength(2);
    expect(assistantMsg.content).toContain('ok a again');
  });
});

describe('AgentBridge.trimMessagesToCap (resume baseline)', () => {
  const msg = (role: string, content: string) => ({ role, content } as any);

  it('leaves a resumed transcript untouched when within the resume-baseline cap', () => {
    // Regression: resume injected 51 messages, then the live cap of 8 trimmed
    // them to task+error+ping before iteration 1 and the model re-explored.
    const history: any[] = [msg('user', 'the original task')];
    for (let i = 0; i < 25; i++) {
      history.push(msg('assistant', `round ${i}`), msg('tool', `result ${i}`));
    }
    history.push(msg('user', 'go on'));
    const cap = history.length + 1 + 16; // resume baseline used by the loop
    const trimmed = AgentBridge.trimMessagesToCap(history, cap);
    expect(trimmed).toBe(history);
    expect(trimmed).toHaveLength(history.length);
  });

  it('anchors the task and keeps the recent tail when over the live cap', () => {
    const msgs: any[] = [msg('system', 'sys'), msg('user', 'task')];
    for (let i = 0; i < 6; i++) {
      msgs.push(msg('assistant', `a${i}`), msg('tool', `t${i}`));
    }
    const trimmed = AgentBridge.trimMessagesToCap(msgs, 8);
    expect(trimmed.length).toBeLessThanOrEqual(8);
    expect(trimmed[0].content).toBe('sys');
    expect(trimmed[1].content).toBe('task');
    expect(trimmed[trimmed.length - 1].content).toBe('t5');
    // Kept tail never starts with a dangling tool message after the anchor.
    expect(trimmed[2].role).not.toBe('tool');
  });
});

describe('LLMAdapter.compactToolTurnMessages on a resumed/follow-up turn', () => {
  const adapter: any = new LLMAdapter({} as any, { log: jest.fn() } as any);
  const m = (role: string, content: string, extra: any = {}) => ({ role, content, ...extra } as any);

  it('keeps the trailing current user input after the tool results', () => {
    // Regression: compaction kept only system + preceding user + last tool
    // round and dropped the trailing "go on" input entirely.
    const messages = [
      m('user', 'original task'),
      m('assistant', '', { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
      m('tool', 'result 1', { tool_call_id: 'c1' }),
      m('user', 'go on'),
    ];
    const compacted = adapter.compactToolTurnMessages(messages);
    expect(compacted[compacted.length - 1]).toMatchObject({ role: 'user', content: 'go on' });
    expect(compacted.some((x: any) => x.role === 'tool')).toBe(true);
  });

  it('keeps the first-user task anchor when the preceding user is a later ping', () => {
    const messages = [
      m('user', 'original task'),
      m('assistant', 'earlier answer'),
      m('user', 'go on'),
      m('assistant', '', { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
      m('tool', 'result 1', { tool_call_id: 'c1' }),
    ];
    const compacted = adapter.compactToolTurnMessages(messages);
    const contents = compacted.map((x: any) => x.content);
    expect(contents).toContain('original task');
    expect(contents).toContain('go on');
    // Anchor precedes the preceding user.
    expect(contents.indexOf('original task')).toBeLessThan(contents.indexOf('go on'));
  });
});

describe('LLMAdapter prompt parts on a continuation', () => {
  it('reports cached prompt parts only after an injection', () => {
    const adapter: any = new LLMAdapter({} as any, { log: jest.fn() } as any);
    expect(adapter.promptPartsCached()).toBe(false);
    adapter.resetPromptInjectionFlags();
    expect(adapter.promptPartsCached()).toBe(false);
    adapter._injectedParts.add('project-context');
    expect(adapter.promptPartsCached()).toBe(true);
    adapter.resetPromptInjectionFlags();
    expect(adapter.promptPartsCached()).toBe(false);
  });
});
