/*
 * Layered prompt assembler.
 *
 * Keeps prompt construction split into small parts with explicit inclusion
 * rules so providers do not resend unchanged rules/context on every request.
 */

import {AssembledPrompt, PromptContext, PromptPart, PromptPlacement} from './PromptPart';
import {AgentState} from '../AgentStateMachine';

function joinNonEmpty(parts: string[]): string | undefined {
  const filtered = parts.filter(p => p && p.trim().length > 0);
  return filtered.length > 0 ? filtered.join('\n\n') : undefined;
}

export const coreRulesPart: PromptPart = {
  id: 'core-rules',
  priority: 10,
  placement: 'system',
  cache: 'stable',
  include(ctx: PromptContext): boolean {
    return !!ctx.coreRules && (ctx.useSystemPrompt || ctx.isFirstMessage);
  },
  render(ctx: PromptContext): string {
    return ctx.coreRules!;
  },
};

export const projectContextPart: PromptPart = {
  id: 'project-context',
  priority: 20,
  placement: 'context',
  cache: 'stable',
  include(ctx: PromptContext): boolean {
    // Include project context during exploration phases and on first message
    const explorationStates = ['INTENT', 'REASONING', 'PLANNING', 'PLAN', 'IDLE'];
    const isExplorationPhase = ctx.state ? explorationStates.includes(ctx.state) : true;
    return !!ctx.projectContext && isExplorationPhase;
  },
  render(ctx: PromptContext): string {
    return ctx.projectContext!;
  },
};

export const taskContextPart: PromptPart = {
  id: 'task-context',
  priority: 30,
  placement: 'context',
  cache: 'dynamic',
  include(ctx: PromptContext): boolean {
    return !!ctx.taskContext && ctx.domainChanged;
  },
  render(ctx: PromptContext): string {
    return ctx.taskContext!;
  },
};

export const dynamicLearningPart: PromptPart = {
  id: 'dynamic-learning',
  priority: 40,
  placement: 'context',
  cache: 'dynamic',
  include(ctx: PromptContext): boolean {
    return !!ctx.dynamicLearning && ctx.hasError;
  },
  render(ctx: PromptContext): string {
    return ctx.dynamicLearning!;
  },
};

export const compressedContextPart: PromptPart = {
  id: 'compressed-context',
  priority: 50,
  placement: 'tool-result',
  cache: 'dynamic',
  include(ctx: PromptContext): boolean {
    return !!ctx.compressedContext;
  },
  render(ctx: PromptContext): string {
    return ctx.compressedContext!;
  },
};

export const toolProtocolPart: PromptPart = {
  id: 'tool-protocol',
  priority: 60,
  placement: 'context',
  cache: 'session',
  include(ctx: PromptContext): boolean {
    return !!ctx.toolProtocol && (ctx.toolSetChanged || ctx.isFirstMessage);
  },
  render(ctx: PromptContext): string {
    return ctx.toolProtocol!;
  },
};

export const toolRulesPart: PromptPart = {
  id: 'tool-rules',
  priority: 55,
  placement: 'system',
  cache: 'session',
  include(ctx: PromptContext): boolean {
    return !!ctx.toolRules && (ctx.useSystemPrompt || ctx.isFirstMessage || ctx.toolSetChanged);
  },
  render(ctx: PromptContext): string {
    return ctx.toolRules!;
  },
};

/**
 * State-aware guidance: provides short, phase-specific instructions that change
 * with the agent's current state machine phase. This is a dynamic part (re-injected
 * every call) so the model always knows what phase it's in and what's expected.
 *
 * Uses 'system' placement so it can be appended to the system message on every call
 * without interfering with the context-level parts (project-context, tool-protocol).
 */
export const stateGuidancePart: PromptPart = {
  id: 'state-guidance',
  priority: 5,
  placement: 'system',
  cache: 'dynamic',
  include(ctx: PromptContext): boolean {
    return !!ctx.state && ctx.state !== AgentState.IDLE && ctx.state !== AgentState.COMPLETE;
  },
  render(ctx: PromptContext): string {
    const state = ctx.state!;
    const guidance: Record<string, string> = {
      [AgentState.INTENT]: '## CURRENT PHASE: INTENT\nAnalyze the user\'s request and determine the task type. Respond concisely.',
      [AgentState.REASONING]: '## CURRENT PHASE: REASONING\nYou are analyzing the problem. Use read-only tools to explore the codebase. After at most 2 turns, you MUST either call tools or describe your plan. Do NOT keep producing text-only responses.',
      [AgentState.PLANNING]: '## CURRENT PHASE: PLANNING\nFormulate a concrete action plan. Call tools to execute it. Do NOT produce more than 1 turn of planning text.',
      [AgentState.ACTION]: '## CURRENT PHASE: ACTION\nExecute the planned actions by calling tools. Do NOT respond with text only — you must call at least one tool.',
      [AgentState.PLAN]: '## CURRENT PHASE: PLAN\nReview and finalize your plan, then call tools to execute it.',
      [AgentState.CONSTRAINTS]: '## CURRENT PHASE: CONSTRAINTS\nValidating tool call constraints before execution.',
      [AgentState.SEQUENCE]: '## CURRENT PHASE: SEQUENCE\nOrder the validated tool calls and prepare for execution.',
      [AgentState.EXECUTE]: '## CURRENT PHASE: EXECUTE\nExecute the tool calls now.',
      [AgentState.VERIFY]: '## CURRENT PHASE: VERIFY\nVerify the results of your actions. If the task is complete, provide a summary. If more work is needed, call additional tools.',
      [AgentState.BELIEF_REVISION]: '## CURRENT PHASE: BELIEF REVISION\nReassess your approach based on tool results and adjust your plan.',
    };
    return guidance[state] || `## CURRENT PHASE: ${state}`;
  },
};
