/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentStateMachine - Robust state machine for LLM task lifecycle
 * 
 * Active Flow: IDLE → INTENT → REASONING → PLANNING → ACTION → VERIFY → BELIEF_REVISION → COMPLETE
 *                                       ^                         |
 *                                       +------ adjust ----------+
 * 
 * Legacy Flow (deprecated, backward compatibility):
 *   IDLE → INTENT → PLAN → CONSTRAINTS → SEQUENCE → EXECUTE → VERIFY → COMPLETE/FAILED
 * 
 * Each state has:
 *   - Entry conditions (guards)
 *   - Exit conditions (transitions)
 *   - Allowed actions
 *   - Constraints validation
 *   - Context mutations
 */

import {detectUserDirectedQuestion} from './UserYieldDetector';
import { ProviderProfile } from '../providers/ProviderProfile';
import { TokenBudgetPolicy, CostCapPolicy, RateLimitPolicy, UsageSample } from './policies/BudgetPolicies';

export enum AgentState {
  /** Initial state, waiting for user input */
  IDLE = 'IDLE',
  
  /** Understanding user intent, classifying task type, gathering initial context */
  INTENT = 'INTENT',
  
  /** EXPLORING: Read-only exploration phase (search, read, list) — no mutating tools allowed */
  EXPLORING = 'EXPLORING',

  /** REASONING: Analyzing problem, gathering context (text analysis allowed, max 2 turns) */
  REASONING = 'REASONING',

  /** PLANNING: Formulating solution plan (text plan allowed, max 1 turn) */
  PLANNING = 'PLANNING',

  /** ACTION: MUST call tools to execute plan */
  ACTION = 'ACTION',
  
  /** Legacy: LLM is formulating a plan (alias for PLANNING) */
  PLAN = 'PLAN',
  
  /** Legacy: Validating plan against constraints */
  CONSTRAINTS = 'CONSTRAINTS',
  
  /** Legacy: Ordering tool calls into optimal execution sequence */
  SEQUENCE = 'SEQUENCE',
  
  /** Legacy: Executing tool calls from the LLM */
  EXECUTE = 'EXECUTE',

  /** VERIFY: Checking results of tool execution */
  VERIFY = 'VERIFY',
  
  /** BELIEF_REVISION: Analyzing observations to update knowledge base and plan */
  BELIEF_REVISION = 'BELIEF_REVISION',

  /** Task completed successfully */
  COMPLETE = 'COMPLETE',
  
  /** Task failed unrecoverably */
  FAILED = 'FAILED',
  
  /** Paused waiting for user confirmation (for destructive operations) */
  PAUSED = 'PAUSED',
}

export enum AgentEvent {
  /** User submitted input */
  USER_INPUT = 'USER_INPUT',
  
  /** Intent classified (explore/create/debug/refactor/test/run) */
  INTENT_CLASSIFIED = 'INTENT_CLASSIFIED',
  
  /** LLM returned tool calls */
  TOOL_CALLS_RECEIVED = 'TOOL_CALLS_RECEIVED',
  
  /** LLM returned text only (no tool calls) */
  TEXT_ONLY = 'TEXT_ONLY',
  
  /** LLM returned reasoning/analysis text (understanding problem) */
  REASONING = 'REASONING',
  
  /** LLM returned plan-only text (describing what it will do) */
  PLAN_ONLY = 'PLAN_ONLY',
  
  /** Plan validated against constraints */
  PLAN_VALIDATED = 'PLAN_VALIDATED',
  
  /** Plan failed constraint validation */
  PLAN_INVALID = 'PLAN_INVALID',
  
  /** Sequence determined for tool execution */
  SEQUENCE_READY = 'SEQUENCE_READY',
  
  /** Tool execution completed */
  TOOLS_EXECUTED = 'TOOLS_EXECUTED',
  
  /** Observation analyzed, beliefs updated */
  OBSERVATION_ANALYZED = 'OBSERVATION_ANALYZED',

  /** Contradictions detected requiring plan update */
  CONTRADICTIONS_DETECTED = 'CONTRADICTIONS_DETECTED',

  /** Individual tool completed */
  TOOL_COMPLETED = 'TOOL_COMPLETED',
  
  /** Individual tool failed */
  TOOL_FAILED = 'TOOL_FAILED',
  
  /** Build/compilation succeeded */
  BUILD_SUCCESS = 'BUILD_SUCCESS',
  
  /** Build/compilation failed */
  BUILD_FAILURE = 'BUILD_FAILURE',
  
  /** Server startup failed */
  SERVER_FAILURE = 'SERVER_FAILURE',
  
  /** Server started successfully */
  SERVER_STARTED = 'SERVER_STARTED',
  
  /** Edit applied successfully */
  EDIT_SUCCESS = 'EDIT_SUCCESS',
  
  /** Edit failed (search text not found) */
  EDIT_FAILURE = 'EDIT_FAILURE',
  
  /** File written successfully */
  WRITE_SUCCESS = 'WRITE_SUCCESS',
  
  /** File write failed */
  WRITE_FAILURE = 'WRITE_FAILURE',
  
  /** Repeated same tool call detected */
  LOOP_DETECTED = 'LOOP_DETECTED',
  
  /** Search loop detected (same pattern multiple times) */
  SEARCH_LOOP = 'SEARCH_LOOP',
  
  /** Max iterations reached */
  MAX_ITERATIONS = 'MAX_ITERATIONS',
  
  /** Max consecutive failures reached */
  MAX_FAILURES = 'MAX_FAILURES',
  
  /** User cancelled */
  CANCELLED = 'CANCELLED',
  
  /** User confirmed action (from PAUSED state) */
  USER_CONFIRMED = 'USER_CONFIRMED',
  
  /** User rejected action (from PAUSED state) */
  USER_REJECTED = 'USER_REJECTED',
  
  /** Timeout occurred */
  TIMEOUT = 'TIMEOUT',
  
  /** Retry requested */
  RETRY = 'RETRY',
}

/** Tools that mutate files or execute builds — the only tools that reset
 * text-only violation counters. run_build is included because a successful
 * build is a concrete action, not exploration. */
export const ACTION_TOOLS = ['apply_edits', 'write_file', 'git_commit', 'run_build'];

/** Exploration/reading tools — these do NOT reset violation counters */
export const EXPLORATION_TOOLS = ['list_directory', 'search_files', 'read_file', 'get_file_context', 'smart_search'];

/** Terminal tools — run_terminal counts as exploration (it's in
 * NUDGE_EXPLORATION_TOOLS because the model uses it for echo/dir/cat),
 * while run_build counts as action (it's in ACTION_TOOLS). */
export const TERMINAL_TOOLS = ['run_build'];

/** Git read-only tools — these inspect repository state without mutating it,
 * so they count as exploration for stalling detection. */
export const READ_ONLY_GIT_TOOLS = ['git_status', 'git_diff', 'git_log', 'git_branch'];

/** Full set of tools that are ALWAYS read-only / exploration regardless of args. */
export const NUDGE_EXPLORATION_TOOLS = [
  ...EXPLORATION_TOOLS,
  ...READ_ONLY_GIT_TOOLS,
];

/** run_terminal is exploration ONLY when it is a read-only shell command.
 *  A mutating terminal call (scripted edit, build, git commit, file write)
 *  is NOT exploration and must reset the stall counter. */
const TERMINAL_MUTATION_RE = /(^|[\s;&|])(apply_edits|write_file|set-content|out-file|add-content|new-item|remove-item|copy-item|move-item|node\s+\S*patch|npm\s+run|tsc|gradlew|git\s+(commit|add|rm|mv|checkout|reset|stash)|>)/i;
export function isExplorationToolCall(toolName: string, args?: Record<string, any>): boolean {
  if (NUDGE_EXPLORATION_TOOLS.includes(toolName)) return true;
  if (toolName === 'run_terminal') {
    const cmd = String(args?.command ?? '');
    return !TERMINAL_MUTATION_RE.test(cmd);
  }
  return false;
}

/** Max text-only violations in ACTION state before hard stop */
export const MAX_ACTION_VIOLATIONS = 2;

/** Max consecutive text-only responses in ACTION state before forcing COMPLETE (final answer) */
export const MAX_ACTION_TEXT_ONLY = 3;

/** Max total exploration tool calls before forcing completion (prevents infinite exploration loops) */
export const MAX_EXPLORATION_TURNS = 8;

/** Max total consecutive text-only responses before global hard stop */
export const MAX_CONSECUTIVE_TEXT_ONLY = 4;

/** Max consecutive text-only responses in VERIFY state before forcing COMPLETE (final answer) */
export const MAX_VERIFY_TEXT_ONLY = 2;

export interface ToolCallRecord {
  toolName: string;
  args: Record<string, any>;
  result?: string;
  error?: string;
  durationMs?: number;
  iteration: number;
  sequenceIndex: number;
}

export interface StateContext {
  /** Current iteration number */
  iteration: number;
  
  /** Number of consecutive successful edits */
  consecutiveEdits: number;
  
  /** Number of consecutive reasoning turns (text analysis without tools) */
  consecutiveReasoning: number;

  /** Number of consecutive planning turns (text plan without tools) */
  consecutivePlanning: number;

  /** Number of consecutive text-only turns in VERIFY state (before forcing COMPLETE) */
  consecutiveVerifyTextOnly: number;

  /** Number of consecutive plan-only responses */
  consecutivePlans: number;

  /** Number of consecutive text-only responses across ALL states (stateless tracking) */
  consecutiveTextOnly: number;

  /** Number of text-only violations while in ACTION state (reset on real action tool) */
  consecutiveActionViolations: number;

  /** Number of build failures in a row */
  buildFailures: number;
  
  /** Number of failed edit attempts on current file */
  failedEditAttempts: number;
  
  /** Files pending fix (from build errors) */
  pendingFixes: string[];
  
  /** Last build error output */
  lastBuildErrors: string;
  
  /** Whether a server was just started */
  serverJustStarted: string | null;
  
