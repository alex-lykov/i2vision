/**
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
    const explorationStates = ['INTENT', 'REASONING', 'PLANNING', 'PLAN', 'IDLE', 'EXPLORING'];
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
      [AgentState.EXPLORING]: '## CURRENT PHASE: EXPLORING\nYou are exploring the codebase. Use ONLY read-only tools (list_directory, search_files, smart_search, read_file, get_file_context) to gather information. Do NOT attempt to edit or write files. Provide a summary with "FINAL ANSWER:" when you have enough context.',
      [AgentState.REASONING]: '## CURRENT PHASE: REASONING\nYou are analyzing the problem. Use read-only tools to explore the codebase. Prefer calling tools over narrating intent. If the user asked only for analysis, review or explanation (no edits), you may end the turn with a final report — start it with "FINAL ANSWER:" and do not call tools afterwards. Otherwise, after at most 2 turns, call tools or describe your plan.',
      [AgentState.PLANNING]: '## CURRENT PHASE: PLANNING\nFormulate a concrete action plan. Call tools to execute it. Do NOT produce more than 1 turn of planning text.',
      [AgentState.ACTION]: '## CURRENT PHASE: ACTION\nExecute the planned actions by calling tools. Do NOT respond with text only — you must call at least one tool.',
      [AgentState.PLAN]: '## CURRENT PHASE: PLAN\nReview and finalize your plan, then call tools to execute it.',
      [AgentState.CONSTRAINTS]: '## CURRENT PHASE: CONSTRAINTS\nValidating tool call constraints before execution.',
      [AgentState.SEQUENCE]: '## CURRENT PHASE: SEQUENCE\nOptimizing tool execution sequence.',
      [AgentState.EXECUTE]: '## CURRENT PHASE: EXECUTE\nExecuting tool calls.',
      [AgentState.VERIFY]: '## CURRENT PHASE: VERIFY\nVerify the results of your actions. If the task is complete, provide a summary. If more work is needed, call additional tools.',
      [AgentState.BELIEF_REVISION]: '## CURRENT PHASE: BELIEF REVISION\nReassess your approach based on tool results and adjust your plan.',
      [AgentState.FAILED]: '## CURRENT PHASE: FAILED\nThe task has failed. Provide an explanation of what went wrong.',
      [AgentState.PAUSED]: '## CURRENT PHASE: PAUSED\nThe task is paused.',
    };
    return guidance[state] || '';
  },
};

export const defaultPromptParts: PromptPart[] = [
  stateGuidancePart,
  coreRulesPart,
  projectContextPart,
  taskContextPart,
  dynamicLearningPart,
  compressedContextPart,
  toolRulesPart,
  toolProtocolPart,
];

function getTarget(part: PromptPart, placement: PromptPlacement): string[] | undefined {
  switch (placement) {
    case 'system':
      return ['system'];
    case 'first-user':
      return ['firstUser'];
    case 'context':
      return ['context'];
    case 'tool-result':
      return ['toolResult'];
    default:
      return undefined;
  }
}

export function assemblePrompt(
  ctx: PromptContext,
  parts: PromptPart[] = defaultPromptParts,
): AssembledPrompt {
  const sorted = [...parts].sort((a, b) => a.priority - b.priority);
  const buckets: Record<string, string[]> = {
    system: [],
    firstUser: [],
    context: [],
    toolResult: [],
  };
  const includedParts: string[] = [];
  const skippedParts: string[] = [];

  for (const part of sorted) {
    if (!part.include(ctx)) {
      skippedParts.push(part.id);
      continue;
    }

    const text = part.render(ctx);
    if (!text || text.trim().length === 0) {
      skippedParts.push(part.id);
      continue;
    }

    const placement: PromptPlacement = part.placement === 'first-user' && ctx.useSystemPrompt
      ? 'first-user'
      : part.placement === 'system' && !ctx.useSystemPrompt
        ? 'first-user'
        : part.placement;

    const bucket = getTarget(part, placement);
    if (!bucket) {
      skippedParts.push(part.id);
      continue;
    }

    for (const key of bucket) {
      buckets[key].push(text);
    }
    includedParts.push(part.id);
  }

  return {
    system: joinNonEmpty(buckets.system),
    firstUser: joinNonEmpty(buckets.firstUser),
    context: joinNonEmpty(buckets.context),
    toolResult: joinNonEmpty(buckets.toolResult),
    includedParts,
    skippedParts,
  };
}
