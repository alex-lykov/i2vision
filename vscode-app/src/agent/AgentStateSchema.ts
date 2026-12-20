/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentStateSchema — schema validation for state-machine transitions (Issue #8).
 *
 * The transition dispatch in AgentStateMachine.ts is expressed in imperative
 * code ("first matching guard wins"), not a declarative table. A typo in a
 * state or event name there fails SILENTLY at runtime — the agent simply
 * stalls or takes a wrong branch. These helpers give us a loud, testable
 * check without introducing a second source of truth:
 *
 *   - The value sets are DERIVED from the enums at runtime, so they can
 *     never desync (unlike the reverted PHASE_TOOLS whitelist).
 *   - This module is purely additive — it changes no runtime behavior on
 *     its own. Call `assertValidTransition` from the dispatch or tests.
 */

import { AgentEvent, AgentState } from './AgentStateMachine';

/** All declared AgentState values, derived from the enum at runtime. */
export const AGENT_STATE_VALUES: ReadonlySet<string> = new Set<string>(
  Object.values(AgentState) as string[],
);

/** All declared AgentEvent values, derived from the enum at runtime. */
export const AGENT_EVENT_VALUES: ReadonlySet<string> = new Set<string>(
  Object.values(AgentEvent) as string[],
);

/** True if `value` is a declared AgentState. */
export function isValidAgentState(value: unknown): value is AgentState {
  return typeof value === 'string' && AGENT_STATE_VALUES.has(value);
}

/** True if `value` is a declared AgentEvent. */
export function isValidAgentEvent(value: unknown): value is AgentEvent {
  return typeof value === 'string' && AGENT_EVENT_VALUES.has(value);
}

/**
 * Assert that a single transition edge references only declared
 * states/events. Throws loudly so a mistyped edge fails in dev/tests
 * rather than silently stalling the agent loop at runtime.
 */
export function assertValidTransition(
  from: AgentState,
  to: AgentState,
  event: AgentEvent,
): void {
  if (!isValidAgentState(from)) {
    throw new Error(`[AgentStateSchema] Invalid 'from' state: ${String(from)}`);
  }
  if (!isValidAgentState(to)) {
    throw new Error(`[AgentStateSchema] Invalid 'to' state: ${String(to)}`);
  }
  if (!isValidAgentEvent(event)) {
    throw new Error(`[AgentStateSchema] Invalid event: ${String(event)}`);
  }
}

/**
 * Validate a full transition descriptor list in one shot. Useful in tests
 * to assert the entire transition table is well-formed. Returns the number
 * of edges validated; throws on the first invalid edge.
 */
export function assertValidTransitionTable(
  edges: ReadonlyArray<{ from: AgentState; to: AgentState; event: AgentEvent }>,
): number {
  for (const edge of edges) {
    assertValidTransition(edge.from, edge.to, edge.event);
  }
  return edges.length;
}
