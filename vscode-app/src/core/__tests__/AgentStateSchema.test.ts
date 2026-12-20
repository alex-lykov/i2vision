/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// Issue #8 - verify the live TRANSITIONS table in AgentStateMachine.ts is
// well-formed against the AgentStateSchema validators.
//
// Lives under src/core/__tests__/ because jest.config.js sets
// testMatch to only pick up files inside a __tests__ directory, and its
// testPathIgnorePatterns excludes the agent __tests__ folder (Mocha suite()).

import { TRANSITIONS } from '../../agent/AgentStateMachine';
import { validateTransitions } from '../../agent/AgentStateMachine.validation';
import {
  AGENT_STATE_VALUES,
  AGENT_EVENT_VALUES,
  isValidAgentState,
  isValidAgentEvent,
  assertValidTransitionTable,
} from '../../agent/AgentStateSchema';

describe('AgentStateSchema / TRANSITIONS (Issue #8)', () => {
  it('exposes non-empty derived value sets', () => {
    expect(AGENT_STATE_VALUES.size).toBeGreaterThan(0);
    expect(AGENT_EVENT_VALUES.size).toBeGreaterThan(0);
  });

  it('validateTransitions() passes on the live table', () => {
    const result = validateTransitions();
    expect(result.edges).toBe(TRANSITIONS.length);
    expect(result.edges).toBeGreaterThan(0);
  });

  it('every from/to is a declared AgentState', () => {
    for (const t of TRANSITIONS) {
      expect(isValidAgentState(t.from)).toBe(true);
      expect(isValidAgentState(t.to)).toBe(true);
    }
  });

  it('every event is a declared AgentEvent', () => {
    for (const t of TRANSITIONS) {
      expect(isValidAgentEvent(t.event)).toBe(true);
    }
  });

  it('assertValidTransitionTable does not throw', () => {
    expect(() => assertValidTransitionTable(TRANSITIONS)).not.toThrow();
    expect(assertValidTransitionTable(TRANSITIONS)).toBe(TRANSITIONS.length);
  });
});