  /** Last search pattern (for loop detection) */
  lastSearchPattern: string | null;
  
  /** Last search results (for loop detection) */
  lastSearchFiles: string[];
  searchLoopCount: number;
  
  /** Whether we're in a plan-only loop */
  inPlanLoop: boolean;
  
  /** Whether we're in a build-fix cycle */
  inBuildFixCycle: boolean;
  
  /** Whether we're in a search loop */
  inSearchLoop: boolean;
  
  /** Whether build failed due to environmental issue (file lock, not code) */
  inEnvironmentalError: boolean;
  
  /** Whether we're in belief revision phase (analyzing contradictions) */
  inBeliefRevision: boolean;

  /** Contradictions detected in current iteration */
  contradictionsDetected: number;

  /** Plan updates pending application */
  pendingPlanUpdates: Array<{line: number; oldText: string; newText: string; reason: string}>;

  /** Detected intent type (explore/create/debug/refactor/test/run) */
  intentType: string;
  
  /** Number of exploration tool calls in current session (for budget enforcement) */
  explorationTurns: number;
  
  /** Iteration of the last successful mutation (for loop detection) */
  lastSuccessfulMutationIteration: number;
  
  /** Last run_terminal command (for loop detection on repeated builds) */
  lastRunTerminalCommand: string | null;
  
  /** Last response text (for completion checks) */
  lastResponseText: string;
  
  /** Current task description */
  taskDescription: string;

  /** Force action mode — when true, COMPLETE is not terminal and transitions back to ACTION */
  forceActionMode: boolean;
  
  /** Whether the last executed batch contained at least one mutating tool call */
  lastBatchHadMutation: boolean;
  
  /** Validated tool calls ready for execution */
  validatedToolCalls: Array<{ toolName: string; args: Record<string, any>; toolCallId: string }>;
  
  /** Pending tool calls from current LLM response (for guard evaluation before validation) */
  pendingToolCalls: Array<{ toolName: string; args: Record<string, any>; toolCallId: string }>;
  
  /** Execution sequence (ordered tool calls) */
  executionSequence: Array<{ toolName: string; args: Record<string, any>; toolCallId: string; dependencies?: string[] }>;
  
  /** Tool call history for loop detection */
  toolCallHistory: ToolCallRecord[];
  
  /** Constraints validation results */
  constraintsValidation: {
    passed: boolean;
    violations: string[];
    warnings: string[];
    safetyFlags?: {
      requiresConfirmation: boolean;
      isDestructive: boolean;
      modifiesFiles: boolean;
      runsExternalProcess: boolean;
    };
  };
  
  /** Safety flags */
  safetyFlags: {
    requiresConfirmation: boolean;
    isDestructive: boolean;
    modifiesFiles: boolean;
    runsExternalProcess: boolean;
  };
  
  /** Performance metrics */
  metrics: {
    totalToolCalls: number;
    successfulToolCalls: number;
    failedToolCalls: number;
    averageToolDurationMs: number;
    totalIterations: number;
  };
}

export function   createInitialContext(): StateContext {
  return {
    iteration: 0,
    consecutiveEdits: 0,
    consecutiveReasoning: 0,
    consecutivePlanning: 0,
    consecutiveVerifyTextOnly: 0,
    consecutivePlans: 0,
    consecutiveTextOnly: 0,
    consecutiveActionViolations: 0,
    buildFailures: 0,
    failedEditAttempts: 0,
    pendingFixes: [],
    lastBuildErrors: '',
    serverJustStarted: null,
    lastSearchPattern: null,
    lastSearchFiles: [],
    searchLoopCount: 0,
    inPlanLoop: false,
    inBuildFixCycle: false,
    inSearchLoop: false,
    inEnvironmentalError: false,
    inBeliefRevision: false,
    contradictionsDetected: 0,
    pendingPlanUpdates: [],
    intentType: 'default',
    explorationTurns: 0,
    lastSuccessfulMutationIteration: 0,
    lastRunTerminalCommand: null,
    lastResponseText: '',
    taskDescription: '',
    forceActionMode: false,
    lastBatchHadMutation: false,
    validatedToolCalls: [],
    pendingToolCalls: [],
    executionSequence: [],
    toolCallHistory: [],
    constraintsValidation: {
      passed: true,
      violations: [],
      warnings: [],
    },
    safetyFlags: {
      requiresConfirmation: false,
      isDestructive: false,
      modifiesFiles: false,
      runsExternalProcess: false,
    },
    metrics: {
      totalToolCalls: 0,
      successfulToolCalls: 0,
      failedToolCalls: 0,
      averageToolDurationMs: 0,
      totalIterations: 0,
    },
  };
}

export interface StateTransition {
  from: AgentState;
  to: AgentState;
  event: AgentEvent;
  guard?: (ctx: StateContext) => boolean;
  action?: (ctx: StateContext) => Partial<StateContext>;
  description?: string;
}

/**
 * CONSTRAINTS VALIDATION
 * Validates tool calls against safety and resource constraints
 */
