/**
 * The official DeepSeek API enforces two rules on every request:
 *  - a `tool` message must answer a preceding assistant `tool_calls` entry;
 *  - an assistant `tool_calls` turn must be followed by its tool messages.
 *
 * `repairToolMessageOrder()` (AgentBridge.LLMAdapter) must make an arbitrary
 * history satisfy both, WITHOUT dropping information when a repair is
 * possible: notes injected mid-turn are moved after the turn and undeclared
 * results are promoted into the assistant turn.
 * (`@anchor:tool-call-round-trip`)
 */

import { repairToolMessageOrder } from '../AgentBridge.LLMAdapter';
import { LLMMessage } from '../../cliIntegration';

const assistantCall = (ids: string[]): LLMMessage => ({
  role: 'assistant',
  content: 'Executed: web_search',
  tool_calls: ids.map((id) => ({
    id,
    type: 'function',
    function: { name: 'web_search', arguments: '{}' },
  })),
}) as LLMMessage;

const toolResult = (id: string, content = 'ok'): LLMMessage => ({
  role: 'tool',
  content,
  tool_call_id: id,
}) as LLMMessage;

const user = (content: string): LLMMessage => ({ role: 'user', content }) as LLMMessage;

const roles = (msgs: LLMMessage[]) => msgs.map((m) => m.role);

/** Both API rules, asserted structurally. */
function expectProtocolValid(msgs: LLMMessage[]) {
  for (let i = 0; i < msgs.length; i++) {
    const msg = msgs[i];
    if (msg.role === 'tool') {
      let owner = -1;
      for (let k = i - 1; k >= 0; k--) {
        if (msgs[k].role === 'assistant') {
          owner = k;
          break;
        }
        if (msgs[k].role !== 'tool') break;
      }
      expect(owner).toBeGreaterThanOrEqual(0);
      const declared = (msgs[owner].tool_calls ?? []).map((tc) => tc.id);
      expect(declared).toContain(msg.tool_call_id);
      continue;
    }
    if (msg.role === 'assistant' && (msg.tool_calls ?? []).length > 0) {
      const declared = (msg.tool_calls ?? []).map((tc) => tc.id);
      // Every declared call must be answered before the turn ends.
      const answered: string[] = [];
      for (let k = i + 1; k < msgs.length && msgs[k].role === 'tool'; k++) {
        answered.push(msgs[k].tool_call_id as string);
      }
      expect(answered.sort()).toEqual(declared.sort());
    }
  }
}

describe('repairToolMessageOrder', () => {
  it('leaves a well-formed turn untouched', () => {
    const msgs = [user('go'), assistantCall(['c1']), toolResult('c1')];
    const before = JSON.stringify(msgs);
    expect(repairToolMessageOrder(msgs)).toBe(0);
    expect(JSON.stringify(msgs)).toBe(before);
    expectProtocolValid(msgs);
  });

  it('moves a note injected between the assistant turn and its result', () => {
    const msgs = [
      user('search'),
      assistantCall(['c1']),
      user('[SEARCH OPTIMIZATION] narrow it down'),
      toolResult('c1', 'search result'),
    ];
    const repaired = repairToolMessageOrder(msgs);
    expect(repaired).toBe(1);
    expect(roles(msgs)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(msgs[2].content).toBe('search result');
    expect((msgs[3] as any).content).toContain('[SEARCH OPTIMIZATION]');
    expectProtocolValid(msgs);
  });

  it('keeps every result of a multi-call turn adjacent when a note lands mid-way', () => {
    const msgs = [
      user('go'),
      assistantCall(['c1', 'c2']),
      toolResult('c1', 'first'),
      user('[AUTO] similar search'),
      toolResult('c2', 'second'),
    ];
    repairToolMessageOrder(msgs);
    expect(roles(msgs)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    expectProtocolValid(msgs);
  });

  it('promotes an undeclared result while the turn is still open', () => {
    // c1 and c2 come from the same round but only c1 was declared (tool calls
    // parsed from plain text carry no id): the turn must absorb c2 rather than
    // dropping it, and must not end up with an unanswered declaration.
    const msgs = [user('search'), assistantCall(['c1', 'c3']), toolResult('c1'), toolResult('c2', 'second')];
    const repaired = repairToolMessageOrder(msgs);
    expect(repaired).toBe(2);
    expect(roles(msgs)).toEqual(['user', 'assistant', 'tool', 'tool']);
    // c2 absorbed, unanswered c3 pruned (it has no result at all).
    expect((msgs[1].tool_calls ?? []).map((tc) => tc.id)).toEqual(['c1', 'c2']);
    expectProtocolValid(msgs);
  });

  it('does not attach a late result to an unrelated older round', () => {
    // The assistant turn only declares c1; the extra result is an orphan and
    // is kept as a note rather than invented into the finished turn.
    const msgs = [user('search'), assistantCall(['c1']), toolResult('c1'), toolResult('c2', 'second')];
    const repaired = repairToolMessageOrder(msgs);
    expect(repaired).toBe(1);
    expect(roles(msgs)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect((msgs[1].tool_calls ?? []).map((tc) => tc.id)).toEqual(['c1']);
    expectProtocolValid(msgs);
  });

  it('drops the declared call that has no result instead of leaving it unanswered', () => {
    // Regression: the previous repair demoted the legitimate result, leaving
    // "insufficient tool messages following tool_calls message".
    const msgs = [
      user('search'),
      assistantCall(['c1']),
      { role: 'user', content: '[tool result c1] result', _isAuto: true } as LLMMessage,
    ];
    repairToolMessageOrder(msgs);
    expect((msgs[1].tool_calls ?? []).length).toBe(0);
    expect(msgs.some((m) => m.role === 'user' && `${m.content}`.includes('result'))).toBe(true);
    expectProtocolValid(msgs);
  });

  it('demotes a result when no assistant turn can own it', () => {
    const msgs = [user('go'), toolResult('c9', 'lonely')];
    const repaired = repairToolMessageOrder(msgs);
    expect(repaired).toBe(1);
    expect(roles(msgs)).toEqual(['user', 'user']);
    expect((msgs[1] as any).content).toContain('lonely');
  });

  it('closes an unanswered turn before a new assistant turn starts', () => {
    const msgs = [
      user('a'),
      assistantCall(['c1']),
      toolResult('c1'),
      user('b'),
      assistantCall(['c2']),
      toolResult('c2'),
    ];
    expect(repairToolMessageOrder(msgs)).toBe(0);
    expectProtocolValid(msgs);
  });
});
