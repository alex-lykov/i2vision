/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentStateMachine.validation — wires the Issue #8 schema checks to the
 * REAL TRANSITIONS table.
 *
 * Rationale: the validators live in AgentStateSchema.ts, and the declarative
 * table lives in AgentStateMachine.ts (>50KB, intentionally not edited here).
 * This tiny module is the single call site that binds them together, so a
 * mistyped `from` / `to` / `event` in TRANSITIONS fails loudly instead of
 * silently stalling the agent loop.
 *
 * Usage (tests / dev bootstrap):
 *   import { validateTransitions } from './AgentStateMachine.validation';
 *   validateTransitions(); // throws on a malformed edge
 */

import { AgentState, AgentEvent, TRANSITIONS } from './AgentStateMachine';
import {
  assertValidTransition,
  isValidAgentState,
  isValidAgentEvent,
} from './AgentStateSchema';

/** Result of validating the transition table. */
export interface TransitionValidationResult {
  /** Total number of edges inspected. */
  edges: number;
  /** Distinct states referenced as a transition source. */
  sourceStates: number;
  /** Non-fatal findings (e.g. terminal states with no outgoing edge). */
  warnings: string[];
}

/**
 * Validate every edge in the live TRANSITIONS table.
 *
 * Throws on the first malformed edge (undeclared state or event). Collects
 * non-fatal warnings (terminal states legitimately have no outgoing edge).
 *
 * @param strict when true, throw if any non-terminal state has no outgoing
 *   transition. Defaults to false to avoid breaking on terminal states.
 */
export function validateTransitions(strict = false): TransitionValidationResult {
  const warnings: string[] = [];
  const sources = new Set<string>();

  for (const edge of TRANSITIONS) {
    // Throws on undeclared from/to/event — the core Issue #8 guarantee.
    assertValidTransition(edge.from, edge.to, edge.event);
    sources.add(edge.from as string);
  }

  // Non-fatal: report non-terminal states that can never be left.
  const terminal = new Set<string>([
    AgentState.COMPLETE,
    AgentState.FAILED,
  ]);
  for (const state of Object.values(AgentState) as string[]) {
    if (terminal.has(state)) {
      continue;
    }
    if (!sources.has(state)) {
      const msg = `[AgentStateMachine.validation] state '${state}' has no outgoing transition`;
      warnings.push(msg);
      if (strict) {
        throw new Error(msg);
      }
    }
  }

  return { edges: TRANSITIONS.length, sourceStates: sources.size, warnings };
}

/** Convenience re-exports so callers need only this module. */
export { isValidAgentState, isValidAgentEvent };
