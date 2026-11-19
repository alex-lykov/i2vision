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

  it('collapses consecutive tool rounds into one assistant turn', () => {
    const { messages, toolRounds } = AgentBridge.assembleHistory([
      user('read the config'),
      assistant('First look.', [{ toolName: 'read_file', args: { path: 'a.yaml' }, result: 'ok' }] as any),
      assistant('', [{ toolName: 'read_file', args: { path: 'b.yaml' }, result: 'ok' }] as any),
    ]);
    expect(roles(messages)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toContain('a.yaml');
    expect(messages[1].content).toContain('b.yaml');
    expect(toolRounds).toBe(2);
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