function validateConstraints(toolCalls: Array<{ toolName: string; args: Record<string, any> }>, ctx: StateContext): {
  passed: boolean;
  violations: string[];
  warnings: string[];
  safetyFlags: StateContext['safetyFlags'];
} {
  const violations: string[] = [];
  const warnings: string[] = [];
  const safetyFlags: StateContext['safetyFlags'] = {
    requiresConfirmation: false,
    isDestructive: false,
    modifiesFiles: false,
    runsExternalProcess: false,
  };

  for (const toolCall of toolCalls) {
    const { toolName, args } = toolCall;

    // Check for destructive commands
    if (toolName === 'run_terminal' || toolName === 'run_build') {
      const command = args.command || '';
      safetyFlags.runsExternalProcess = true;

      // Detect genuinely destructive commands. Previously `command.includes('format')`
      // false-positived on any URL query (e.g. `curl "...?format=3"`), blocking
      // all network reads. Match `format` only as an actual command token
      // (start-of-line or after a shell separator), and cover rm -rf/-fr variants
      // plus case-insensitive Windows del.
      const destructivePatterns: RegExp[] = [
        /(^|[;&|]\s*)rm\s+-[a-z]*r[a-z]*f/i,   // rm -rf, rm -fr, rm -Rf
        /(^|[;&|]\s*)del\s+\/f/i,             // Windows del /F
        /(^|[;&|]\s*)del\s+\/s/i,             // Windows del /S
        /(^|[;&|]\s*)format\s+[a-z]:/i,       // Windows FORMAT C:  (not ?format=3)
        /(^|[;&|]\s*)mkfs(\.|\s)/i,          // mkfs / mkfs.ext4
      ];
      if (destructivePatterns.some((re) => re.test(command))) {
        violations.push(`Destructive command blocked: ${command}`);
        safetyFlags.isDestructive = true;
        safetyFlags.requiresConfirmation = true;
      }

      if (command.includes('sudo') || command.includes('runas')) {
        warnings.push(`Command requires elevated privileges: ${command}`);
        safetyFlags.requiresConfirmation = true;
      }
    }

    // Check for file modifications
    if (toolName === 'write_file' || toolName === 'apply_edits') {
      safetyFlags.modifiesFiles = true;
      
      // Check edit count limits
      if (toolName === 'apply_edits' && args.edits) {
        const editCount = Array.isArray(args.edits) ? args.edits.length : 0;
        if (editCount > 50) {
          violations.push(`Too many edits (${editCount}). Maximum 50 edits per apply_edits call. Use write_file for large changes.`);
        }
      }
    }

    // Check for search loops
    if (toolName === 'search_files') {
      const pattern = args.pattern;
      if (ctx.lastSearchPattern === pattern && ctx.lastSearchFiles.length > 0) {
        warnings.push(`Search pattern "${pattern}" already used. Found ${ctx.lastSearchFiles.length} files previously.`);
        ctx.searchLoopCount = (ctx.searchLoopCount ?? 0) + 1;
      } else {
        ctx.searchLoopCount = 0;
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    warnings,
    safetyFlags,
  };
}

/**
 * SEQUENCE OPTIMIZATION
 * Orders tool calls for optimal execution
 */
function optimizeSequence(toolCalls: Array<{ toolName: string; args: Record<string, any>; toolCallId: string }>): Array<{
  toolName: string;
  args: Record<string, any>;
  toolCallId: string;
  dependencies?: string[];
}> {
  // Priority order: read operations → write operations → build/test → run
  const priorityOrder: Record<string, number> = {
    'read_file': 1,
    'list_directory': 1,
    'search_files': 1,
    'get_file_context': 1,
    'git_status': 1,
    'git_diff': 1,
    'apply_edits': 2,
    'write_file': 2,
    'revert_file': 2,
    'run_build': 3,
    'run_terminal': 4,
  };

  return toolCalls
    .map(tc => ({
      ...tc,
      _priority: priorityOrder[tc.toolName] || 5,
    }))
    .sort((a, b) => a._priority - b._priority)
    .map(({ _priority, ...tc }) => tc);
}

/**
 * State machine definition
 * 
 * Active Flow:
 *   IDLE ──USER_INPUT──→ INTENT
 *   INTENT ──INTENT_CLASSIFIED──→ REASONING (or EXPLORING)
 *   REASONING ──TOOL_CALLS_RECEIVED──→ ACTION
 *   REASONING ──TEXT_ONLY──→ COMPLETE (natural answer)
 *   REASONING ──PLAN_ONLY──→ PLANNING
 *   REASONING ──REASONING──→ REASONING (self-loop, max 2 turns)
 *   PLANNING ──TOOL_CALLS_RECEIVED──→ ACTION
 *   PLANNING ──PLAN_ONLY──→ PLANNING (stuck loop → FAILED after 3)
 *   ACTION ──TOOLS_EXECUTED──→ VERIFY
 *   ACTION ──TOOL_FAILED──→ PLANNING (replan)
 *   VERIFY ──BUILD_SUCCESS──→ BELIEF_REVISION
 *   VERIFY ──BUILD_FAILURE──→ PLANNING (with errors, buildFailures++)
 *   VERIFY ──SERVER_STARTED──→ BELIEF_REVISION
 *   VERIFY ──SERVER_FAILURE──→ PLANNING
 *   VERIFY ──EDIT_SUCCESS──→ PLANNING (consecutiveEdits++)
 *   VERIFY ──EDIT_FAILURE──→ PLANNING (failedEditAttempts++)
 *   BELIEF_REVISION ──TEXT_ONLY (FINAL ANSWER)──→ COMPLETE
 *   BELIEF_REVISION ──TEXT_ONLY (no marker, forceActionMode)──→ BELIEF_REVISION (self-loop)
 *   BELIEF_REVISION ──TEXT_ONLY (no marker, !forceActionMode)──→ COMPLETE
 *   BELIEF_REVISION ──TOOL_CALLS_RECEIVED──→ ACTION
 *   Any ──LOOP_DETECTED──→ FAILED
 *   Any ──MAX_ITERATIONS──→ FAILED
 *   Any ──MAX_FAILURES──→ FAILED (buildFailures >= 3)
 *   Any ──CANCELLED──→ FAILED
 * 
 * Legacy Flow (deprecated, backward compatibility):
 *   IDLE ──USER_INPUT──→ INTENT
 *   INTENT ──INTENT_CLASSIFIED──→ PLAN
 *   PLAN ──TOOL_CALLS──→ CONSTRAINTS
 *   PLAN ──TEXT_ONLY──→ COMPLETE
 *   PLAN ──PLAN_ONLY──→ PLAN (nudge to use tools)
 *   CONSTRAINTS ──PLAN_VALIDATED──→ SEQUENCE
 *   CONSTRAINTS ──PLAN_INVALID──→ PLAN (with violations)
 *   SEQUENCE ──SEQUENCE_READY──→ EXECUTE
 *   EXECUTE ──TOOLS_EXECUTED──→ VERIFY
 *   VERIFY ──BUILD_SUCCESS──→ COMPLETE
 *   VERIFY ──BUILD_FAILURE──→ PLAN (with errors context)
 *   VERIFY ──SERVER_FAILURE──→ PLAN (with errors, no fixMode)
 *   VERIFY ──SERVER_STARTED──→ COMPLETE (server running)
 *   VERIFY ──EDIT_SUCCESS──→ PLAN (continue editing)
 *   VERIFY ──EDIT_FAILURE──→ PLAN (retry with correct text)
 */
export const TRANSITIONS: StateTransition[] = [
  // IDLE → INTENT
  { 
    from: AgentState.IDLE, 
    to: AgentState.INTENT, 
    event: AgentEvent.USER_INPUT,
    description: 'User input received, classifying intent',
    action: (ctx) => ({ 
      iteration: ctx.iteration + 1,
      metrics: { ...ctx.metrics, totalIterations: ctx.metrics.totalIterations + 1 },
      lastResponseText: '',
      forceActionMode: false,
      inBeliefRevision: false,
      consecutiveTextOnly: 0,
    }),
  },
  
  // INTENT → EXPLORING (explore/analyze tasks)
  {
    from: AgentState.INTENT,
    to: AgentState.EXPLORING,
    event: AgentEvent.INTENT_CLASSIFIED,
    guard: (ctx) => ctx.intentType === 'explore' || ctx.intentType === 'analyze',
    description: 'Exploration/analysis intent classified, entering exploring phase',
    action: (ctx) => ({
      consecutiveReasoning: 0,
      consecutiveTextOnly: 0,
    }),
  },

  // INTENT → REASONING (create/debug/refactor/test/run/default tasks start with analysis phase)
  {
    from: AgentState.INTENT,
    to: AgentState.REASONING,
    event: AgentEvent.INTENT_CLASSIFIED,
    guard: (ctx) => !(ctx.intentType === 'explore' || ctx.intentType === 'analyze'),
    description: 'Intent classified (non-exploration), entering reasoning phase',
  },
  
  // REASONING → REASONING (LLM analyzing, text-only allowed, max 2 turns)
  { 
    from: AgentState.REASONING, 
    to: AgentState.REASONING, 
    event: AgentEvent.REASONING,
    description: 'Reasoning continues, tracking consecutive turns',
    action: (ctx) => ({ 
      consecutiveReasoning: ctx.consecutiveReasoning + 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },
  
  // REASONING → PLANNING (LLM formulated plan)
  { 
    from: AgentState.REASONING, 
    to: AgentState.PLANNING, 
    event: AgentEvent.PLAN_ONLY,
    description: 'Plan formulated, ready for action',
    action: (ctx) => ({ 
      consecutiveReasoning: 0,
      consecutivePlanning: 1,
    }),
  },
  
  // REASONING → ACTION (LLM returned tools during reasoning, at least one non-exploration/mutating)
  { 
    from: AgentState.REASONING, 
    to: AgentState.ACTION, 
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    guard: (ctx) => {
      const calls = ctx.validatedToolCalls ?? ctx.pendingToolCalls ?? [];
      return calls.length > 0 && calls.some(tc => !isExplorationToolCall(tc.toolName, tc.args));
    },
    description: 'Tools received during reasoning, executing (at least one mutating/action tool)',
    action: (ctx) => ({ 
      consecutiveReasoning: 0,
      consecutiveTextOnly: 0,
    }),
  },

  // REASONING → EXPLORING (all tool calls during reasoning are read-only/exploration;
  // enter exploring state so explorationTurns budget and EXPLORING→COMPLETE apply)
  {
    from: AgentState.REASONING,
    to: AgentState.EXPLORING,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    guard: (ctx) => {
      const calls = ctx.validatedToolCalls ?? ctx.pendingToolCalls ?? [];
      return calls.length > 0 && calls.every(tc => isExplorationToolCall(tc.toolName, tc.args));
    },
    description: 'All reasoning tool calls are exploration-only, entering exploring state',
    action: (ctx) => ({
      consecutiveReasoning: 0,
      consecutiveTextOnly: 0,
      explorationTurns: (ctx.explorationTurns || 0) + 1,
    }),
  },
  
  // REASONING → REASONING (text-only during reasoning, track as another reasoning turn)
  // This prevents the infinite loop where TEXT_ONLY had no transition from REASONING,
  // freezing all counters and leaving the agent stuck forever.
  {
    from: AgentState.REASONING,
    to: AgentState.REASONING,
    event: AgentEvent.TEXT_ONLY,
    description: 'Text-only during reasoning, tracking as reasoning turn',
    action: (ctx) => ({
      consecutiveReasoning: ctx.consecutiveReasoning + 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // EXPLORING → REASONING (mutating tool calls transition to reasoning)
  {
    from: AgentState.EXPLORING,
    to: AgentState.REASONING,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    guard: (ctx) => {
      const calls = ctx.validatedToolCalls ?? ctx.pendingToolCalls ?? [];
      return calls.some(tc => !isExplorationToolCall(tc.toolName, tc.args));
    },
    description: 'Mutating tool calls received, transitioning to reasoning phase',
    action: (ctx) => ({
      consecutiveReasoning: 0,
      consecutiveTextOnly: 0,
    }),
  },

  // EXPLORING → EXPLORING (read-only tool calls continue exploration)
  {
    from: AgentState.EXPLORING,
    to: AgentState.EXPLORING,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    guard: (ctx) => {
      const calls = ctx.validatedToolCalls ?? ctx.pendingToolCalls ?? [];
      return calls.length > 0 && calls.every(tc => isExplorationToolCall(tc.toolName, tc.args));
    },
    description: 'Read-only tool calls received, continuing exploration',
    action: (ctx) => {
      const newExplorationTurns = (ctx.explorationTurns || 0) + 1;
      const updates: Partial<StateContext> = {
        consecutiveTextOnly: 0,
        explorationTurns: newExplorationTurns,
      };
      // If budget exhausted, signal max iterations to force completion
      if (newExplorationTurns >= MAX_EXPLORATION_TURNS) {
        updates.explorationTurns = MAX_EXPLORATION_TURNS; // cap
      }
      return updates;
    },
  },

  // EXPLORING → COMPLETE (exploration budget exhausted)
  {
    from: AgentState.EXPLORING,
    to: AgentState.COMPLETE,
    event: AgentEvent.MAX_ITERATIONS,
    guard: (ctx) => (ctx.explorationTurns || 0) >= MAX_EXPLORATION_TURNS,
    description: 'Exploration budget exhausted, forcing summary',
  },

  // EXPLORING → COMPLETE (text-only = final answer, exploration complete)
  // Only complete if the response contains FINAL ANSWER marker or has substantial content (>200 chars).
  // Otherwise nudge once to encourage a proper summary.
  {
    from: AgentState.EXPLORING,
    to: AgentState.COMPLETE,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => {
      const text = ctx.lastResponseText || '';
      const hasFinalMarker = /\bFINAL\s+ANSWER\b/i.test(text);
      const hasSubstantialContent = text.trim().length >= 200;
      return hasFinalMarker || hasSubstantialContent;
    },
    description: 'Final answer provided, exploration complete',
  },

  // EXPLORING → EXPLORING (text-only without final answer, nudge once)
  {
    from: AgentState.EXPLORING,
    to: AgentState.EXPLORING,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => {
      const text = ctx.lastResponseText || '';
      const hasFinalMarker = /\bFINAL\s+ANSWER\b/i.test(text);
      const hasSubstantialContent = text.trim().length >= 200;
      return !(hasFinalMarker || hasSubstantialContent);
    },
    description: 'Narration without final answer, nudging for summary',
    action: (ctx) => ({
      consecutiveTextOnly: 0,
    }),
  },

  
  {
    from: AgentState.EXPLORING,
    to: AgentState.COMPLETE,
    event: AgentEvent.LOOP_DETECTED,
    description: 'Loop detected, forcing exploration summary',
  },

  // EXPLORING → FAILED (cancelled)
  {
    from: AgentState.EXPLORING,
    to: AgentState.FAILED,
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during exploration',
  },

  // PLANNING → ACTION (LLM returned tools)
  { 
    from: AgentState.PLANNING, 
    to: AgentState.ACTION, 
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'Tools received, moving to action',
    action: (ctx) => ({
      consecutivePlanning: 0,
      consecutiveTextOnly: 0,
    }),
  },

  // PLANNING → PLANNING (LLM still planning, max 1 turn)
  {
    from: AgentState.PLANNING,
    to: AgentState.PLANNING,
    event: AgentEvent.PLAN_ONLY,
    guard: (ctx) => ctx.consecutivePlanning < 1,
    description: 'Planning continues',
    action: (ctx) => ({
      consecutivePlanning: ctx.consecutivePlanning + 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // PLANNING → ACTION (max 1 planning turn reached, force action via TEXT_ONLY)
  {
    from: AgentState.PLANNING,
    to: AgentState.ACTION,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => ctx.consecutivePlanning >= 1,
    description: 'Max planning turns reached, forcing action',
    action: (ctx) => ({
      consecutivePlanning: 0,
      inPlanLoop: true,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // PLANNING → ACTION (LLM still reasoning/narrating after planning turn - force action)
  {
    from: AgentState.PLANNING,
    to: AgentState.ACTION,
    event: AgentEvent.REASONING,
    guard: (ctx) => ctx.consecutivePlanning >= 1,
    description: 'Planning turn exhausted, forcing action on reasoning text',
    action: (ctx) => ({
      consecutivePlanning: 0,
      inPlanLoop: true,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },
  
  // ACTION → CONSTRAINTS (LLM returned tool calls)
  { 
    from: AgentState.ACTION, 
    to: AgentState.CONSTRAINTS, 
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'Tool calls received, validating constraints',
    action: (ctx) => ({
      consecutivePlans: 0,
      inPlanLoop: false,
      consecutiveTextOnly: 0,
    }),
  },

  // ACTION → ACTION (LLM returned plan-only text instead of tools - violation)
  {
    from: AgentState.ACTION,
    to: AgentState.ACTION,
    event: AgentEvent.PLAN_ONLY,
    description: 'Plan-only in ACTION state, counting as violation',
    action: (ctx) => ({
      consecutivePlans: ctx.consecutivePlans + 1,
      inPlanLoop: (ctx.consecutivePlans + 1) >= 2,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
      consecutiveActionViolations: ctx.consecutiveActionViolations + 1,
    }),
  },

  // ACTION → ACTION (LLM still narrating in action state - count as text-only)
  {
    from: AgentState.ACTION,
    to: AgentState.ACTION,
    event: AgentEvent.REASONING,
    description: 'Reasoning text in ACTION state, tracking text-only streak',
    action: (ctx) => ({
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },
  
  // ACTION → ACTION (LLM provided text-only instead of tools - violation)
  // Text-only in ACTION does NOT immediately end the session; it counts as
  // a violation. Only after MAX_ACTION_VIOLATIONS does it go to COMPLETE.
  { 
    from: AgentState.ACTION, 
    to: AgentState.ACTION, 
    event: AgentEvent.TEXT_ONLY,
    description: 'Text-only in ACTION, counting as violation',
    guard: (ctx) => ctx.consecutiveActionViolations < MAX_ACTION_VIOLATIONS,
    action: (ctx) => ({
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
      consecutiveActionViolations: ctx.consecutiveActionViolations + 1,
    }),
  },

  // ACTION → COMPLETE (LLM provided final answer after exhausting action violations)
  { 
    from: AgentState.ACTION, 
    to: AgentState.COMPLETE, 
    event: AgentEvent.TEXT_ONLY,
    description: 'Final answer provided after action violations exhausted',
    guard: (ctx) => ctx.consecutiveActionViolations >= MAX_ACTION_VIOLATIONS,
  },

  // COMPLETE → ACTION (force action mode: exploration cap reached or explicit force)
  // When forceActionMode is true, COMPLETE is not terminal and we transition back to ACTION
  {
    from: AgentState.COMPLETE,
    to: AgentState.ACTION,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    guard: (ctx) => ctx.forceActionMode,
    description: 'Force action mode: tool calls received while in COMPLETE',
    action: (ctx) => ({
      consecutiveActionViolations: 0,
      consecutiveTextOnly: 0,
      forceActionMode: false,
    }),
  },
  {
    from: AgentState.COMPLETE,
    to: AgentState.ACTION,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => ctx.forceActionMode,
    description: 'Force action mode: text-only (final answer nudge) while in COMPLETE',
    action: (ctx) => ({
      consecutiveActionViolations: 0,
      consecutiveTextOnly: 0,
      forceActionMode: false,
    }),
  },
  {
    from: AgentState.COMPLETE,
    to: AgentState.ACTION,
    event: AgentEvent.REASONING,
    guard: (ctx) => ctx.forceActionMode,
    description: 'Force action mode: reasoning while in COMPLETE',
    action: (ctx) => ({
      consecutiveActionViolations: 0,
      consecutiveTextOnly: 0,
      forceActionMode: false,
    }),
  },
  {
    from: AgentState.COMPLETE,
    to: AgentState.ACTION,
    event: AgentEvent.PLAN_ONLY,
    guard: (ctx) => ctx.forceActionMode,
    description: 'Force action mode: plan-only while in COMPLETE',
    action: (ctx) => ({
      consecutiveActionViolations: 0,
      consecutiveTextOnly: 0,
      forceActionMode: false,
    }),
  },

  // COMPLETE → ACTION (unguarded: tool calls received while in COMPLETE
  // always resume action, regardless of forceActionMode)
  {
    from: AgentState.COMPLETE,
    to: AgentState.ACTION,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'Tool calls received while in COMPLETE, resuming action',
    action: (ctx) => ({
      consecutiveActionViolations: 0,
      consecutiveTextOnly: 0,
    }),
  },


  
  
  
  
  // CONSTRAINTS → SEQUENCE (plan validated)
  { 
    from: AgentState.CONSTRAINTS, 
    to: AgentState.SEQUENCE, 
    event: AgentEvent.PLAN_VALIDATED,
    description: 'Constraints validated, optimizing sequence',
    action: (ctx) => ({
      constraintsValidation: { passed: true, violations: [], warnings: [] },
    }),
  },
  
  // CONSTRAINTS → PAUSED (requires confirmation - guarded, must come before PLAN)
  { 
    from: AgentState.CONSTRAINTS, 
    to: AgentState.PAUSED, 
    event: AgentEvent.PLAN_INVALID,
    guard: (ctx) => ctx.constraintsValidation.safetyFlags?.requiresConfirmation ?? false,
    description: 'Action requires user confirmation',
  },
  
  // CONSTRAINTS → PLAN (plan failed validation)
  { 
    from: AgentState.CONSTRAINTS, 
    to: AgentState.PLAN, 
    event: AgentEvent.PLAN_INVALID,
    description: 'Constraints violated, returning to planning',
    action: (ctx) => ({
      constraintsValidation: { ...ctx.constraintsValidation, passed: false },
    }),
  },
  
  // SEQUENCE → EXECUTE (sequence ready)
  { 
    from: AgentState.SEQUENCE, 
    to: AgentState.EXECUTE, 
    event: AgentEvent.SEQUENCE_READY,
    description: 'Sequence optimized, executing tools',
    action: (ctx) => ({
      executionSequence: [], // Clear after moving to execute
    }),
  },
  
  // EXECUTE → VERIFY (tools executed, only when batch contained a mutation)
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.VERIFY, 
    event: AgentEvent.TOOLS_EXECUTED,
    guard: (ctx) => ctx.lastBatchHadMutation === true,
    description: 'Tools executed with mutation, verifying results',
    action: (ctx) => ({
      metrics: {
        ...ctx.metrics,
        totalToolCalls: ctx.metrics.totalToolCalls + ctx.validatedToolCalls.length,
      },
    }),
  },

  // EXECUTE → REASONING (read-only batch, no mutation — analyze results instead of verifying)
  {
    from: AgentState.EXECUTE,
    to: AgentState.REASONING,
    event: AgentEvent.TOOLS_EXECUTED,
    guard: (ctx) => ctx.lastBatchHadMutation === false,
    description: 'Read-only batch executed, analyzing results',
    action: (ctx) => ({
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // BELIEF_REVISION → VERIFY (tools executed after belief analysis, continue verification)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.VERIFY,
    event: AgentEvent.TOOLS_EXECUTED,
    description: 'Tools executed after belief analysis, continuing verification',
    action: (ctx) => ({
      inBeliefRevision: false,
      metrics: {
        ...ctx.metrics,
        totalToolCalls: ctx.metrics.totalToolCalls + ctx.validatedToolCalls.length,
      },
    }),
  },
  
  // EXECUTE → BELIEF_REVISION (tools executed, analyze for contradictions)
  {
    from: AgentState.EXECUTE,
    to: AgentState.BELIEF_REVISION,
    event: AgentEvent.OBSERVATION_ANALYZED,
    description: 'Tools executed, analyzing observations for belief updates',
    action: (ctx) => ({
      inBeliefRevision: true,
    }),
  },

  // BELIEF_REVISION → PLAN (contradictions detected, update plan)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.PLANNING,
    event: AgentEvent.CONTRADICTIONS_DETECTED,
    description: 'Contradictions detected, updating plan and replanning',
    action: (ctx) => ({
      inBeliefRevision: false,
      contradictionsDetected: ctx.contradictionsDetected + 1,
      inPlanLoop: true,
    }),
  },

  // BELIEF_REVISION → VERIFY (no contradictions, continue verification)
  // BELIEF_REVISION → COMPLETE (task resolved after belief revision)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.COMPLETE,
    event: AgentEvent.OBSERVATION_ANALYZED,
    guard: (ctx) => ctx.contradictionsDetected === 0 && ctx.inBeliefRevision,
    action: (ctx) => ({
      inBeliefRevision: false,
    }),
    description: 'Belief revision concluded the task is complete',
  },
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.VERIFY,
    event: AgentEvent.OBSERVATION_ANALYZED,
    description: 'No contradictions found, continuing verification',
    action: (ctx) => ({
      inBeliefRevision: false,
    }),
  },

  // BELIEF_REVISION → REASONING (model still analyzing observations, max 2 turns)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.REASONING,
    event: AgentEvent.REASONING,
    description: 'Analyzing tool results in belief revision',
    action: (ctx) => ({
      consecutiveReasoning: ctx.consecutiveReasoning + 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // BELIEF_REVISION → PLANNING (model formulated next plan, ready to act)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.PLANNING,
    event: AgentEvent.PLAN_ONLY,
    description: 'Plan formulated after belief revision, moving to planning',
    action: (ctx) => ({
      consecutivePlanning: 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // BELIEF_REVISION → ACTION (more tool calls received during belief revision)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.ACTION,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'Tool calls received during belief revision, executing',
    action: (ctx) => ({
      inBeliefRevision: false,
      consecutiveTextOnly: 0,
    }),
  },

  // BELIEF_REVISION → BELIEF_REVISION (text-only mid-task while force-action
  // is active and the reply carries no FINAL ANSWER marker — hold the state
  // so the bridge's default text-only nudge fires instead of silently
  // completing on off-task prose; repeats escalate via the bridge's global
  // text-only hard-stop. Length alone is NOT a completion signal here.
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.BELIEF_REVISION,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => ctx.forceActionMode && !/\bFINAL\s+ANSWER\b/i.test(ctx.lastResponseText || ''),
    description: 'Text-only without final answer while force-action active, holding belief revision for corrective nudge',
    action: (ctx) => ({
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // BELIEF_REVISION → COMPLETE (model provided final answer after belief revision,
  // or force-action is not active — normal summarization unchanged)
  {
    from: AgentState.BELIEF_REVISION,
    to: AgentState.COMPLETE,
    event: AgentEvent.TEXT_ONLY,
    guard: (ctx) => !ctx.forceActionMode || /\bFINAL\s+ANSWER\b/i.test(ctx.lastResponseText || ''),
    description: 'Final answer after belief revision',
    action: (ctx) => ({
      inBeliefRevision: false,
    }),
  },

  // EXECUTE → PLAN (individual tool failed, retry)
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.PLAN, 
    event: AgentEvent.TOOL_FAILED,
    description: 'Tool failed, replanning',
  },
  
  // VERIFY → COMPLETE (build passed)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.COMPLETE, 
    event: AgentEvent.BUILD_SUCCESS,
    description: 'Build successful, task complete',
    action: (ctx) => ({
      buildFailures: 0,
      consecutiveEdits: 0,
      inBuildFixCycle: false,
    }),
  },
  
  // VERIFY → COMPLETE (server started)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.COMPLETE, 
    event: AgentEvent.SERVER_STARTED,
    description: 'Server started successfully',
    action: (ctx) => ({
      serverJustStarted: null,
    }),
  },
  
  // VERIFY → PLAN (build failed, go back to planning fixes)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.PLAN, 
    event: AgentEvent.BUILD_FAILURE,
    description: 'Build failed, planning fixes',
    action: (ctx) => ({
      buildFailures: ctx.buildFailures + 1,
      consecutiveEdits: 0,
      inBuildFixCycle: !ctx.inEnvironmentalError,
      inEnvironmentalError: ctx.inEnvironmentalError,
    }),
  },
  
  // VERIFY → PLAN (build failed due to file lock - don't enter fix mode)

  
  // PLAN → PLAN (build failure received while in plan state - increment counter)
  {
    from: AgentState.PLAN,
    to: AgentState.PLAN,
    event: AgentEvent.BUILD_FAILURE,
    guard: (ctx) => !ctx.inEnvironmentalError,
    description: 'Build failure tracked in plan state',
    action: (ctx) => ({
      buildFailures: ctx.buildFailures + 1,
      inBuildFixCycle: true,
    }),
  },
  
  // PLAN → PLAN (build failure due to file lock - reset environmental flag)
  {
    from: AgentState.PLAN,
    to: AgentState.PLAN,
    event: AgentEvent.BUILD_FAILURE,
    guard: (ctx) => ctx.inEnvironmentalError,
    description: 'Build failure (environmental) - reset flag',
    action: (ctx) => ({
      buildFailures: ctx.buildFailures + 1,
      inEnvironmentalError: false, // Reset for next build attempt
    }),
  },
  
  // VERIFY → PLAN (server failed, go back without fixMode)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.PLAN, 
    event: AgentEvent.SERVER_FAILURE,
    description: 'Server failed, replanning',
    action: (ctx) => ({
      consecutiveEdits: 0,
      inBuildFixCycle: false,
    }),
  },
  
  // VERIFY → PLAN (edit succeeded, continue)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.PLAN, 
    event: AgentEvent.EDIT_SUCCESS,
    description: 'Edit successful, continuing',
    action: (ctx) => ({
      consecutiveEdits: ctx.consecutiveEdits + 1,
      failedEditAttempts: 0,
    }),
  },
  
  // PLAN → PLAN (edit succeeded in plan loop - for consecutive edits tracking)
  { 
    from: AgentState.PLAN, 
    to: AgentState.PLAN, 
    event: AgentEvent.EDIT_SUCCESS,
    description: 'Edit successful in plan state, tracking consecutive edits',
    action: (ctx) => ({
      consecutiveEdits: ctx.consecutiveEdits + 1,
      failedEditAttempts: 0,
    }),
  },
  
  // VERIFY → PLAN (edit failed, retry)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.PLAN, 
    event: AgentEvent.EDIT_FAILURE,
    description: 'Edit failed, retrying',
    action: (ctx) => ({
      failedEditAttempts: ctx.failedEditAttempts + 1,
      consecutiveEdits: 0,
    }),
  },
  
  // VERIFY → PLAN (write succeeded)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.PLAN, 
    event: AgentEvent.WRITE_SUCCESS,
    description: 'Write successful, continuing',
    action: (ctx) => ({
      consecutiveEdits: ctx.consecutiveEdits + 1,
      failedEditAttempts: 0,
    }),
  },

  // VERIFY → ACTION (LLM returned more tool calls after verification)
  {
    from: AgentState.VERIFY,
    to: AgentState.ACTION,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'More tool calls received after verification',
    action: (ctx) => ({
      consecutiveTextOnly: 0,
      consecutiveVerifyTextOnly: 0,
    }),
  },

  // VERIFY → REASONING (LLM analyzing results)
  {
    from: AgentState.VERIFY,
    to: AgentState.REASONING,
    event: AgentEvent.REASONING,
    description: 'Analyzing tool results',
    action: (ctx) => ({
      consecutiveReasoning: 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
      consecutiveVerifyTextOnly: 0,
    }),
  },

  // VERIFY → PLANNING (LLM formulating next plan)
  {
    from: AgentState.VERIFY,
    to: AgentState.PLANNING,
    event: AgentEvent.PLAN_ONLY,
    description: 'Planning next steps after verification',
    action: (ctx) => ({
      consecutivePlanning: 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
      consecutiveVerifyTextOnly: 0,
    }),
  },

  // VERIFY → COMPLETE (LLM provided final answer after verify text-only limit)
  {
    from: AgentState.VERIFY,
    to: AgentState.COMPLETE,
    event: AgentEvent.TEXT_ONLY,
    description: 'Final answer after verification text-only limit reached',
    guard: (ctx) => ctx.consecutiveVerifyTextOnly >= MAX_VERIFY_TEXT_ONLY,
  },

  // VERIFY → VERIFY (text-only during verification, count toward limit)
  {
    from: AgentState.VERIFY,
    to: AgentState.VERIFY,
    event: AgentEvent.TEXT_ONLY,
    description: 'Text-only during verification, counting toward COMPLETE limit',
    guard: (ctx) => ctx.consecutiveVerifyTextOnly < MAX_VERIFY_TEXT_ONLY,
    action: (ctx) => ({
      consecutiveVerifyTextOnly: ctx.consecutiveVerifyTextOnly + 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // PLAN → ACTION (LLM returned tool calls from legacy PLAN state)
  {
    from: AgentState.PLAN,
    to: AgentState.ACTION,
    event: AgentEvent.TOOL_CALLS_RECEIVED,
    description: 'Tool calls received from plan state',
    action: (ctx) => ({
      consecutiveTextOnly: 0,
    }),
  },

  // PLAN → REASONING (LLM analyzing from legacy PLAN state)
  {
    from: AgentState.PLAN,
    to: AgentState.REASONING,
    event: AgentEvent.REASONING,
    description: 'Analyzing from plan state',
    action: (ctx) => ({
      consecutiveReasoning: 1,
      consecutiveTextOnly: ctx.consecutiveTextOnly + 1,
    }),
  },

  // PLAN → COMPLETE (LLM provided final answer from legacy PLAN state)
  {
    from: AgentState.PLAN,
    to: AgentState.COMPLETE,
    event: AgentEvent.TEXT_ONLY,
    description: 'Final answer from plan state',
  },
  
  // PAUSED → EXECUTE (user confirmed)
  { 
    from: AgentState.PAUSED, 
    to: AgentState.EXECUTE, 
    event: AgentEvent.USER_CONFIRMED,
    description: 'User confirmed, proceeding with execution',
  },
  
  // PAUSED → PLAN (user rejected)
  { 
    from: AgentState.PAUSED, 
    to: AgentState.PLAN, 
    event: AgentEvent.USER_REJECTED,
    description: 'User rejected, replanning',
  },
  
  // Any → FAILED (loop detected)
  { 
    from: AgentState.PLAN, 
    to: AgentState.FAILED, 
    event: AgentEvent.LOOP_DETECTED,
    description: 'Loop detected, failing',
  },
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.FAILED, 
    event: AgentEvent.LOOP_DETECTED,
    description: 'Loop detected during execution',
  },
  {
    from: AgentState.PLAN,
    to: AgentState.FAILED,
    event: AgentEvent.SEARCH_LOOP,
    description: 'Search loop detected',
  },
  
  // Any → FAILED (max iterations)
  { 
    from: AgentState.PLAN, 
    to: AgentState.FAILED, 
    event: AgentEvent.MAX_ITERATIONS,
    description: 'Max iterations reached',
  },
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.FAILED, 
    event: AgentEvent.MAX_ITERATIONS,
    description: 'Max iterations during execution',
  },
  { 
    from: AgentState.VERIFY, 
    to: AgentState.FAILED, 
    event: AgentEvent.MAX_ITERATIONS,
    description: 'Max iterations during verification',
  },
  
  // Any → FAILED (max failures)
  { 
    from: AgentState.VERIFY, 
    to: AgentState.FAILED, 
    event: AgentEvent.MAX_FAILURES,
    description: 'Max consecutive failures reached',
  },
  {
    from: AgentState.PLAN,
    to: AgentState.FAILED,
    event: AgentEvent.MAX_FAILURES,
    description: 'Max consecutive failures reached from PLAN',
  },
  
  // Any → FAILED (cancelled)
  { 
    from: AgentState.PLAN, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled',
  },
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during execution',
  },
  { 
    from: AgentState.VERIFY, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during verification',
  },

  // CANCELLED transitions for remaining non-terminal states
  { 
    from: AgentState.INTENT, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during intent classification',
  },
  { 
    from: AgentState.REASONING, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during reasoning',
  },
  { 
    from: AgentState.PLANNING, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during planning',
  },
  { 
    from: AgentState.ACTION, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during action',
  },
  { 
    from: AgentState.CONSTRAINTS, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during constraints validation',
  },
  { 
    from: AgentState.SEQUENCE, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during sequence optimization',
  },
  { 
    from: AgentState.BELIEF_REVISION, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled during belief revision',
  },
  { 
    from: AgentState.PAUSED, 
    to: AgentState.FAILED, 
    event: AgentEvent.CANCELLED,
    description: 'User cancelled while paused',
  },

  // EXPLORING → FAILED (timeout)
  { 
    from: AgentState.EXPLORING, 
    to: AgentState.FAILED, 
    event: AgentEvent.TIMEOUT,
    description: 'Exploration timeout',
  },

  // Any → FAILED (timeout)
  { 
    from: AgentState.EXECUTE, 
    to: AgentState.FAILED, 
    event: AgentEvent.TIMEOUT,
    description: 'Tool execution timeout',
  },
  
  // FAILED → IDLE (retry)
  { 
    from: AgentState.FAILED, 
    to: AgentState.IDLE, 
    event: AgentEvent.RETRY,
    description: 'Retrying from failure',
    action: (ctx) => createInitialContext(),
  },
];

/**
 * AgentStateMachine - Manages state transitions and context
 * 
 * Provides comprehensive flow control for LLM task lifecycle:
 *   1. INTENT: Classify user input, determine task type
 *   2. PLAN: LLM formulates tool calls
 *   3. CONSTRAINTS: Validate safety, resource limits, policies
 *   4. SEQUENCE: Optimize tool execution order
 *   5. EXECUTE: Run tools with monitoring
 *   6. VERIFY: Check results, determine next state
 */
export class AgentStateMachine {
  private _state: AgentState = AgentState.IDLE;
  private _context: StateContext;
  private _history: Array<{ 
    from: AgentState; 
    to: AgentState; 
    event: AgentEvent; 
    timestamp: number;
    description?: string;
  }> = [];

  // ---- Layer C: generic budget policies (optional, provider-agnostic) ----
  // Reads ONLY Layer-B ProviderProfile data; never branches on provider name.
  private _tokenBudget?: TokenBudgetPolicy;
  private _costCap?: CostCapPolicy;
  private _rateLimit?: RateLimitPolicy;
  private _spentUsd = 0;

  constructor() {
    // Validate transition table once at startup – catches typos early.
    this._validateTransitions();
    this._context = createInitialContext();
  }
  
  /** Validate the static TRANSITIONS array against a minimal schema. */
  private _validateTransitions() {
    const validStates = Object.values(AgentState);
    const validEvents = Object.values(AgentEvent);
    // Allow multiple transitions for the same (from, event) pair if they are guarded.
    // Only unguarded duplicates are ambiguous and should be rejected.
    const unguardedCounts = new Map<string, number>();
    for (const t of TRANSITIONS) {
      // Ensure from/to are valid enum values
      if (!validStates.includes(t.from) || !validStates.includes(t.to)) {
        throw new Error(`Invalid state in transition: ${t.from} → ${t.to}`);
      }
      // Ensure event is a valid enum value
      if (!validEvents.includes(t.event)) {
        throw new Error(`Invalid event in transition from ${t.from}: ${t.event}`);
      }
      // Track unguarded transitions for duplicate detection
      if (!t.guard) {
        const key = `${t.from}::${t.event}`;
        const count = unguardedCounts.get(key) ?? 0;
        if (count > 0) {
          throw new Error(`Duplicate transition for ${t.from} + ${t.event}`);
        }
        unguardedCounts.set(key, count + 1);
      }
    }
    // Ensure every state (except terminal) has at least one outgoing transition
    const nonTerminal = validStates.filter(s => s !== AgentState.COMPLETE && s !== AgentState.FAILED);
    for (const s of nonTerminal) {
      const has = TRANSITIONS.some(tr => tr.from === s);
      if (!has) {
        console.warn(`[StateMachine] Warning: state ${s} has no outgoing transitions`);
      }
    }

    // Shadow check: detect guarded transitions that can never fire because
    // an unguarded transition for the same (from, event) appears earlier.
    for (const t of TRANSITIONS) {
      if (!t.guard) continue;
      const earlierUnguarded = TRANSITIONS.find(
        tr => tr.from === t.from && tr.event === t.event && !tr.guard
      );
      if (earlierUnguarded) {
        console.warn(
          `[StateMachine] Shadowed transition: ${t.from} ──${t.event}──→ ${t.to} ` +
          `(guarded, but unguarded ${t.from} ──${t.event}──→ ${earlierUnguarded.to} appears first)`
        );
      }
    }

    // Global-event coverage check: ensure every non-terminal state handles CANCELLED.
    // TIMEOUT is required for long-running states (EXPLORING, EXECUTE).
    const globalEvents = [AgentEvent.CANCELLED];
    const timeoutRequiredStates = [AgentState.EXPLORING, AgentState.EXECUTE];
    for (const s of nonTerminal) {
      for (const e of globalEvents) {
        const has = TRANSITIONS.some(tr => tr.from === s && tr.event === e);
        if (!has) {
          console.warn(`[StateMachine] Warning: state ${s} missing global event ${e}`);
        }
      }
      if (timeoutRequiredStates.includes(s)) {
        const hasTimeout = TRANSITIONS.some(tr => tr.from === s && tr.event === AgentEvent.TIMEOUT);
        if (!hasTimeout) {
          console.warn(`[StateMachine] Warning: state ${s} missing TIMEOUT transition`);
        }
      }
    }
  }
  
  get state(): AgentState { return this._state; }
  get context(): StateContext { return { ...this._context }; }
  get history(): ReadonlyArray<{ 
    from: AgentState; 
    to: AgentState; 
    event: AgentEvent; 
    timestamp: number;
    description?: string;
  }> {
    return this._history;
  }
  
  /** Reset to initial state */
  reset(): void {
    this._state = AgentState.IDLE;
    this._context = createInitialContext();
    this._history = [];
    this._spentUsd = 0;
  }

  /**
   * Restore state machine phase + context from a previously saved session,
   * so a resumed conversation continues where it left off (e.g. EXPLORING)
   * instead of restarting as IDLE/default with fresh counters.
   */
  restoreState(state: AgentState, context: Partial<StateContext>): void {
    this._state = state;
    if (context) {
      this._context = { ...this._context, ...context };
    }
  }

  /**
   * Attach generic budget policies for a provider profile.
   * Provider-agnostic: CostCapPolicy self-disables for free providers.
   */
  attachBudgetPolicies(profile: ProviderProfile, budgetUsd: number): void {
    this._tokenBudget = new TokenBudgetPolicy(profile);
    this._costCap = new CostCapPolicy(budgetUsd, profile);
    this._rateLimit = new RateLimitPolicy(30);
  }

  /**
   * Gate a request against the provider's RPM ceiling.
   * Returns true when the request may be issued now; when false, `msUntilAllowed`
   * tells the caller how long to wait before retrying.
   */
  tryAcquireRateLimit(now: number = Date.now()): { allowed: boolean; msUntilAllowed: number } {
    if (!this._rateLimit) return { allowed: true, msUntilAllowed: 0 };
    const allowed = this._rateLimit.allowRequest(now);
    return { allowed, msUntilAllowed: allowed ? 0 : this._rateLimit.msUntilAllowed(now) };
  }

  /**
   * Record a usage sample from an LLM response and evaluate budget guards.
   * Returns halt/compact signals for the caller to act on.
   */
  recordUsage(sample: UsageSample): { spentUsd: number; shouldCompact: boolean; shouldHalt: boolean } {
    if (this._costCap) {
      this._spentUsd += this._costCap.estimateCost(sample);
    }
    const totalTokens = sample.promptTokens + sample.completionTokens;
    const shouldCompact = this._tokenBudget ? this._tokenBudget.shouldCompact(totalTokens) : false;
    const shouldHalt = this._costCap ? this._costCap.shouldHalt(this._spentUsd) : false;
    return { spentUsd: this._spentUsd, shouldCompact, shouldHalt };
  }

  /** Accumulated USD spend for this machine's lifetime. */
  get spentUsd(): number { return this._spentUsd; }
  
/** Send an event to the state machine */
  dispatch(
    event: AgentEvent, 
    contextUpdates?: Partial<StateContext>
  ): { state: AgentState; context: StateContext; transition?: StateTransition } {
    // Apply context updates before guard evaluation so guards can see
    // the intentType and other context fields being set.
    if (contextUpdates) {
      this._context = { ...this._context, ...contextUpdates };
    }
    
    // Find matching transitions
    const transitions = TRANSITIONS.filter(t => t.from === this._state && t.event === event);
    
    if (transitions.length === 0) {
      // No valid transition - stay in current state
      console.log(`[StateMachine] No transition from ${this._state} on ${event}`);
      return { state: this._state, context: this._context };
    }
    
    // Try each transition (first matching guard wins)
    for (const transition of transitions) {
      // Check guard
      if (transition.guard && !transition.guard(this._context)) {
        continue;
      }
      
      // Apply action
      if (transition.action) {
        const updates = transition.action(this._context);
        this._context = { ...this._context, ...updates };
      }
      
      // Record transition
      this._history.push({
        from: this._state,
        to: transition.to,
        event,
        timestamp: Date.now(),
        description: transition.description,
      });
      
      // Update state
      const previousState = this._state;
      this._state = transition.to;
      
      console.log(`[StateMachine] ${previousState} ──${event}──→ ${this._state}${transition.description ? ` (${transition.description})` : ''}`);
      
      return { state: this._state, context: this._context, transition };
    }
    
    // No transition matched (guard failed)
    console.log(`[StateMachine] No matching transition from ${this._state} on ${event} (guard failed)`);
    return { state: this._state, context: this._context };
  }
  
  /** Convenience: check if in a specific state */
  is(state: AgentState): boolean {
    return this._state === state;
  }
  
  /** Convenience: check if in any of the given states */
  isAny(...states: AgentState[]): boolean {
    return states.includes(this._state);
  }
  
  /** Convenience: check if terminal state */
  isTerminal(): boolean {
    return this._state === AgentState.COMPLETE || this._state === AgentState.FAILED;
  }
  
  /** Get the number of transitions to a specific state */
  countTransitionsTo(state: AgentState): number {
    return this._history.filter(h => h.to === state).length;
  }
  
  /** Get the last event that caused a transition */
  get lastEvent(): AgentEvent | null {
    if (this._history.length === 0) return null;
    return this._history[this._history.length - 1].event;
  }
  
  /** Get the last N state transitions */
  getLastTransitions(n: number): Array<{ from: AgentState; to: AgentState; event: AgentEvent; timestamp: number }> {
    return this._history.slice(-n);
  }
  
  /** Update context directly (for external state changes) */
  updateContext(updates: Partial<StateContext>): void {
    this._context = { ...this._context, ...updates };
  }
  
  /** Increment iteration counter */
  incrementIteration(): void {
    this._context.iteration++;
  }
  
  /** Classify user intent from input */
  classifyIntent(userInput: string): string {
    const input = userInput.toLowerCase();
    if (/\b(refactor|rename|extract|move)\b/i.test(input)) return 'refactor';
    if (/\b(debug|fix|bug|error|crash|fail)\b/i.test(input)) return 'debug';
    if (/\b(explain|what|how|explore|find|show)\b/i.test(input)) return 'explore';
    // Check for test intent BEFORE create (since "write tests" contains "write")
    if (/\b(test|tests|testing|spec|unit|integration)\b/i.test(input)) return 'test';
    if (/\b(write|create|add|implement|build|generate)\b/i.test(input)) return 'create';
    if (/\b(run|start|serve|launch)\b/i.test(input)) return 'run';
    return 'default';
  }
  
  /** Determine event from LLM response */
  classifyLLMResponse(
    text: string,
    hasToolCalls: boolean,
    context: StateContext
  ): AgentEvent {
    if (hasToolCalls) {
      return AgentEvent.TOOL_CALLS_RECEIVED;
    }
    
    const trimmed = text.trim();
    if (!trimmed) {
      return AgentEvent.TEXT_ONLY;
    }

    // COMPLETION DETECTION: Check for explicit completion language BEFORE other classification.
    // This prevents summaries from being misclassified as reasoning (they're often >200 chars).
    // The caller is responsible for verifying sufficient work was done before treating as complete.
    const isCompletion = /^(in summary|to summarize|## summary|### summary|## conclusion|### conclusion)/im.test(trimmed) ||
      /^(final answer|here is (my |the )?(analysis|summary|report|answer))/im.test(trimmed) ||
      /^i have (updated|modified|applied|edited|created|saved|completed)/im.test(trimmed) ||
      /\b(the task is (complete|done|finished)|task complete)/i.test(trimmed) ||
      /\b(my analysis is (complete|done|finished)|analysis complete)/i.test(trimmed);

    if (isCompletion) {
      return AgentEvent.TEXT_ONLY; // → COMPLETE in most states
    }

    // Check for analysis/reasoning (exploring problem)
    // Fixed: removed the bare length>200 heuristic — it caught completion summaries as reasoning.
    // Now requires explicit reasoning language OR very long text (>500 chars) with no completion markers.
    const hasReasoningLanguage = /\b(analysis|analyze|examining|checking|looking at|investigating|understanding|let me|first,? i|i need to|i should)\b/i.test(trimmed);
    // A response ending with a question mark is addressed TO the user (a request for
    // clarification/confirmation), not internal reasoning. Exclude it here so the loop
    // yields to the user instead of mis-classifying it as REASONING and continuing.
    const isQuestionToUser = detectUserDirectedQuestion(trimmed);

    // USER-YIELD GATE: a response addressed to the user (question / hand-off) must
    // STOP the loop and wait for input. Return TEXT_ONLY (-> COMPLETE) so the
    // caller yields instead of auto-nudging the model forward. Must come before
    // the reasoning fallthrough below.
    if (isQuestionToUser) {
      return AgentEvent.TEXT_ONLY;
    }

    const isReasoning = hasReasoningLanguage && trimmed.length > 100 && !isQuestionToUser;

    // FORCE OVERRIDE: If we've already had 2 reasoning turns, force transition to PLANNING
    // regardless of whether the text matches reasoning language patterns.
    // Previously required isReasoning to be true, which let short/non-reasoning text
    // fall through to TEXT_ONLY — and with no REASONING+TEXT_ONLY transition, the agent
    // looped forever with frozen counters.
    if (context.consecutiveReasoning >= 2 && !isQuestionToUser) {
      return AgentEvent.PLAN_ONLY;
    }

    if (isReasoning) {
      return AgentEvent.REASONING;
    }

    // Check for plan-only (describing intent without calling tools)
    const isPlanOnly = trimmed.length < 300 && (
      /^(I will|I'll|Let me|First,? I)/i.test(trimmed) ||
      trimmed.toLowerCase().includes('calling ') ||
      trimmed.toLowerCase().includes('going to') ||
      trimmed.toLowerCase().includes('i need to') ||
      trimmed.toLowerCase().includes('i should') ||
      trimmed.toLowerCase().includes('plan')
    );

    // FORCE OVERRIDE: If we've already had 1 planning turn, force ACTION
    if (context.consecutivePlanning >= 1 && isPlanOnly) {
      return AgentEvent.TEXT_ONLY; // → triggers ACTION state's tool requirement
    }
    
    if (isPlanOnly) {
      return AgentEvent.PLAN_ONLY;
    }
    
    // Natural text response (answer)
    return AgentEvent.TEXT_ONLY;
  }
  
  /** Determine event from tool execution result */
  classifyToolResult(
    toolName: string,
    result: string,
    error: string | undefined
  ): { event: AgentEvent; contextUpdates?: Partial<StateContext> } {
    
    // Build commands
    if (toolName === 'run_build' || (toolName === 'run_terminal' && result.includes('BUILD'))) {
      // Check for file lock errors FIRST (environmental issue, not code error)
      const isFileLockError = result.includes('Unable to delete') || 
                              result.includes('file has open') || 
                              result.includes('files has open') || 
                              result.includes('Access is denied') || 
                              result.includes('used by another process');
      
      if (isFileLockError) {
        return { 
          event: AgentEvent.BUILD_FAILURE,
          contextUpdates: {
            inEnvironmentalError: true,
            lastBuildErrors: 'FILE_LOCKED: A running process is holding build files. Kill the server first before fixing code.',
            inBuildFixCycle: false // Don't enter code fix mode - this is an environmental issue
          }
        };
      }
      
      if (result.includes('✅') || result.includes('BUILD SUCCESSFUL')) {
        return { event: AgentEvent.BUILD_SUCCESS, contextUpdates: { inEnvironmentalError: false } };
      }
      if (result.includes('❌') || result.includes('BUILD FAILED')) {
        return { 
          event: AgentEvent.BUILD_FAILURE,
          contextUpdates: { inEnvironmentalError: false }
        };
      }
    }
    
    // Server commands
    if (toolName === 'run_terminal' && (result.includes('server') || result.includes('Server'))) {
      if (result.includes('❌') || result.includes('BUILD FAILED') || result.includes('FAILED')) {
        return { event: AgentEvent.SERVER_FAILURE };
      }
      if (result.includes('running') || result.includes('started')) {
        return { event: AgentEvent.SERVER_STARTED };
      }
    }
    
    // Edit commands
    if (toolName === 'apply_edits' || toolName === 'write_file') {
      if (result.includes('✅') || result.includes('Successfully') || result.includes('Applied')) {
        return { event: toolName === 'write_file' ? AgentEvent.WRITE_SUCCESS : AgentEvent.EDIT_SUCCESS };
      }
      if (result.includes('❌') || result.includes('failed') || error) {
        return { event: toolName === 'write_file' ? AgentEvent.WRITE_FAILURE : AgentEvent.EDIT_FAILURE };
      }
    }
    
    // Default: tools executed, go to verify
    return { event: AgentEvent.TOOLS_EXECUTED };
  }
  
  /** Validate tool calls against constraints */
  validateConstraints(
    toolCalls: Array<{ toolName: string; args: Record<string, any> }>
  ): { passed: boolean; violations: string[]; warnings: string[]; safetyFlags: StateContext['safetyFlags'] } {
    return validateConstraints(toolCalls, this._context);
  }
  
  /** Optimize tool execution sequence */
  optimizeSequence(
    toolCalls: Array<{ toolName: string; args: Record<string, any>; toolCallId: string }>
  ): Array<{ toolName: string; args: Record<string, any>; toolCallId: string; dependencies?: string[] }> {
    return optimizeSequence(toolCalls);
  }
  
  /** Check if we should force build verification */
  shouldForceBuild(): boolean {
    return this._context.consecutiveEdits >= 2 && !this._context.inBuildFixCycle;
  }
  
  /** Check if we're in a plan loop that needs intervention */
  isPlanLoopStuck(): boolean {
    return this._context.inPlanLoop && this._context.consecutivePlans >= 3;
  }
  
  /** Check if we're in a build-fix cycle that needs intervention */
  isBuildFixCycleStuck(): boolean {
    return this._context.inBuildFixCycle && this._context.buildFailures >= 3;
  }
  
  /** Check if edit failures are excessive */
  isEditFailureStuck(): boolean {
    return this._context.failedEditAttempts >= 3;
  }
  
  /** Check if search is looping */
  isSearchLooping(pattern: string): boolean {
    return this._context.lastSearchPattern === pattern && this._context.lastSearchFiles.length > 0;
  }
  
  /** Get the tool filter mode based on state */
  getToolFilter(): 'all' | 'fix_only' | 'read_only' | 'action_only' {
    // EXPLORING: offer all tools; enforcement happens at dispatch via the allowlist.
    // This prevents XML tool-call fallbacks and ensures the EXPLORING → REASONING
    // escalation can fire when the model actually calls a mutating tool.
    if (this._state === AgentState.EXPLORING) {
      return 'all';
    }
    if (this._state === AgentState.COMPLETE || this._state === AgentState.FAILED) {
      // When force action mode is active, COMPLETE is not terminal: offer action tools
      if (this._context.forceActionMode) {
        return 'action_only';
      }
      // For exploration/analysis tasks, keep all tools available - don't
      // restrict to read_only just because we've completed exploration.
      // The model should be able to summarize findings or take action.
      const taskType = this._context.intentType;
      const isExplorationTask = taskType === 'explore' || taskType === 'default';
      if (isExplorationTask) {
        return 'all';
      }
      return 'read_only';
    }
    if (this._context.inPlanLoop && this._context.consecutivePlans >= 2) {
      return 'fix_only'; // Only editing tools when stuck in plan loop
    }
    return 'all';
  }
  
  /** Record tool call for history and loop detection */
  recordToolCall(toolName: string, args: Record<string, any>, result?: string, error?: string, durationMs?: number): void {
    const record: ToolCallRecord = {
      toolName,
      args,
      result,
      error,
      durationMs,
      iteration: this._context.iteration,
      sequenceIndex: this._context.toolCallHistory.length,
    };
    
    this._context.toolCallHistory.push(record);
    
    // Update metrics
    this._context.metrics.totalToolCalls++;
    if (error) {
      this._context.metrics.failedToolCalls++;
    } else {
      this._context.metrics.successfulToolCalls++;
      
      // Track last successful mutation for loop detection window
      if (!isExplorationToolCall(toolName, args)) {
        this._context.lastSuccessfulMutationIteration = this._context.iteration;
      }
    }
    
    // Recalculate average duration
    const totalDuration = this._context.toolCallHistory
      .filter(t => t.durationMs !== undefined)
      .reduce((sum, t) => sum + (t.durationMs || 0), 0);
    const countWithDuration = this._context.toolCallHistory.filter(t => t.durationMs !== undefined).length;
    this._context.metrics.averageToolDurationMs = countWithDuration > 0 ? totalDuration / countWithDuration : 0;
  }
  
  /** Check for tool call loops */
  detectLoop(toolName: string, args: Record<string, any>, iteration: number): boolean {
    // EXCLUDE polling/status-checking tools from loop detection
    // These are legitimate repeated calls while waiting for state changes
    const pollingTools = [
      'terminal_status',
      'get_terminal_output',
      'run_build',
      'get_build_status',
      'check_server',
      'get_server_status',
      // Git tools: calling git_diff/git_status repeatedly to check workspace
      // state after edits is a normal workflow, not a loop.
      'git_diff',
      'git_status',
      'git_log',
      'git_branch',
    ];

    const normalizedToolName = toolName.toLowerCase().replace(/[_-]/g, '');
    if (pollingTools.some(t => t.toLowerCase().replace(/[_-]/g, '') === normalizedToolName)) {
      return false; // Don't flag polling as loops
    }

    // SPECIAL HANDLING for run_terminal:
    // Instead of excluding entirely, detect when the SAME command is repeated.
    // Different commands in sequence (e.g. cat file1, then cat file2) are normal workflow.
    if (normalizedToolName === 'runterminal') {
      const command = args?.command;
      if (!command) {
        return false; // No command to check
      }
      // If this is a different command, update tracking and allow
      if (this._context.lastRunTerminalCommand !== command) {
        this._context.lastRunTerminalCommand = command;
        return false;
      }
      // Same command repeated - fall through to standard loop detection
    }

    const argsSignature = JSON.stringify(args);

    // For tools with no args (empty object), don't count as a loop until
    // the 5th repetition. Empty args means the tool has no configurable
    // parameters — calling it multiple times is often legitimate.
    const isEmptyArgs = argsSignature === '{}';
    const loopThreshold = isEmptyArgs ? 5 : 3; // 3 failures of same (tool, args) pattern
    
    // Ignore history older than the last successful mutation
    const mutationWindow = this._context.lastSuccessfulMutationIteration || 0;
    const loopWindow = Math.max(iteration - 8, mutationWindow);

    // Count ALL occurrences of this (tool, args) pattern within the sliding window,
    // not just consecutive ones. The model alternates between list_directory,
    // list_directory(recursive), get_file_context, and read_file — so consecutive
    // identical calls never triggers, but repeated (tool, args) pairs do.
    let count = 0;
    for (let i = this._context.toolCallHistory.length - 1; i >= 0; i--) {
      const h = this._context.toolCallHistory[i];
      if (typeof h.iteration === 'number' && h.iteration < loopWindow) break;
      const toolNameMatch = h.toolName.toLowerCase().replace(/[_-]/g, '') === normalizedToolName;
      const argsMatch = JSON.stringify(h.args) === argsSignature;
      if (toolNameMatch && argsMatch) { count++; }
    }

    // Loop when threshold+ matching calls appear within the window
    return count >= loopThreshold;
  }
  
  /** Check for repeated error classes that indicate a stuck loop */
  detectRepeatedErrorClass(iteration: number): boolean {
    const loopWindow = iteration - 8; // last 8 iterations
    // Group tool call history entries with errors by error class (first part of error message)
    const errorClassCounts = new Map<string, number>();
    for (let i = this._context.toolCallHistory.length - 1; i >= 0; i--) {
      const h = this._context.toolCallHistory[i];
      if (typeof h.iteration === 'number' && h.iteration < loopWindow) break;
      if (!h.error) continue;
      // Extract error class from error message (e.g., "READ LIMIT: ...", "Empty result from tool ...")
      const errorClass = h.error.split(':')[0].trim();
      errorClassCounts.set(errorClass, (errorClassCounts.get(errorClass) || 0) + 1);
    }
    // If any error class has 3+ occurrences in the window, we're stuck
    for (const [className, count] of errorClassCounts) {
      if (count >= 3) {
        return true;
      }
    }
    return false;
  }

  /** Get state diagram as text */
  getStateDiagram(): string {
    return `
Agent State Machine Flow (Active):

IDLE ──USER_INPUT──→ INTENT ──INTENT_CLASSIFIED──→ REASONING
                                                         │
                                                         ├──TOOL_CALLS_RECEIVED──→ ACTION ──TOOLS_EXECUTED──→ VERIFY
                                                         │                           │                      │
                                                         │                           │                      ├──BUILD_SUCCESS──→ BELIEF_REVISION
                                                         │                           │                      ├──BUILD_FAILURE──→ PLANNING
                                                         │                           │                      ├──SERVER_STARTED──→ BELIEF_REVISION
                                                         │                           │                      ├──SERVER_FAILURE──→ PLANNING
                                                         │                           │                      ├──EDIT_SUCCESS──→ PLANNING
                                                         │                           │                      └──EDIT_FAILURE──→ PLANNING
                                                         ├──PLAN_ONLY──→ PLANNING ──→ ACTION
                                                         │                      (stuck → FAILED)
                                                         ├──TEXT_ONLY──→ COMPLETE (natural answer)
                                                         └──REASONING──→ REASONING (self-loop, max 2)

BELIEF_REVISION ──TEXT_ONLY (FINAL ANSWER)──→ COMPLETE
               │
               ├──TEXT_ONLY (no marker, forceAction)──→ BELIEF_REVISION (self-loop)
               ├──TEXT_ONLY (no marker, !forceAction)──→ COMPLETE
               └──TOOL_CALLS_RECEIVED──→ ACTION

Legacy Flow (deprecated):
IDLE ──USER_INPUT──→ INTENT ──INTENT_CLASSIFIED──→ PLAN
                                               │
                                               ├──TOOL_CALLS──→ CONSTRAINTS ──VALIDATED──→ SEQUENCE ──READY──→ EXECUTE ──TOOLS_EXECUTED──→ VERIFY
                                               │                                            │                                              │
                                               ├──TEXT_ONLY──→ COMPLETE                     ├──INVALID──→ PLAN                               ├──BUILD_SUCCESS──→ COMPLETE
                                               │                                                                                             ├──BUILD_FAILURE──→ PLAN
                                               └──PLAN_ONLY──→ PLAN                                                                                          ├──SERVER_FAILURE──→ PLAN
                                                                                                                                                             ├──EDIT_SUCCESS──→ PLAN
                                                                                                                                                             └──EDIT_FAILURE──→ PLAN
    `;
  }
}
