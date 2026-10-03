/**
 * Shared types for layered prompt construction.
 */

import { AgentState } from '../AgentStateMachine';

export type PromptPlacement = 'system' | 'first-user' | 'context' | 'tool-result';

/**
 * Cache strategy for prompt parts:
 * - 'stable': inject once per conversation, never re-inject after trim
 * - 'session': inject once, re-inject only if tool set changes
 * - 'dynamic': re-inject every iteration
 */
export type PromptCache = 'stable' | 'session' | 'dynamic';

export interface PromptContext {
  userPrompt: string;
  projectContext?: string;
  taskContext?: string;
  compressedContext?: string;
  dynamicLearning?: string;
  toolProtocol?: string;
  toolRules?: string;
  coreRules?: string;
  /** Current state machine phase — drives state-aware section inclusion */
  state?: AgentState;
  useSystemPrompt: boolean;
  isFirstMessage: boolean;
  toolSetChanged: boolean;
  domainChanged: boolean;
  hasError: boolean;
}

export interface PromptPart {
  id: string;
  priority: number;
  placement: PromptPlacement;
  /** Cache strategy — controls re-injection after message trimming */
  cache?: PromptCache;
  include(ctx: PromptContext): boolean;
  render(ctx: PromptContext): string;
}

export interface AssembledPrompt {
  system?: string;
  firstUser?: string;
  context?: string;
  toolResult?: string;
  includedParts: string[];
  skippedParts: string[];
}
