/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentBridge - Bridge between VSCode extension and agent core
 * 
 * Integrated with AgentStateMachine for comprehensive flow control:
 *   Intent → Plan → Constraints → Sequence → Execute → Verify → Output
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {CLI, LLMChunk, LLMMessage, LLMResponse, LLMTool, LLMToolCall} from '../cliIntegration';
import {getProviderCapabilities} from '../types/provider-types';
import {ProviderRateLimiter} from './rateLimiter/ProviderRateLimiter';
import {TerminalManager} from './TerminalManager';
import {AgentSettingsManager} from './AgentSettings';
import {
  ACTION_TOOLS,
  AgentEvent,
  AgentState,
  AgentStateMachine,
  EXPLORATION_TOOLS,
  isExplorationToolCall,
  MAX_ACTION_VIOLATIONS,
  MAX_ACTION_TEXT_ONLY,
  MAX_EXPLORATION_TURNS,
  MAX_CONSECUTIVE_TEXT_ONLY,
  StateContext,
} from './AgentStateMachine';
import {
  buildTools,
  CustomToolPluginLoader,
  DomainDetector,
  DomainResolution,
  editTools,
  fileTools,
  gitTools,
  ModuleDomain,
  terminalTools,
  ToolConfigLoader,
  ToolRegistry,
  ToolResult,
  VslfcLayer,
  webSearchTools
} from './tools';
import {AgentSessionState, ChatMessage} from './ConversationHistoryManager';
import {createSessionManager, resolveProviderBaseUrl, SessionManager} from './SessionManager';
import {ToolResultCompressor} from './ToolResultCompressor';
import {BeliefTracker} from './BeliefTracker';
import {Diagnostics} from './AgentBridge.Diagnostics';
import {LLMAdapter} from './AgentBridge.LLMAdapter';
import {SearchCache} from './SearchCache';
import {ContextMeter} from './ContextMeter';
import {detectUserDirectedQuestion, isNarrationOfIntent} from './UserYieldDetector';
import {SessionManagerBridge} from './AgentBridge.SessionManagerBridge';
import {canonicalizeApplyEditsArgs} from './toolGuard';
import {ToolPipeline} from './AgentBridge.ToolPipeline';
import {CommandExecutor} from './AgentBridge.CommandExecutor';
import {LegacyTools} from './AgentBridge.LegacyTools';
import {ProviderRulesResolver} from './settings/resolver/ProviderRulesResolver';
import {ProviderPromptBuilder} from '../providers/ProviderPromptBuilder';
import {ProviderPromptConfigLoader} from '../providers/ProviderPromptConfigLoader';
import {getProviderProfile, getSearchExecutor, getToolingChannel, getExperimentalSupportedTools, PROVIDER_PROFILES, type ProviderId} from '../providers/ProviderProfile';
import {isWebSearchUsableForProvider} from '../providers/ToolRequestComposer';
import {getProjectContextBlock} from '../providers/ProjectContextProvider';

/**
 * Race a promise against a timeout. Rejects with a labelled Error if `ms` elapses first.
 * Used to surface silent hangs in session/proxy calls instead of freezing the agent loop.
 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout after ${ms}ms in ${label}`)),
      ms,
    );
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export interface ContextProfile {
  eager: { currentFile?: boolean; projectMetadata?: boolean; gitStatus?: boolean; gitDiff?: boolean; relatedFiles?: boolean; directoryStructure?: boolean };
  lazy: { discovery?: boolean; fullContext?: boolean; contractValidation?: boolean };
}

export interface TaskContextProfile {
  eager?: Partial<ContextProfile['eager']>;
  lazy?: Partial<ContextProfile['lazy']>;
}

export interface VslfcContext {
  layer: string;
  currentFile?: { path: string; symbols: string; relatedFiles?: string[] };
  project?: { moduleCount: number; architecturePattern?: string; directoryStructure?: string };
  git?: { status?: string; diff?: string };
}

export interface AgentConfig {
  key: string;
  agentType: string;
  version: string;
  isActive: boolean;
  systemPromptTemplate: string;
  templateVariables: Record<string, string>;
  ruleSetKeys?: string[];
  parserTemplateName?: string;
  model: { id: string; provider: string; contextLength: number; maxOutputTokens: number; temperature: number; topP: number; thinkingEnabled: boolean; thinkingSupported: boolean; thinkingExplicit?: boolean; searchEnabled: boolean; searchExplicit?: boolean; reasoningEffort?: string; reasoningEffortExplicit?: boolean; vision?: boolean; visionExplicit?: boolean; temperatureExplicit?: boolean; contextLengthExplicit?: boolean; maxOutputTokensExplicit?: boolean; topPExplicit?: boolean; experimentalToolsEnabled?: boolean };
  llm: { timeoutSeconds: number; modificationTimeoutSeconds: number; finalTurnBonusSeconds: number; maxRetries: number; retryBackoffMs: number[] };
  formattingRules: { rules: string; brief: string; reasoningHeader: string; toolCallHeader: string; eosMarker: string };
  iterationSettings: { maxIterations: number; maxConsecutiveToolCalls: number; enableKickstart: boolean; kickstartMinInvalidOutputs: number };
  toolSelection: { requiredToolsForModification: string[]; defaultRelevanceThreshold: number; maxToolsPerTask: number; toolTimeoutSeconds: number };
  safety: { modificationKeywords: string[]; listingKeywords: string[]; listingModificationExclusions: string[]; blockGeneratedPaths: string[]; allowNewFileCreationPatterns: string[] };
  parsing: { enabledParsers: string[]; headerPattern: string; toolCallPattern: string; malformedPattern: string; maxResponseSize: number; maxProseChars: number };
  repairStrategies: any[];
  discovery: { maxSearchTerms: number; maxCandidates: number; frameworkProfiles: Record<string, any> };
  execution: { enableBuildVerification: boolean; buildCommand: string; buildTimeoutSeconds: number; enableSynthesis: boolean; synthesisOnlyForNonModification: boolean; fileOperations: { mode: string; shell: { executable: string; useNoProfile: boolean; readFileEnabled: boolean; writeFileEnabled: boolean; listDirectoryEnabled: boolean; regexSearchEnabled: boolean } }; longRunningPatterns?: string[] };
  formatting: { chunkSize: number; delayMs: number; maxObservationChars: number };
  streaming: { enabled: boolean; methodCandidates: string[]; fallbackToNonStreaming: boolean; fallbackChunkSize: number; fallbackChunkDelayMs: number; streamChunkTimeoutSeconds: number };
  mcp: { enabled: boolean; injectClusterContext: boolean; directCliEnabled: boolean; allowedToolPrefixes: string[]; strictToolNamePolicy: boolean };
  systemPromptRules?: { rules: string[] };
  context?: { default: ContextProfile; tasks?: Record<string, TaskContextProfile> };
}

export interface ToolCall {
  toolName: string;
  args: Record<string, any>;
  result?: string;
  error?: string;
  durationMs?: number;
  toolCallId?: string;
}

export interface InteractionRecord {
  timestamp: number;
  userInput: string;
  agentResponse: string;
  toolCalls: ToolCall[];
  iterations: number;
  durationMs: number;
}

export interface ProgressEvent {
  type: 'tool_start' | 'tool_complete' | 'iteration_complete' | 'thinking' | 'tool_output' | 'state_change';
  iteration: number;
  toolCall?: ToolCall;
  message?: string;
  partialOutput?: string;
  state?: { from: string; to: string; event: string };
}

export type ProgressCallback = (event: ProgressEvent) => void;
export interface AgentResponse { finalText: string; toolCalls: ToolCall[]; iterations: number; durationMs: number; success: boolean; error?: string; }

export type AgentChunk =
  | { type: 'thinking'; message: string; timestamp: number; iteration?: number }
  | { type: 'reasoning'; reasoning: string; timestamp: number }
  | { type: 'thinkingChunk'; text: string; timestamp: number }
  | { type: 'thinkingComplete'; timestamp: number }
  | { type: 'tool_call_started'; toolName: string; args: Record<string, any>; timestamp: number; synthetic?: boolean }
  | { type: 'tool_call_completed'; toolName: string; args?: Record<string, any>; result: string; error?: string; timestamp: number; durationMs?: number; synthetic?: boolean; sources?: Array<{ title?: string; url?: string; snippet?: string }> }
  | { type: 'text'; text: string; timestamp: number }
  | { type: 'done'; outcome: 'success' | 'error'; timestamp: number; iterations?: number; durationMs?: number; tokenUsage?: { prompt: number; completion: number; total: number }; sources?: Array<{ title?: string; url?: string; snippet?: string }> }
  | { type: 'iteration_complete'; iteration: number; timestamp: number }
  | { type: 'token_usage'; tokenUsage: { prompt: number; completion: number; total: number }; timestamp: number }
  | { type: 'error'; error: string; timestamp: number }
  | { type: 'state_change'; from: string; to: string; event: string; timestamp: number };

interface ToolCallHistory { toolName: string; argsSignature: string; iteration: number; }
interface AgentLoopOptions { streaming: boolean; onProgress?: ProgressCallback; toolCallArgs?: Map<string, Record<string, any>>; }

export class AgentBridge {
  private config: AgentConfig;
  private cli: CLI;
  private terminalManager: TerminalManager;
  private settingsManager: AgentSettingsManager;
  private isInitialized: boolean = false;
  private outputChannel?: vscode.OutputChannel;
  private workspaceRoot: string;
  private extensionRoot: string;
  private currentIteration: number = 1;
  
  // Tool Registry - declarative tool management
  private toolRegistry: ToolRegistry = new ToolRegistry();
  
  // Tool Configuration Loader - YAML-based config
  private toolConfigLoader?: ToolConfigLoader;
  
  // Custom Tool Plugin Loader - JavaScript plugin system
  private pluginLoader?: CustomToolPluginLoader;
  
  // Current VSLFC layer for tool filtering
  private currentLayer?: VslfcLayer;
  
  // STATE MACHINE: Single source of truth for all agent state
  private stateMachine: AgentStateMachine = new AgentStateMachine();
  
  // Auto-read tracking (not part of state machine - it's per-session cache)
  private _autoReadFiles: Set<string> = new Set();
  private _readFileCount: Map<string, number> = new Map();
  private static readonly MAX_READS_PER_FILE = 8; // raised from 3; paired with mtime-reset in ToolPipeline.executeTool (d789449) same file
  
  // Auto-nudge message (generated during tool execution, consumed in next iteration)
  private _autoNudge: string | null = null;
  
  // OPTIMIZATION #3: Track consecutive exploration calls to detect stalling
  private _consecutiveExplorations: number = 0;
  private _explorationCapNudged: boolean = false;
  // Track consecutive iterations where tool batch had ZERO file mutations
  // (all exploration/read-only tools). Forces COMPLETE after threshold to
  // break REASONING→ACTION→CONSTRAINTS→REASONING infinite loops.
  private _consecutiveNonMutationIterations: number = 0;
  // Max consecutive non-mutation iterations before forcing completion
  private static readonly MAX_NON_MUTATION_ITERATIONS = 6;
  // When true, text‑only response after a completion nudge will be forced to COMPLETE
  private _forceCompleteOnNextText: boolean = false;

  // Cached project context block from AGENTS.md / .i2vision/goal.md
  // Loaded once per workspace, reused across all LLM calls in the session
  private _projectContextBlock: string | undefined;
  
  // Token usage tracking for context meter
  private _lastTokenUsage?: { prompt: number; completion: number; total: number };

  // ContextMeter: comprehensive token/session/latency tracking for compaction decisions
  private _contextMeter: ContextMeter = new ContextMeter();
  
  // File snapshots for revert capability
  private _fileSnapshots: Map<string, string> = new Map();
  
  // File read cache to prevent redundant reads within a session
  private _fileReadCache: Map<string, { mtime: number; content: string }> = new Map();
  private static readonly FILE_CACHE_TTL_MS = 60 * 1000; // 1 minute TTL for mtime check


  // Domain detector - architecture-aware domain resolution
  private domainDetector: DomainDetector = new DomainDetector();
  private _domainResolution?: DomainResolution;
  private _suggestedDirectories: string[] = [];
  private _cancellationTokenSource: vscode.CancellationTokenSource | null = null;

  // Session state - persists across agent recreation
  private _sessionState?: AgentSessionState;
  private _searchCache: Map<string, { results: any[], timestamp: number }> = new Map();
  private static readonly SEARCH_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  // Provider-specific session manager (3D LLM proxy, etc.)
  private sessionManager?: SessionManager;

  // Extracted spoke modules
  private diag!: Diagnostics;
  private llmAdapter!: LLMAdapter;
  private searchPatternCache!: SearchCache;
  private sessionBridge!: SessionManagerBridge;
  private toolPipeline!: ToolPipeline;
  private commandExecutor!: CommandExecutor;
  private legacyTools!: LegacyTools;

  // Tool result compressor for large outputs
  private toolCompressor: ToolResultCompressor = new ToolResultCompressor();
  
  // Belief tracker for maintaining structured knowledge and detecting contradictions
  private beliefTracker: BeliefTracker = new BeliefTracker();
  
  // Cached plan.md content for belief revision
  private _cachedPlanContent: string | null = null;

  // Rules resolver for dynamic system prompt composition
  private rulesResolver!: ProviderRulesResolver;
  private configLoader: ProviderPromptConfigLoader;
  private cachedSystemPrompt: string | undefined;
  private disposables: vscode.Disposable[] = [];

  // Legacy state tracking (migrated to state machine context)
  private _forceActionMode: boolean = false;
  private _lastSearchFiles: string[] = [];
  private _lastSearchIteration: number = 0;
  
  /** Set force action mode — updates both bridge flag and state machine context */
  private _setForceActionMode(v: boolean): void {
    this._forceActionMode = v;
    this.stateMachine.updateContext({ forceActionMode: v });
  }
  
  // Strategy rotation for repeated failures
  private _triedStrategies: Set<string> = new Set();
  private _strategyRotationCount: number = 0;

  // DeepSeek misbehavior detection (text responses that look like tool calls)
  private _consecutiveTextResponsesWithoutToolCalls: number = 0;
  
  // Track consecutive empty responses (proxy parse failures) to bound retry loop
  private _consecutiveEmptyResponses: number = 0;
  /** consecutive all-malformed (missing-required-args) tool batches
   *  diverted to a corrective nudge instead of blocked executions. */
  private _consecutiveMalformedBatches: number = 0;
  /** one-shot narration recovery latch (reset on any real tool call). */
  private _narrationRecoveryTried: boolean = false;
  /** force the next loop iteration onto the non-streaming path once. */
  private _forceNonStreamingNext: boolean = false;
  private static readonly MAX_CONSECUTIVE_EMPTY_RESPONSES = 5;
  
  // Flag set by withStreamTimeout when a stream times out (used for non-streaming fallback)
  private _streamJustTimedOut: boolean = false;
  
  // Track consecutive empty responses from non-streaming fallback after stream timeout.
  // If non-streaming keeps returning empty, skip the fallback and let the next
  // iteration try streaming fresh (avoids stream-timeout → non-streaming-empty loop).
  private _nonStreamingEmptyCount: number = 0;
  private static readonly MAX_NON_STREAMING_EMPTY = 2;
  
  // Nudge escalation tracker — records how many times each nudge type was sent
  private _nudgeTypeCounts: Map<string, number> = new Map();
  
  // ACTION mode protocol violation tracking — now managed by state machine context
  // (consecutiveActionViolations). This counter is removed; use stateMachine.context.consecutiveActionViolations.
  
  // Text-only tracking — now managed by state machine context (consecutiveTextOnly).
  // This counter is removed; use stateMachine.context.consecutiveTextOnly.
  
  // Store original user input for misbehavior rebuild (don't use auto-generated tool-result messages)
  private _lastUserInput: string = '';
  // The substantive task for the current turn (first user message that carried
  // real instructions). Follow-up pings like "go on" are skipped so a session
  // rebuild never degrades the task into a two-word prompt.
  private _sessionTask: string = '';

  /** True when the input carries an actual instruction (not a bare "go on"/"continue"). */
  private static isFollowUpPing(input: string): boolean {
    const t = (input || '').trim().toLowerCase().replace(/[.!?…]+$/, '');
    if (t.length === 0) return true;
    return /^(go on|go ahead|continue|keep going|proceed|next|дальше|продолжай(те)?|давай|ок|ok|okay|yes|так)$/.test(t);
  }

  /**
   * Turn a saved chat history into the messages a continuation call carries.
   *
   * Every assistant reply stays next to the question it answered; only an
   * assistant message with no text at all is dropped, and a run of earlier
   * tool rounds collapses into one assistant turn so the model still sees
   * what it did without replaying the whole tool transcript.
   */
  /**
   * Anchored bloat trim: preserve the system message and the first
   * non-nudge user turn (the task), keep the most recent tail up to `cap`
   * messages, and never start the kept tail with a dangling `tool` message.
   * Returns the input unchanged when already within cap.
   * (`@anchor:bloat-trim`)
   */
  static trimMessagesToCap(messages: LLMMessage[], cap: number): LLMMessage[] {
    if (messages.length <= cap) return messages;
    const systemMsg = messages.find(m => m.role === 'system');
    const nonSystem = messages.filter(m => m.role !== 'system');
    // Anchor the LATEST non-nudge user message (the current task), not the
    // first one. Anchoring the first evicts the current request once trimming
    // starts, causing the model to steer from stale history.
    let lastUserIdx = -1;
    for (let i = nonSystem.length - 1; i >= 0; i--) {
      if (nonSystem[i].role === 'user' && !(nonSystem[i] as any)._isNudge) {
        lastUserIdx = i;
        break;
      }
    }
    const anchor: typeof nonSystem = lastUserIdx >= 0 ? [nonSystem[lastUserIdx]] : [];
    const rest = nonSystem.filter((_, i) => i !== lastUserIdx);
    const budget = Math.max(1, cap - 1 - anchor.length);
    const kept = rest.slice(-budget);
    while (kept.length && kept[0].role === 'tool') kept.shift();
    return [systemMsg, ...anchor, ...kept].filter(m => m !== undefined) as LLMMessage[];
  }

  static assembleHistory(history: ChatMessage[]): { messages: LLMMessage[]; toolRounds: number; skippedAssistants: number } {
    const messages: LLMMessage[] = [];
    let lastRole: string | null = null;
    let skippedAssistants = 0;
    let toolRounds = 0;
    let previousToolRound = false;
    let toolCallId = 0;
    for (const msg of history) {
      if (msg.role === 'assistant') {
        const toolCalls = msg.toolCalls ?? [];
        if (toolCalls.length === 0) {
          previousToolRound = false;
          if (!msg.content || !msg.content.trim()) {
            skippedAssistants++;
            continue;
          }
          messages.push({ role: 'assistant', content: msg.content });
          lastRole = 'assistant';
          continue;
        }
        // Convert tool calls to structured tool_calls so the model sees the
        // proper format and does not degenerate into text "Tool calls: - foo()" output.
        // Calls persisted without arguments (older sessions recorded
        // args:{} for EVERY call — see AgentTabManager) must not re-enter
        // history as structured tool_calls with "{}": the model imitates the
        // demonstrated shape and emits name-only calls that tool-guard blocks.
        // Render those as text lines (result kept as grounding) and reserve
        // structured tool_calls for calls whose arguments survived.
        const hasArgs = (tc: ToolCall): boolean =>
          !!tc.args && typeof tc.args === 'object' && Object.keys(tc.args).length > 0;
        // Bound the structured replay of ONE historical round.
        // A mega-batch round (observed: 59 parallel calls, ~120k chars of
        // results) otherwise re-enters every resumed prompt verbatim —
        // resumed compaction is skipped and the token budget never trips,
        // so the block is re-sent on every iteration. Keep the first
        // MAX calls structured (deduplicated by name+args); render the
        // excess exactly like argument-less calls: one text line with
        // name, args and a 240-char result excerpt, so the model still
        // sees which files were read/searched and can re-read on demand.
        // Live rounds are not assembled through here and stay untouched.
        // (`@anchor:history-tool-round-cap`)
        const dedupedStructured: ToolCall[] = [];
        const seenCallKeys = new Set<string>();
        const overflowCalls: ToolCall[] = [];
        for (const tc of toolCalls.filter(hasArgs)) {
          const key = `${tc.toolName}:${JSON.stringify(tc.args)}`;
          if (seenCallKeys.has(key) || dedupedStructured.length >= AgentBridge.MAX_HISTORY_STRUCTURED_CALLS_PER_ROUND) {
            overflowCalls.push(tc);
          } else {
            seenCallKeys.add(key);
            dedupedStructured.push(tc);
          }
        }
        const structuredCalls = dedupedStructured;
        const unstructuredCalls = [...toolCalls.filter(tc => !hasArgs(tc)), ...overflowCalls];
        const baseToolCallId = toolCallId;
        const lmToolCalls = structuredCalls.map((tc, i) => ({
          id: `call_${baseToolCallId + i}`,
          type: 'function' as const,
          function: { name: tc.toolName, arguments: JSON.stringify(tc.args) },
        }));
        toolCallId += structuredCalls.length;
        let assistantContent = msg.content?.trim() || '';
        for (const tc of unstructuredCalls) {
          const excerpt = tc.result !== undefined ? String(tc.result).slice(0, 240) : '';
          const argsText = hasArgs(tc) ? `(${JSON.stringify(tc.args).slice(0, 160)})` : '';
          assistantContent += `${assistantContent ? '\n' : ''}- ${tc.toolName}${argsText}${excerpt ? `: ${excerpt}` : ''}`;
        }
        // Push assistant message with tool_calls, preserving any free-text content.
        if (assistantContent || lmToolCalls.length > 0) {
          messages.push({
            role: 'assistant',
            content: assistantContent,
            ...(lmToolCalls.length > 0 ? { tool_calls: lmToolCalls } : {}),
          });
        }
        // Push corresponding tool-result messages. Results keep the LIVE caps
        // (2000 chars, 32000 for read_file) — slicing resumed results to 200
        // chars starved the model of grounding and made it re-explore.
        // (`@anchor:resume-result-cap`) Tool-call ids are per-call: every tool
        // message must reference its own assistant tool_call.
        structuredCalls.forEach((tc, i) => {
          if (tc.result !== undefined) {
            const cap = tc.toolName === 'read_file'
              ? AgentBridge.MAX_READ_FILE_RESULT_LENGTH
              : AgentBridge.MAX_TOOL_RESULT_LENGTH;
            messages.push({
              role: 'tool',
              tool_call_id: `call_${baseToolCallId + i}`,
              content: String(tc.result).slice(0, cap),
            });
          }
        });
        lastRole = 'assistant';
        previousToolRound = true;
        toolRounds++;
        continue;
      }
      previousToolRound = false;
      // Consecutive user messages confuse the model, so they merge — but only
      // when nothing separates them; an answer in between keeps them apart.
      if (msg.role === 'user' && lastRole === 'user') {
        const prev = messages[messages.length - 1];
        if (prev) {
          prev.content = `${prev.content}\n${msg.content}`;
        }
        continue;
      }
      messages.push({ role: msg.role, content: msg.content });
      lastRole = msg.role;
    }
    return { messages, toolRounds, skippedAssistants };
  }
  
  // Pre-flight check for server start commands
  private _hasCheckedRunningServers: boolean = false;
  
  // Tool call counter to prevent over-exploration
  private _consecutiveToolCallsWithoutResponse: number = 0;
  private static readonly MAX_CONSECUTIVE_TOOL_CALLS = 8; // Force synthesis after N tool calls
  
  // Tool execution rate limiting
  private _toolExecutionQueue: Array<{ toolCall: LLMToolCall; resolve: (result: any) => void; reject: (error: any) => void }> = [];
  private _activeToolExecutions: number = 0;
  private static readonly MAX_CONCURRENT_TOOLS = 3; // Max simultaneous tool executions
  private _toolExecutionRateLimit: number = 1000; // Min 1 second between tool executions
  private _lastToolExecutionTime: number = 0;
  
  // LLM call rate limiting — enforces minimum interval between ALL LLM calls
  // to prevent proxy rate limit (502) errors
  private _lastLLMCallTime: number = 0;
  // Backoff multiplier for rate limiting: increases when 502/rate-limit errors occur,
  // decays back to 1x after successful calls. Caps at maxBackoff from settings.
  private _rateLimitBackoffMultiplier: number = 1;
  // Retry counter for rate-limit (502/429) and transient network errors at the
  // agent loop level. The provider's own retry (3 attempts) fires first; this
  // handles the case where all provider retries are exhausted and the error
  // reaches the agent loop.
  private _rateLimitRetries: number = 0;
  // LLM call counter for maxCallsBeforePause
  private _llmCallCount: number = 0;
  
  // Track tool call history for pattern detection
  private _toolCallHistory: Array<{ toolName: string; args?: Record<string, any>; iteration: number; timestamp?: number; hasError?: boolean; resultLength?: number }> = [];

  // Known tool names for YAML text-format (call_list:) detection in the streaming loop
  private _knownToolNames: Set<string> = new Set();
  
  // Tool execution monitoring
  private _consecutiveToolErrors: number = 0;
  private _toolExecutionStartTimes: Map<string, number> = new Map();
  
  // Learned helplessness detection (model claims tools broken when they're working)
  private _falseFailureClaims: number = 0;
  private static readonly MAX_FALSE_CLAIMS = 2; // Hard stop after 2 false claims
  
  // Track last tool result length for reality check
  private _lastToolResultLength: number = 0;
  
  private static readonly MAX_TOOL_RESULT_LENGTH = 2000;
  // Structured calls replayed per historical tool round on resume; the
  // excess renders as text excerpts. (`@anchor:history-tool-round-cap`)
  private static readonly MAX_HISTORY_STRUCTURED_CALLS_PER_ROUND = 12;
  // read_file needs a much larger cap: 2000 chars = ~47 lines, which truncates
  // nearly every real source file and starves the model (causing repeated
  // identical read_file calls that never advance). 32000 chars ≈ 800 lines —
  // enough for a full file at the 64k-token budget.
  private static readonly MAX_READ_FILE_RESULT_LENGTH = 32000;
  private static readonly MAX_LIST_FILES_RESULTS = 100;
  private static readonly MAX_APPLY_EDITS = 50;
  private static readonly MAX_SEARCH_ITERATIONS = 3; // Max iterations searching for same pattern

  id: string;

  constructor(
    config: AgentConfig,
    outputChannel: vscode.OutputChannel,
    extensionRoot: string,
    workspaceRoot: string,
    settingsManager?: AgentSettingsManager,
    agentId?: string,
    configLoader?: ProviderPromptConfigLoader
  ) {
    this.id = agentId || `bridge-${Date.now()}-${Math.random().toString(16).substring(2, 6)}`;
    this.config = config;
    this.outputChannel = outputChannel;

    // Initialize diagnostics first (needed for logging)
    this.diag = new Diagnostics(outputChannel);
    this.searchPatternCache = new SearchCache();
    this.sessionBridge = new SessionManagerBridge(this.diag);

    if (!workspaceRoot) throw new Error('workspaceRoot must be explicitly provided');
    if (extensionRoot && extensionRoot === workspaceRoot) throw new Error('workspaceRoot and extensionRoot cannot be the same path');

    this.workspaceRoot = workspaceRoot;
    this.extensionRoot = extensionRoot;
    this.registerProjectContextWatcher();
    this.settingsManager = settingsManager!;
    this.configLoader = configLoader ?? new ProviderPromptConfigLoader(extensionRoot);
    // Initialize provider‑specific rate limiter (only free‑deepseek will use it)
    const providerId = config.model.provider;
    const providerRateLimiting = (settingsManager?.getSettings()?.providers?.[providerId]?.rateLimiting) ?? undefined;
    this.providerRateLimiter = new ProviderRateLimiter(providerId, providerRateLimiting);

    this.log(`Workspace root: ${this.workspaceRoot}`);
    this.cli = new CLI(this.workspaceRoot, outputChannel);

    // Initialize LLM adapter after CLI is created
    this.llmAdapter = new LLMAdapter(this.cli, this.diag);

    // Initialize provider-specific session manager with new provider system
    const provider = config.model.provider;
    const settings = this.settingsManager.getSettings();
    
    // The URL comes from the same resolver the agent tab uses, so a provider
    // switch and a fresh bridge can never point at different backends.
    // (`@anchor:session-manager-routing`)
    const providerUrl = resolveProviderBaseUrl(provider, settings as any);
    this.sessionManager = createSessionManager(provider, providerUrl);
    
    if (this.sessionManager && this.sessionManager.name !== 'Null') {
      this.log(`Session manager initialized: ${this.sessionManager.name}`);
    }

    // Cache provider capabilities for capability-driven branching
    this.llmAdapter.providerCapabilities = getProviderCapabilities(provider, config.model.id);
    const caps = this.llmAdapter.providerCapabilities;
    this.log(`Provider capabilities loaded: streaming=${caps.streaming}, nativeToolCalls=${caps.nativeToolCalls}, sessionManagement=${caps.sessionManagement}, contextCompaction=${caps.contextCompaction}, maxContextLength=${caps.maxContextLength}`);

    // Configure ContextMeter for this provider/model
    this._contextMeter.configure(provider, config.model.id, caps.maxContextLength ?? config.model.contextLength);

    // Layer C: wire generic budget policies from the active provider profile.
    // CostCapPolicy self-disables for free providers; TokenBudgetPolicy reads maxContextLength.
    this.stateMachine.attachBudgetPolicies(getProviderProfile(provider), 5);

    this.terminalManager = new TerminalManager(outputChannel, settings.terminal.debounceMs, settings.terminal);
    this.diag.setTerminalManager(this.terminalManager);
    
    // Load custom long-running patterns from config before creating CommandExecutor
    const customPatterns = (config as any).execution?.longRunningPatterns;
    const effectiveLongRunningPatterns: string[] | undefined = (customPatterns && Array.isArray(customPatterns) && customPatterns.length > 0)
      ? customPatterns : undefined;

    // Create tool pipeline and wire host via adapter
    this.toolPipeline = new ToolPipeline();
    this.commandExecutor = new CommandExecutor(this.diag, this.terminalManager, this.workspaceRoot, this.extensionRoot, effectiveLongRunningPatterns);
    this.legacyTools = new LegacyTools(this.commandExecutor, this.diag);
    const self = this;
    this.toolPipeline.setHost({
      get workspaceRoot() { return self.workspaceRoot; },
      resolvePath: (p: string) => self.resolvePath(p),
      readFileCached: (p: string) => self.readFileCached(p),
      invalidateFileCache: (p: string) => self.invalidateFileCache(p),
      cli: self.cli,
      terminalManager: self.terminalManager,
      toolRegistry: self.toolRegistry,
      toolCompressor: self.toolCompressor,
      llmAdapter: self.llmAdapter,
      get sessionManager() { return self.sessionManager; },
      get sessionBridge() { return self.sessionBridge; },
      config: self.config,
      get _forceActionMode() { return self._forceActionMode; },
      set _forceActionMode(v: boolean) { self._forceActionMode = v; },
      get _hasCheckedRunningServers() { return self._hasCheckedRunningServers; },
      set _hasCheckedRunningServers(v: boolean) { self._hasCheckedRunningServers = v; },
      _readFileCount: self._readFileCount,
      get _autoNudge() { return self._autoNudge; },
      set _autoNudge(v: string | null) { self._autoNudge = v; },
      _fileSnapshots: self._fileSnapshots,
      log: (msg: string, level?: 'info' | 'warn' | 'error') => self.log(msg, level),
      emitProgress: (e: any) => self.emitProgress(e),
    });
    
    // Initialize tool registry with all built-in tools
    this.toolRegistry.registerAll(fileTools);
    this.toolRegistry.registerAll(gitTools);
    this.toolRegistry.registerAll(terminalTools);
    this.toolRegistry.registerAll(editTools);
    this.toolRegistry.registerAll(buildTools);
    // web_search: server-side search is surfaced synthetically by the provider
    // (see docs/web-search-card.md). Registered for metadata + card rendering.
    this.toolRegistry.registerAll(webSearchTools);
    
    this.log(`Tool registry initialized with ${this.toolRegistry.getToolNames().length} tools: ${this.toolRegistry.getToolNames().join(', ')}`);
    
    // Seed known tool names for YAML text-format (call_list:) detection in streaming
    this._knownToolNames = new Set(this.toolRegistry.getToolNames());
    
    // Initialize tool configuration loader (YAML-based)
    this.toolConfigLoader = new ToolConfigLoader(this.toolRegistry, this.outputChannel);
    
    // Initialize custom tool plugin loader
    this.pluginLoader = new CustomToolPluginLoader(this.workspaceRoot, this.outputChannel);
    
    // Initialize domain detector (architecture-aware)
    this.domainDetector.initialize(this.workspaceRoot).catch((e: any) => 
      this.log(`Domain detector initialization error: ${e.message}`)
    );
    
    // Initialize rules resolver
    // Note: ProviderRulesResolver requires ExtensionContext which is available in extension.ts
    // For now, initialize lazily on first use to avoid circular dependency
    // rulesResolver will be initialized when ExtensionContext is available
  }

  /**
   * Collect web sources from a response/turn that used server tools
   * (`deepseek_web_search` / `deepseek_read_url`). Sources live on
   * `server_tool_calls[].sources` and, for citations, on `annotations[]`.
   * Returns a de-duplicated `{title,url,snippet}` list for the search-card
   * path. (`@anchor:server-tool-sources`)
   */
  private extractServerToolSources(payload: any): Array<{ title?: string; url?: string; snippet?: string }> {
    const out: Array<{ title?: string; url?: string; snippet?: string }> = [];
    const seen = new Set<string>();
    const push = (url: string | undefined, title?: string, snippet?: string) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push({ url, title, snippet });
    };
    for (const record of (payload?.server_tool_calls ?? []) as any[]) {
      // One record per STEP: `{index, reasoning_content, calls[]}` — a search
      // call carries `sources[]`, a read/open call a single `page`. A flat call
      // record (no `calls[]`) is accepted too. (`@verify:2026-11-16`)
      const calls: any[] = Array.isArray(record?.calls) ? record.calls : [record];
      for (const call of calls) {
        for (const s of (call?.sources ?? []) as any[]) {
          push(s?.url, s?.title, s?.snippet);
        }
        push(call?.page?.url, call?.page?.title, call?.page?.snippet);
      }
    }
    for (const ann of (payload?.annotations ?? []) as any[]) {
      const citation = ann?.url_citation ?? ann;
      push(citation?.url, citation?.title, citation?.snippet);
    }
    return out;
  }

  /**
   * Synthesize a final answer summary from the exploration tool-call history
   * when the exploration cap is reached. Lists files read/searched and key
   * findings so the user gets a useful deliverable instead of an error.
   */
  private _synthesizeExplorationSummary(): string {
    const explorationCalls = this._toolCallHistory.filter(tc =>
      EXPLORATION_TOOLS.includes(tc.toolName)
    );
    const filesRead = explorationCalls
      .filter(tc => tc.toolName === 'read_file')
      .map(tc => tc.args?.path ?? tc.args?.file ?? 'unknown')
      .filter((v, i, arr) => arr.indexOf(v) === i);
    const filesListed = explorationCalls
      .filter(tc => tc.toolName === 'list_directory')
      .map(tc => tc.args?.path ?? 'unknown')
      .filter((v, i, arr) => arr.indexOf(v) === i);
    const searches = explorationCalls
      .filter(tc => tc.toolName === 'search_files' || tc.toolName === 'smart_search')
      .map(tc => tc.args?.pattern ?? tc.args?.query ?? 'unknown')
      .filter((v, i, arr) => arr.indexOf(v) === i);

    const parts: string[] = [];
    if (filesRead.length > 0) {
      parts.push(`Files read: ${filesRead.join(', ')}`);
    }
    if (filesListed.length > 0) {
      parts.push(`Directories listed: ${filesListed.join(', ')}`);
    }
    if (searches.length > 0) {
      parts.push(`Searches run: ${searches.join(', ')}`);
    }
    parts.push(`Total exploration calls: ${explorationCalls.length}.`);
    parts.push('No mutating actions (write_file, apply_edits, git_commit, run_build) were performed.');
    return parts.join(' ');
  }

  async initialize(): Promise<void> { 
    this.isInitialized = true;
    this.stateMachine.reset();
    
    // NOTE: Do NOT reset the proxy session here. Session reset/resume is a
    // per-conversation concern handled by executeAgentLoop (reset on
    // forceFreshSession=true for new chats, sync on resume). Resetting here would
    // fire on every AgentBridge construction — including a resumed conversation —
    // destroying the existing proxy session before it can be restored.
    
    // Load YAML tool configuration
    if (this.toolConfigLoader) {
      await this.toolConfigLoader.loadConfig(this.workspaceRoot);
      this.log('Tool configuration loader initialized');
    }
    
    // Load custom tool plugins
    if (this.pluginLoader) {
      const plugins = await this.pluginLoader.loadPlugins();
      for (const plugin of plugins) {
        const toolDef = this.pluginLoader.convertToToolDefinition(plugin);
        this.toolRegistry.register(toolDef);
        this.log(`Registered custom plugin tool: ${plugin.name}`);
      }
      this.log(`Loaded ${plugins.length} custom tool plugin(s)`);
    }
    
    this.log('AgentBridge initialized with state machine');
  }

  setWorkspaceRoot(newWorkspaceRoot: string): void {
    if (newWorkspaceRoot && newWorkspaceRoot !== this.workspaceRoot) {
      this.workspaceRoot = newWorkspaceRoot;
      this.cli = new CLI(this.workspaceRoot, this.outputChannel);
      this.stateMachine.reset();
    }
  }

  getConfig(): AgentConfig { return { ...this.config }; }

  /** Expose ContextMeter for UI display and external status queries */
  get contextMeter(): ContextMeter { return this._contextMeter; }

  /** Update model config after provider change */
  updateConfig(updates: Partial<AgentConfig['model']>): void {
    const previousProvider = this.config.model.provider;
    const previousModel = this.config.model.id;
    if (updates.id !== undefined) this.config.model.id = updates.id;
    if (updates.provider !== undefined) this.config.model.provider = updates.provider;
    if (updates.contextLength !== undefined) this.config.model.contextLength = updates.contextLength;
    if (updates.maxOutputTokens !== undefined) this.config.model.maxOutputTokens = updates.maxOutputTokens;
    if (updates.temperature !== undefined) this.config.model.temperature = updates.temperature;
    if (updates.topP !== undefined) this.config.model.topP = updates.topP;
    if (updates.thinkingEnabled !== undefined) this.config.model.thinkingEnabled = updates.thinkingEnabled;
    if (updates.thinkingExplicit !== undefined) this.config.model.thinkingExplicit = updates.thinkingExplicit;
    if (updates.searchEnabled !== undefined) this.config.model.searchEnabled = updates.searchEnabled;
    if (updates.reasoningEffort !== undefined) this.config.model.reasoningEffort = updates.reasoningEffort;
    if (updates.vision !== undefined) this.config.model.vision = updates.vision;
    if (updates.experimentalToolsEnabled !== undefined) this.config.model.experimentalToolsEnabled = updates.experimentalToolsEnabled;

    // Apply provider's declared context window if the YAML config understates it.
    // The proxy doesn't expose the actual model's context window over its API,
    // so we use the provider's capability declaration as the authoritative value.
    if (this.llmAdapter.providerCapabilities) {
      const maxCtx = this.llmAdapter.providerCapabilities.maxContextLength;
      if (this.config.model.contextLength < maxCtx) {
        const oldCtx = this.config.model.contextLength;
        this.config.model.contextLength = maxCtx;
        this.log(`Context length overridden from capabilities: ${oldCtx} -> ${maxCtx}`);
      }
    }

    // A provider switch arrives while the tab is already live: the cached
    // capabilities and budget policies still describe the previous backend.
    // Re-read them here so the UI toggle support and the loop agree with the
    // provider selected in the picker. (`@anchor:selected-model-routing`)
    const providerChanged = previousProvider !== this.config.model.provider;
    if (providerChanged) {
      this.llmAdapter.providerCapabilities = getProviderCapabilities(this.config.model.provider, this.config.model.id);
      this.stateMachine.attachBudgetPolicies(getProviderProfile(this.config.model.provider), 5);
    }

    this.log(`Config updated: model=${this.config.model.id}, provider=${this.config.model.provider}`);
    // A model-only change must not reset the context meter budget of the same
    // provider (it would report a fresh empty window on every model switch);
    // the window itself is still recomputed because it is per-model.
    if (providerChanged || previousModel !== this.config.model.id) {
      const caps = getProviderCapabilities(this.config.model.provider, this.config.model.id);
      this._contextMeter.configure(this.config.model.provider, this.config.model.id, caps?.maxContextLength ?? this.config.model.contextLength);
    }
  }

  /**
   * Pick up settings and model changes made outside this bridge (agent-tab
   * provider/model pickers, a settings file edit). Rate limiting, session
   * routing and thinking defaults are derived from settings at construction,
   * so they are re-derived here instead of requiring a new agent.
   * (`@anchor:selected-model-routing`)
   */
  reload(): void {
    const providerId = this.config.model.provider;
    if (this.providerRateLimiter.id !== providerId) {
      const rateLimiting = this.settingsManager?.getSettings()?.providers?.[providerId]?.rateLimiting;
      this.providerRateLimiter = new ProviderRateLimiter(providerId, rateLimiting);
      this.log(`Provider rate limiter rebuilt for ${providerId}`);
    }
    // Session state belongs to the backend: a new provider must not inherit the
    // previous one's proxy session. (`@anchor:session-manager-routing`)
    const settings = this.settingsManager?.getSettings();
    if (settings) {
      const providerUrl = resolveProviderBaseUrl(providerId, settings as any);
      const next = createSessionManager(providerId, providerUrl);
      if (next.name !== this.sessionManager?.name) {
        this.sessionManager = next;
        this.log(`Session manager rebuilt for ${providerId}: ${next.name}`);
      }
    }
    this.log(`Reloaded for provider=${providerId}, model=${this.config.model.id}`);
  }

  /**
   * Apply the provider-scoped request options under `Providers → <provider>`
   * (`providers.<id>.model` in the settings file). The model id itself is NOT
   * taken from here: the agent config already holds the id the user picked in
   * the model dropdown, and a provider-wide default must never replace it.
   * (`@anchor:selected-model-routing`)
   */
  private providerModelOverrides(): Partial<AgentConfig['model']> {
    const settings = this.settingsManager?.getSettings() as any;
    if (!settings) {
      return {};
    }
    const provider = this.config.model.provider;
    // `getProviderProfile` normalises the `3d-llm` spelling to the profile id.
    const profile = getProviderProfile(provider);
    const profileId = (Object.keys(PROVIDER_PROFILES) as ProviderId[])
      .find((id) => PROVIDER_PROFILES[id] === profile) ?? provider;
    const declared = settings?.providers?.[profileId]?.model;
    if (!declared || typeof declared !== 'object') {
      return {};
    }
    const applied: Partial<AgentConfig['model']> = {};
    if (typeof declared.temperature === 'number') {
      applied.temperature = declared.temperature;
    }
    if (typeof declared.contextLength === 'number') {
      applied.contextLength = declared.contextLength;
    }
    return applied;
  }

  /** Replace the session manager (e.g. after provider change) */
  setSessionManager(manager: SessionManager): void {
    this.sessionManager = manager;
    this.log(`Session manager replaced: ${manager.name}`);
  }

  /** Expose the current session manager for inspection */
  getSessionManager(): SessionManager | undefined {
    return this.sessionManager;
  }

  /** Get current state machine state for debugging/monitoring */
  getState(): { state: AgentState; context: StateContext; history: Array<{ from: AgentState; to: AgentState; event: AgentEvent }> } {
    return {
      state: this.stateMachine.state,
      context: this.stateMachine.context,
      history: this.stateMachine.getLastTransitions(10),
    };
  }

  /**
   * The state machine phase reported to the LLM for guidance rendering.
   *
   * When force-action mode is active the model is handed action-only tools and
   * told to act now, but the state machine may still sit in EXPLORING (which
   * renders "Do NOT attempt to edit or write files"). That contradiction stalls
   * the model: it is told both to take action and to stay read-only. Reporting
   * ACTION as the effective phase aligns the guidance with the action-only
   * tool filter and the force-action nudge, without mutating the real state or
   * the transition table. (`@anchor:force-action-guidance-sync`)
   */
  getEffectiveStateForPrompt(): AgentState {
    if (this._forceActionMode) return AgentState.ACTION;
    return this.stateMachine.state;
  }
  
  /**
   * Set the current VSLFC layer for tool filtering
   */
  setLayer(layer: VslfcLayer): void {
    this.currentLayer = layer;
    this.log(`Layer set to: ${layer}`);
  }
  
  /**
   * Set the cancellation token source for tool execution.
   * When cancelled, in-flight tool calls will be aborted on the next iteration check.
   */
  setCancellationTokenSource(tokenSource: vscode.CancellationTokenSource | null): void {
    this._cancellationTokenSource = tokenSource;
  }

  /**
   * Get the current cancellation token source
   */
  getCancellationTokenSource(): vscode.CancellationTokenSource | null {
    return this._cancellationTokenSource;
  }

  /**
   * Get the current VSLFC layer
   */
  getLayer(): VslfcLayer | undefined {
    return this.currentLayer;
  }

  private log(message: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    this.diag.log(message, level);
  }

  private logStateTransition(from: AgentState, to: AgentState, event: AgentEvent, details?: string): void {
    this.diag.logStateTransition(from, to, event, details);
  }

  private logToolExecution(toolName: string, args: Record<string, any>, startTime: number): void {
    this.diag.logToolExecution(toolName, args, startTime);
  }

  /** Track nudge type frequency for escalation. Returns the current count for that type. */
  private trackNudge(type: string): number {
    const n = (this._nudgeTypeCounts.get(type) || 0) + 1;
    this._nudgeTypeCounts.set(type, n);
    return n;
  }

  /** Escalation threshold: after this many repeats of the same nudge type, switch strategy. */
  private static readonly MAX_NUDGE_REPEATS = 3;

  /** Detect task type from user input */
  private detectTaskType(userInput: string): string {
    const intent = this.stateMachine.classifyIntent(userInput);
    this.log(`Intent classified: ${intent}`);
    return intent;
  }

  private async loadEagerContext(profile: ContextProfile, currentFile?: string): Promise<VslfcContext> {
    return { layer: this.config.agentType };
  }

  private mergeContextProfiles(defaultProfile: ContextProfile, taskProfile?: TaskContextProfile): ContextProfile {
    const merged: ContextProfile = { eager: { ...defaultProfile.eager }, lazy: { ...defaultProfile.lazy } };
    if (taskProfile) {
      if (taskProfile.eager) Object.assign(merged.eager, taskProfile.eager);
      if (taskProfile.lazy) Object.assign(merged.lazy, taskProfile.lazy);
    }
    return merged;
  }

  /**
   * Restore session state from previous conversation
   */
  restoreSessionState(sessionState: AgentSessionState | undefined): void {
    if (!sessionState) {
      this.log('No session state to restore');
      return;
    }
    
    this._sessionState = sessionState;
    this.log('Restoring session state...');
    
    // Restore visited paths
    if (sessionState.visitedPaths && sessionState.visitedPaths.length > 0) {
      this._autoReadFiles = new Set(sessionState.visitedPaths);
      this.log(`Restored ${sessionState.visitedPaths.length} visited paths`);
    }
    
    // Restore search cache
    if (sessionState.searchCache) {
      const now = Date.now();
      for (const cached of sessionState.searchCache) {
        if (now - cached.timestamp < AgentBridge.SEARCH_CACHE_TTL_MS) {
          this._searchCache.set(cached.query, { results: cached.results, timestamp: cached.timestamp });
        }
      }
      this.log(`Restored ${this._searchCache.size} search cache entries`);
    }
    
    // Restore domain resolution
    if (sessionState.resolvedDomain) {
      this._domainResolution = {
        primaryDomain: sessionState.resolvedDomain.primaryDomain as ModuleDomain,
        confidence: sessionState.resolvedDomain.confidence,
        suggestedDirectories: sessionState.resolvedDomain.suggestedDirectories,
        rationale: sessionState.resolvedDomain.rationale || '',
        relevantModules: [],
        matchingTechnologies: []
      };
      this._suggestedDirectories = sessionState.resolvedDomain.suggestedDirectories;
      this.log(`Restored domain resolution: ${sessionState.resolvedDomain.primaryDomain} (${(sessionState.resolvedDomain.confidence * 100).toFixed(0)}%)`);
    }
    
    // Restore other state
    if (sessionState.toolFilter) {
      this._forceActionMode = sessionState.toolFilter === 'action_only';
    }
    if (sessionState.forceActionMode !== undefined) {
      this._forceActionMode = sessionState.forceActionMode;
    }
    if (sessionState.failedSearchCount !== undefined) {
      this.searchPatternCache.failedSearchCount = sessionState.failedSearchCount;
    }
    if (sessionState.lastSearchPattern) {
      this.searchPatternCache.lastSearchPattern = sessionState.lastSearchPattern;
    }

    // Restore proxy session state
    if (sessionState.proxySession && this.sessionManager) {
      this.sessionManager.deserialize({ proxySession: sessionState.proxySession });
      this.log(`Restored proxy session: ${sessionState.proxySession.id || 'none'} (${sessionState.proxySession.messageCount} msgs)`);
    }

    // Restore session manager state
    if (sessionState.sessionManagerState && this.sessionManager) {
      this.sessionManager.deserialize(sessionState.sessionManagerState);
    }

    // Restore state-machine phase + context so a resumed conversation
    // continues where it left off (e.g. EXPLORING) instead of restarting
    // as IDLE/default with fresh counters.
    if (sessionState.agentState || sessionState.stateContext) {
      this.stateMachine.restoreState(
        (sessionState.agentState as AgentState) || AgentState.IDLE,
        sessionState.stateContext ?? {}
      );
      this.log(
        `Restored agent state: ${sessionState.agentState} ` +
        `(iteration=${sessionState.stateContext?.iteration}, ` +
        `intent=${sessionState.stateContext?.intentType}, ` +
        `consecutiveTextOnly=${sessionState.stateContext?.consecutiveTextOnly})`
      );
    }

    this.log('Session state restored');
  }

  /**
   * Get current session state for persistence
   */
  getSessionState(): AgentSessionState {
    return {
      visitedPaths: Array.from(this._autoReadFiles),
      searchCache: Array.from(this._searchCache.entries()).map(([query, data]) => ({
        query,
        results: data.results,
        timestamp: data.timestamp,
        workspaceRoot: this.workspaceRoot
      })),
      resolvedDomain: this._domainResolution ? {
        primaryDomain: this._domainResolution.primaryDomain,
        confidence: this._domainResolution.confidence,
        suggestedDirectories: this._domainResolution.suggestedDirectories,
        rationale: this._domainResolution.rationale
      } : undefined,
      workingDirectory: this.workspaceRoot,
      toolFilter: this._forceActionMode ? 'action_only' : 'all',
      forceActionMode: this._forceActionMode,
      failedSearchCount: this.searchPatternCache.failedSearchCount,
      lastSearchPattern: this.searchPatternCache.lastSearchPattern || undefined,
      lastTokenUsage: this._lastTokenUsage,
      proxySession: this.sessionManager?.getSessionState() ?? undefined,
      sessionManagerState: this.sessionManager?.serialize() ?? undefined,
      agentState: this.stateMachine.state,
      stateContext: {
        consecutiveTextOnly: this.stateMachine.context.consecutiveTextOnly,
        consecutiveReasoning: this.stateMachine.context.consecutiveReasoning,
        consecutiveActionViolations: this.stateMachine.context.consecutiveActionViolations,
        explorationTurns: this.stateMachine.context.explorationTurns,
        iteration: this.stateMachine.context.iteration,
        intentType: this.stateMachine.context.intentType,
        taskDescription: this.stateMachine.context.taskDescription,
        inSearchLoop: this.stateMachine.context.inSearchLoop,
      },
    };
  }

  private getTools(lazyProfile?: ContextProfile['lazy'], toolFilter?: 'all' | 'fix_only' | 'read_only' | 'action_only'): LLMTool[] {
    // Use state machine to determine tool filter if not explicitly provided
    if (!toolFilter) {
      toolFilter = this.stateMachine.getToolFilter();
    }

    // State-driven tool filtering: use the current state machine phase to select tools
    const state = this.getEffectiveStateForPrompt();
    const stateFilter = this.getToolFilterForState(state);
    if (stateFilter) {
      toolFilter = stateFilter;
    }

    // Force action mode overrides state machine filter (kept for session state compatibility)
    if (this._forceActionMode && stateFilter !== 'read_only') {
      toolFilter = 'action_only';
    }

    // Get all tools from registry with layer filtering
    this.log(`getTools() called: layer=${this.currentLayer || 'none'}, toolFilter=${toolFilter || 'all'}, state=${state}`);
    const allTools = this.toolRegistry.getLLMTools(this.currentLayer)
      .filter(t => this.isToolUsable(t));
    this.log(`Tool registry returned ${allTools.length} tools`);

    // Every filter below narrows `allTools`, so the provider gate and the layer
    // filter apply on every branch — a state-dependent path must never hand the
    // model a tool the provider cannot execute or the layer cannot use.
    // (`@anchor:tool-visibility-pipeline`)
    const toolName = (tool: LLMTool): string => (tool as any).function?.name ?? (tool as any).name;
    const pick = (names: string[]): LLMTool[] => allTools.filter(t => names.includes(toolName(t)));

    if (toolFilter === 'fix_only') {
      const fixTools = pick(['apply_edits', 'read_file', 'write_file', 'get_file_context']);
      this.log(`Tool filter: fix_only (${fixTools.length}/${allTools.length} tools)`);
      return fixTools;
    }
    
    if (toolFilter === 'read_only') {
      const readNames = new Set(this.toolRegistry.getReadOnlyTools().map(toolName));
      const readTools = allTools.filter(t => readNames.has(toolName(t)));
      this.log(`Tool filter: read_only (${readTools.length}/${allTools.length} tools)`);
      return readTools;
    }

    if (toolFilter === 'action_only') {
      // ACTION-ONLY: write/edit/execute tools, but keep read tools available so
      // the model can still inspect files it needs to edit (action_only no longer
      // strips reads; it only forces a bias toward taking action).
      const actionTools = pick(['apply_edits', 'write_file', 'run_terminal', 'run_build', 'git_commit', 'read_file', 'get_file_context', 'smart_search']);
      this.log(`Tool filter: action_only (${actionTools.length}/${allTools.length} tools) - forcing action mode (write/edit/execute + reads)`);
      return actionTools;
    }

    return allTools;
  }

  /**
   * Tool names actually offered this turn: the layer filter, the provider gate
   * (`isToolUsable`, which includes the `experimental_supported_tools` allow-list
   * and the user "Limit tools" toggle) all applied. Nudges/prompts that name
   * tools must read this instead of a hardcoded list, or they tell the model to
   * call a tool the profile excludes. (`@anchor:provider-capability-overlay`)
   */
  private getOfferedToolNames(): string[] {
    return this.getTools(undefined, 'all')
      .map((t) => (t as any).function?.name ?? (t as any).name)
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
  }

  /**
   * Drop tools the current provider cannot actually execute. `web_search` is a
   * **client-side** search tool: it is offered only when the provider profile's
   * search executor actually runs on the client. A `server` / `proxy` executor
   * performs the search outside the agent loop, and `none` has no search at
   * all, so offering the tool there only makes the model call a no-op.
   * (`@anchor:server-side-search`) (`@anchor:search-capability`)
   */
  private isToolUsable(tool: LLMTool): boolean {
    const name = (tool as any).function?.name ?? (tool as any).name;
    if (name === 'web_search') {
      return isWebSearchUsableForProvider(this.config.model.provider);
    }
    // YAML-managed `experimental_supported_tools` allow-list (Codex semantics):
    // `none` hides every built-in tool, `allowlist` hides any tool not listed,
    // `all` (or no declaration) leaves the tool set untouched. The user toggle
    // (`experimentalToolsEnabled`, default on) can disable enforcement so every
    // tool is offered again.
    // (`@anchor:provider-capability-overlay`)
    const supported = getExperimentalSupportedTools(
      getProviderProfile(this.config.model.provider),
      this.config.model.id,
    );
    if (supported && this.config.model.experimentalToolsEnabled !== false) {
      if (supported.mode === 'none') return false;
      if (supported.mode === 'allowlist') {
        return (supported.tools ?? []).includes(name);
      }
    }
    return true;
  }

  /**
   * State-driven tool filter: returns a tool filter based on the current state machine phase.
   * Returns undefined when the state doesn't require filtering (all tools available).
   *
   * - REASONING/PLANNING: 'read_only' — exploration phase, no mutations
   * - ACTION: undefined — all tools available (model must choose action tools)
   * - VERIFY: undefined — validation phase, model may need action tools to fix issues found
   * - INTENT/IDLE/COMPLETE/FAILED: undefined — transitional, all tools
   */
  private getToolFilterForState(state: AgentState): 'all' | 'fix_only' | 'read_only' | 'action_only' | undefined {
    switch (state) {
      case AgentState.REASONING:
      case AgentState.PLANNING:
      case AgentState.PLAN:
        return undefined; // WORKAROUND: was 'read_only'
      // VERIFY: all tools — model may need to fix issues found during validation.
      // The state machine transitions VERIFY→ACTION on TOOL_CALLS_RECEIVED.
      // ACTION, BELIEF_REVISION: all tools
      // LEGACY: CONSTRAINTS, SEQUENCE, EXECUTE, PLAN: all tools (backward compatibility)
      // INTENT, IDLE, COMPLETE, FAILED, PAUSED: all tools (transitional)
      default:
        return undefined;
    }
  }

  private extractReasoning(text: string): string {
    return this.llmAdapter.extractReasoning(text);
  }

  // ---- DSML streaming gate ----
  // DeepSeek emits tool calls as a DSML block (<｜｜DSML｜｜ calls> ... </｜｜DSML｜｜ calls>).
  // While inside that block the model can degenerate into emitting runs of empty
  // </｜｜DSML｜｜> close tags (a tokenizer repetition loop). Those chunks must never
  // reach the webview or the conversation history. These helpers track block
  // depth and strip DSML tag filler from text before it is forwarded.
  private _dsmlSuppress = false;
  private _dsmlClosed = false;
  private _dsmlBuf = '';
  private _dsmlFillerChunks = 0;

  private _trackDsml(text: string): void {
    // Maintain a small rolling window so we can detect open/close tags that
    // straddle chunk boundaries.
    this._dsmlBuf = (this._dsmlBuf + text).slice(-64);
    const openRe = /<\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*(?:calls|invoke)\b/i;
    const closeCallsRe = /<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*calls>/i;
    const closeInvokeRe = /<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*invoke>/i;
    if (openRe.test(this._dsmlBuf)) {
      this._dsmlSuppress = true;
      this._dsmlClosed = false;
      return;
    }
    if (closeCallsRe.test(this._dsmlBuf) || closeInvokeRe.test(this._dsmlBuf)) {
      this._dsmlClosed = true;
    }
    // Release suppression once real prose follows the closed block. Without
    // this, _dsmlSuppress stays true for the life of the bridge after the
    // first DSML tool call: every later text chunk is dropped by the stream
    // gate and only the ~10-char end-of-stream leftover reaches the webview,
    // so the streaming/result card never appears (or shows a fragment).
    // Pure close-tag filler (repetition loop) strips to '' and must NOT
    // release — the early-abort counter at the call site relies on that.
    // (`@anchor:dsml-stream-suppression`)
    if (this._dsmlClosed && this._dsmlSuppress) {
      const stripped = this._stripDsml(text);
      const hasProse = stripped.trim().length > 0 && !/DSML|\uFF5C\uFF5C/.test(stripped);
      if (hasProse) {
        // Prose counts only after the close tag in the rolling window: a
        // chunk carrying just the tail of a straddled close tag ('oke>')
        // strips to non-empty text but is still tag, not prose. If the tag
        // has aged out of the window (>64 chars of whitespace/filler since
        // the close), any marker-free prose releases.
        const closeMatch = this._dsmlBuf.match(/<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*(?:calls|invoke)>/i);
        const afterClose = closeMatch
          ? this._dsmlBuf.slice(closeMatch.index! + closeMatch[0].length)
          : stripped;
        if (afterClose.trim().length > 0 && !/DSML|\uFF5C\uFF5C/.test(afterClose)) {
          this._dsmlSuppress = false;
          this._dsmlClosed = false;
        }
      }
    }
  }

  private _stripDsml(text: string): string {
    // Remove whole DSML blocks, then any stray/partial DSML tags or delimiter
    // runs. Return '' when nothing but tag filler remains so callers can skip
    // emitting an empty chunk.
    let s = text;
    s = s.replace(/<\uFF5C\uFF5CDSML\uFF5C\uFF5C[\s\S]*?<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*calls>/gi, '');
    s = s.replace(/<\uFF5C\uFF5CDSML\uFF5C\uFF5C[\s\S]*?<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C\s*invoke>/gi, '');
    s = s.replace(/<\/\uFF5C\uFF5CDSML\uFF5C\uFF5C[^>]*>/gi, '');
    s = s.replace(/<\uFF5C\uFF5CDSML\uFF5C\uFF5C[^>]*>/gi, '');
    s = s.replace(/\uFF5C\uFF5CDSML\uFF5C\uFF5C/gi, '');
    // Strip Claude-style <tool_call> tags so raw tag filler never reaches the
    // webview while a text-channel tool call is being buffered. (`@anchor:tag-tool-call`)
    s = s.replace(/<\/?\s*tool_call\s*>?/gi, '');
    // Collapse leftover whitespace-only filler.
    if (s.trim().length === 0) return '';
    return s;
  }


  private extractFinalResponse(text: string): string {
    return this.llmAdapter.extractFinalResponse(text);
  }

  private detectProxyMisbehavior(text: string): boolean {
    return this.llmAdapter.detectProxyMisbehavior(text);
  }

  private formatToolsForSystemPrompt(tools: LLMTool[]): string {
    return this.llmAdapter.formatToolsForSystemPrompt(tools);
    //return this.llmAdapter.formatToolsForSystemPrompt(tools);
  }

  private emitProgress(event: ProgressEvent): void {
    this.diag.emitProgress(event as any);
  }

  async process(userInput: string, currentFile?: string, onProgress?: ProgressCallback): Promise<AgentResponse> {
    if (!this.isInitialized) await this.initialize();

    const startTime = Date.now();
    try {
      const templateVars = { ...this.config.templateVariables, currentFile: currentFile || this.config.templateVariables.currentFile || '', task: userInput };
      // @anchor:project-context-invalidation process() always begins a new
      // synchronous run — bust caches before building the prompt so the run
      // re-reads AGENTS.md/.i2vision/goal.md from disk.
      this._projectContextBlock = undefined;
      this._fileReadCache.clear();
      this._searchCache.clear();
      const systemPrompt = await this.buildSystemPrompt(templateVars);
      
      const chunks: AgentChunk[] = [];
      const toolCallArgs = new Map<string, Record<string, any>>();
      
      for await (const chunk of this.executeAgentLoop(userInput, systemPrompt, { streaming: true, onProgress, toolCallArgs })) {
        chunks.push(chunk);
      }
      
      const response = this.chunksToResponse(chunks, toolCallArgs, startTime);
      return { ...response, durationMs: Date.now() - startTime, success: response.success ?? true };
    } catch (error: any) {
      return { finalText: `Error: ${error.message}`, toolCalls: [], iterations: 0, durationMs: Date.now() - startTime, success: false, error: error.message };
    }
  }

  private chunksToResponse(chunks: AgentChunk[], toolCallArgs: Map<string, Record<string, any>>, startTime: number): AgentResponse {
    const toolCalls: ToolCall[] = [];
    let finalText = '';
    let iterations = 0;
    let error: string | undefined;

    for (const chunk of chunks) {
      if (chunk.type === 'text') finalText += chunk.text;
      else if (chunk.type === 'tool_call_started') toolCallArgs.set(chunk.toolName, chunk.args);
      else if (chunk.type === 'tool_call_completed') {
        toolCalls.push({ toolName: chunk.toolName, args: toolCallArgs.get(chunk.toolName) || {}, result: chunk.result });
      } else if (chunk.type === 'iteration_complete') iterations = chunk.iteration;
      else if (chunk.type === 'error') error = chunk.error;
      else if (chunk.type === 'done' && chunk.iterations) iterations = chunk.iterations;
      else if (chunk.type === 'state_change') {
        this.log(`State: ${chunk.from} → ${chunk.to} (${chunk.event})`);
      }
    }

    return { finalText, toolCalls, iterations, durationMs: Date.now() - startTime, success: !error, error };
  }

  async *processStreaming(userInput: string, currentFile?: string, history?: ChatMessage[], sessionState?: AgentSessionState, forceFreshSession: boolean = false): AsyncGenerator<AgentChunk> {
    if (!this.isInitialized) await this.initialize();
    
    // Restore session state if provided
    this.restoreSessionState(sessionState);
    
    try {
      const templateVars = { ...this.config.templateVariables, currentFile: currentFile || this.config.templateVariables.currentFile || '', task: userInput };
      this.log(`processStreaming: building system prompt (provider=${this.config.model.provider})...`);
      // @anchor:project-context-invalidation Bust project-context & related
      // caches BEFORE building the prompt on a fresh session; otherwise the
      // first turn of a new session receives the stale block.
      if (forceFreshSession) {
        this._projectContextBlock = undefined;
        this._fileReadCache.clear();
        this._searchCache.clear();
      }
      let systemPrompt: string;
      try {
        systemPrompt = await withTimeout(
          this.buildSystemPrompt(templateVars),
          15_000,
          `buildSystemPrompt (provider=${this.config.model.provider})`,
        );
      } catch (e: any) {
        this.log(`❌ ${e.message}`);
        yield { type: 'error', error: `System prompt build failed: ${e.message}`, timestamp: Date.now() } as AgentChunk;
        return;
      }
      this.log(`processStreaming: system prompt ready (${systemPrompt.length} chars), entering agent loop`);
      for await (const chunk of this.executeAgentLoop(userInput, systemPrompt, { streaming: true }, history, sessionState, forceFreshSession)) yield chunk;
      this.log('processStreaming: agent loop finished');
    } catch (error: any) {
      yield { type: 'error', error: error.message, timestamp: Date.now() };
    }
  }

  async *executeAgentLoop(userInput: string, systemPrompt: string, options: AgentLoopOptions = { streaming: false }, history?: ChatMessage[], sessionState?: AgentSessionState, forceFreshSession: boolean = false): AsyncGenerator<AgentChunk> {
    // STATE MACHINE FLOW: Intent → Plan → Constraints → Sequence → Execute → Verify → Output
    
    // FORCE FRESH SESSION: Reset session manager if requested
    if (forceFreshSession && this.sessionManager && this.sessionManager.name !== 'Null') {
      this.log('Forcing fresh session as requested (forceFreshSession=true)');
      try {
        const resetSuccess = await this.sessionManager.resetSession(this.id);
        if (resetSuccess) {
          this.log('Fresh session initialized - old session context cleared');
        } else {
          this.log('Failed to force fresh session - may still use old context');
        }
      } catch (error: any) {
        this.log(`Fresh session error: ${error.message}`);
      }
    }
    
    // DOMAIN DETECTION: Only run if not already resolved (restored from session state)
    if (!this._domainResolution) {
      this._domainResolution = this.domainDetector.resolveDomain(userInput);
      this._suggestedDirectories = this._domainResolution.suggestedDirectories;
    }
    
    if (this._domainResolution.primaryDomain !== 'unknown' && this._domainResolution.confidence > 0.3) {
      this.log(`Domain resolved: ${this._domainResolution.primaryDomain} (confidence: ${(this._domainResolution.confidence * 100).toFixed(0)}%, ${this._domainResolution.rationale})`);
      this.log(`Suggested directories: ${this._suggestedDirectories.join(', ')}`);
      
      // Inject domain hint into system prompt when confidence is moderate or higher
      if (this._domainResolution.confidence >= 0.5 && this._suggestedDirectories.length > 0) {
        systemPrompt += `\n\n[DOMAIN GUIDANCE] This task is about **${this._domainResolution.primaryDomain.toUpperCase()}** code (${(this._domainResolution.confidence * 100).toFixed(0)}% confidence). You should explore these directories FIRST: ${this._suggestedDirectories.join(', ')}. DO NOT waste time exploring unrelated directories like root, other modules, or unrelated code.`;
      }
    }
    
    const taskType = this.detectTaskType(userInput);
    let contextProfile: ContextProfile | undefined;
    
    if (this.config.context) {
      const defaultProfile = this.config.context.default;
      const taskProfile = this.config.context.tasks?.[taskType];
      contextProfile = this.mergeContextProfiles(defaultProfile, taskProfile);
    }

    const loadedContext = contextProfile ? await this.loadEagerContext(contextProfile, this.config.templateVariables.currentFile) : undefined;
    // Context injection is handled by PromptAssembler's project-context part,
    // not here. loadedContext is kept for loadEagerContext side effects
    // (populating contextProfile for tool selection).
    let contextEnhancedPrompt = systemPrompt;

    // Determine fresh vs resumed conversation BEFORE any state-dependent calls
    const hasExistingHistory = history && history.length > 0;
    const isFreshConversation = forceFreshSession || (!hasExistingHistory && !this._sessionState);

    // Reset state machine and counters BEFORE getTools() so stale state from
    // a previous (errored) session doesn't cause wrong tool filtering.
    if (isFreshConversation) {
      // Reset LLMAdapter injection flags so system prompt and tool protocol are not re‑injected
      if (this.llmAdapter) this.llmAdapter.resetPromptInjectionFlags();
      this.log('Fresh conversation - resetting all state');
      this.stateMachine.reset();
      this._autoReadFiles.clear();
      this._lastSearchFiles = [];
      this._lastSearchIteration = 0;
      this.searchPatternCache.failedSearchCount = 0;
      this.searchPatternCache.lastSearchPattern = null;
      this._autoNudge = null;
      this._consecutiveExplorations = 0;  // Reset exploration counter
      this._consecutiveToolErrors = 0;    // Reset error counter
      this._lastLLMCallTime = 0;          // Reset LLM rate limit timer
      this._lastUserInput = '';
      this._sessionTask = '';
      this._triedStrategies = new Set<string>();
      this._strategyRotationCount = 0;
      this._hasCheckedRunningServers = false;
      this._consecutiveToolCallsWithoutResponse = 0;
      this._consecutiveTextResponsesWithoutToolCalls = 0;
      this._toolCallHistory = [];
      this._setForceActionMode(false);
      this._rateLimitBackoffMultiplier = 1; // Reset rate limit backoff
      this._rateLimitRetries = 0; // Reset rate limit retry counter
      this._llmCallCount = 0; // Reset LLM call counter
      this.llmAdapter.lastKnownPromptTokens = 0; // Reset on fresh conversation
      this.llmAdapter.lastKnownMessageCount = 0;
      this.llmAdapter.lastKnownMessageChars = 0;
      this._contextMeter.markSessionReset(); // Reset ContextMeter for fresh conversation

      // CRITICAL: Reset proxy session on fresh conversation so stale history
      // doesn't teach the model wrong formats (DSML XML, "Calling:", etc.)
      // @anchor:project-context-invalidation Clear the cached project-context
      // block unconditionally (including 'Null' session managers) BEFORE
      // resetting the session, so the new session re-reads fresh
      // AGENTS.md/.i2vision/goal.md from disk.
      this._projectContextBlock = undefined;
      this._fileReadCache.clear();
      this._searchCache.clear();
      if (this.sessionManager && this.sessionManager.name !== 'Null') {
        this.log('Fresh conversation - resetting proxy session');
        await this.sessionManager.resetSession(this.id);
      }
    } else {
      this.log('Resumed conversation - preserving session state');
      // Reset state machine and turn-specific counters, keep session-specific state
      this.stateMachine.reset();
      this._autoNudge = null;
      this._consecutiveToolCallsWithoutResponse = 0;
      this._consecutiveTextResponsesWithoutToolCalls = 0; // Reset misbehavior counter for new user turn
      this._consecutiveExplorations = 0; // Reset exploration counter for new user turn
      this._explorationCapNudged = false;
      this._consecutiveToolErrors = 0; // Reset error counter for new user turn
      this._lastLLMCallTime = 0; // Reset rate limit timer for new user turn
      this._rateLimitBackoffMultiplier = 1; // Reset rate limit backoff for new user turn
      this._rateLimitRetries = 0; // Reset rate limit retry counter for new user turn
      this._llmCallCount = 0; // Reset LLM call counter for new user turn
      this._toolCallHistory = [];
      this._setForceActionMode(false); // Fresh start for new message — don't carry over mode
      this._consecutiveEmptyResponses = 0; // Reset empty-response counter for new user turn
      this._consecutiveMalformedBatches = 0; // 
      this._narrationRecoveryTried = false; // 
      this._forceNonStreamingNext = false; // 
    }

    // When the provider doesn't natively handle tool_calls, embed tool definitions
    // directly in the system prompt so the model knows how to call tools.
    // State machine is now reset to IDLE, so all tools are available.
    const tools = this.getTools(contextProfile?.lazy, this.stateMachine.getToolFilter());
    const caps = this.llmAdapter.providerCapabilities;
    if (caps && !caps.nativeToolCalls && tools.length > 0) {
      contextEnhancedPrompt += '\n\n' + this.formatToolsForSystemPrompt(tools);
    }

    // Build messages array with conversation history
    // OPTIMIZATION #1: Send system prompt only on first call of fresh session
    let messages: LLMMessage[] = [];

    // Add system prompt ONLY if this is a fresh conversation
    if (isFreshConversation) {
      messages.push({ role: 'system', content: contextEnhancedPrompt });
      this.log('System prompt added (fresh conversation only)');
    } else {
      this.log('System prompt skipped (continuing existing conversation)');
    }

    // Inject conversation history if provided.
    // Assistant replies must survive this pass: dropping every text-only
    // assistant turn left the model with only its user prompts, so a follow-up
    // ("go on") was answered as if the earlier request had never been replied
    // to. Tool-call rounds are kept as one compact assistant turn so the model
    // still sees what it did without replaying the whole tool transcript.
    // Every LLM call is stateless — the provider receives only the messages
    // we send, so conversation history must be injected on every turn.
    // (The old skipHistory logic assumed a provider-side session retained
    // earlier turns; that is not true for any wired provider, and dropping
    // history here made continuation turns ("go on") lose all context.)
    // Size of the injected resumed transcript (0 on a fresh conversation).
    // The bloat trim must never cut below this baseline during the turn, or
    // a resumed "go on" loses the exploration grounding it restored.
    // (`@anchor:resume-baseline-cap`)
    let resumedHistoryCount = 0;
    if (history && history.length > 0) {
      this.log(`Injecting ${history.length} historical messages into LLM context`);
      const assembled = AgentBridge.assembleHistory(history);
      resumedHistoryCount = assembled.messages.length;
      // First call of this turn must carry the full restored transcript:
      // tool-turn compaction would collapse it to the last tool round.
      // (`@anchor:resume-compaction-skip`)
      this.llmAdapter.skipNextToolCompaction = true;
      messages.push(...assembled.messages);
      this.log(`  History injected: ${assembled.messages.length} message(s), ${assembled.toolRounds} tool round(s), ${assembled.skippedAssistants} empty assistant message(s) dropped`);
    }

    // Add current user input
    messages.push({ role: 'user', content: userInput });

    // LLMAdapter sends the stable prompt parts only on a cold cache. When they
    // are already cached but no system message reached the provider (session
    // continued, history skipped), reset so the prompt travels with this call.
    if (!isFreshConversation && !messages.some(m => m.role === 'system') && this.llmAdapter.promptPartsCached()) {
      this.log('System prompt absent from continuation - resetting injection cache');
      this.llmAdapter.resetPromptInjectionFlags();
    }

    // NEW TASK FRAMING: On resumed conversations, inject a lightweight system
    // message to signal that this is a fresh user turn, not a continuation of
    // the previous task. This prevents the LLM from anchoring on prior
    // FINAL ANSWER markers in the history.
    if (!isFreshConversation && history && history.length > 0) {
      messages.unshift({
        role: 'system',
        content: 'NEW TASK: User has provided fresh input. Treat this as a new request. Do not reference or continue previous task completions.'
      });
      this.log('Injected NEW TASK framing for resumed conversation');
    }

    // Store original user input for potential misbehavior rebuild.
    // `_sessionTask` keeps the first substantive instruction of the turn: a
    // follow-up ping ("go on") must not become the rebuilt "original task".
    this._lastUserInput = userInput;
    if (!AgentBridge.isFollowUpPing(userInput)) {
      this._sessionTask = userInput;
    } else if (!this._sessionTask) {
      this._sessionTask = userInput;
    }

    let maxIterations = this.config.iterationSettings.maxIterations;
    // Override with VSCode settings if available (highest priority)
    if (this.settingsManager) {
      const settings = this.settingsManager.getSettings();
      this.log(`[DEBUG] Settings manager available, agent settings: ${JSON.stringify(settings.agent)}`);
      if (settings.agent?.maxIterations && settings.agent.maxIterations > 0) {
        maxIterations = settings.agent.maxIterations;
        this.log(`Max iterations overridden by VSCode settings: ${maxIterations}`);
      } else {
        this.log(`[DEBUG] No maxIterations in VSCode settings or value is 0`);
      }
    } else {
      this.log(`[DEBUG] Settings manager is null - using YAML config value: ${maxIterations}`);
    }
    if (typeof maxIterations !== 'number' || maxIterations < 0 || maxIterations > 100) {
      this.log(`[DEBUG] maxIterations ${maxIterations} is invalid, resetting to 20`);
      maxIterations = 20;
    }

    const toolCalls: ToolCall[] = [];
    const toolCallHistory: ToolCallHistory[] = [];
    // Citations returned by server-side (proxy) web search. They arrive on the
    // terminal stream frame, are collected here and forwarded on the `done`
    // chunk so the tab can render a real search card.
    // (`@anchor:server-side-search`)
    let searchSources: Array<{ title?: string; url?: string; snippet?: string }> = [];
    // The card must be built from the terminal chunk while the stream loop
    // still holds it: the `break` below skips the generator's cleanup, so
    // nothing emitted after it is guaranteed to arrive. Reset per iteration.
    // (`@verify:2026-11-16`)
    let terminalSearchChunk: any = null;
    // `server-tools` search is API-decided: the model may answer from its own
    // knowledge without searching. This records that the turn already showed
    // citations, so a later `done`-level card cannot claim otherwise.
    // (`@verify:2026-11-16`)
    let searchCardsEmitted = false;

    let iteration = 0;
    // Reset per-user-turn read cap so the 20-read lifetime limit doesn't
    // accumulate across "go on" continuations (which call executeAgentLoop again).
    this._readFileCount.clear();
    (ToolPipeline as any)._readMtimes?.clear();
    (ToolPipeline as any)._lastReadKey = null;
    (ToolPipeline as any)._sameReadCount = 0;
    
    // Initialize token usage tracking
    // For resumed conversations, try to restore from session state
    if (!isFreshConversation && this._sessionState?.lastTokenUsage) {
      this._lastTokenUsage = this._sessionState.lastTokenUsage;
      this.log(`Restored token usage from session: prompt=${this._lastTokenUsage.prompt}, completion=${this._lastTokenUsage.completion}`);
      // Sync LLMAdapter baseline so token estimates don't start frozen at 0
      // (AC7: prompt estimate must update across iterations, not stay stale).
      this.llmAdapter.lastKnownPromptTokens = this._sessionState.lastTokenUsage.prompt;
      const historyChars = (history || []).reduce((s, m) => s + (m.content?.length || 0), 0);
      this.llmAdapter.lastKnownMessageChars = historyChars;
      this.llmAdapter.lastKnownMessageCount = (history || []).length;

      // Also restore to session manager if compaction is available
      if (this.llmAdapter.providerCapabilities?.contextCompaction && this.sessionManager && this._sessionState.lastTokenUsage) {
        const sessionManagerAny = this.sessionManager as any;
        if (sessionManagerAny.updateTokenUsage) {
          sessionManagerAny.updateTokenUsage(
            this._sessionState.lastTokenUsage.prompt,
            this._sessionState.lastTokenUsage.completion
          );
        }
      }
    } else {
      this._lastTokenUsage = undefined; // Fresh conversation starts with no token usage
    }
    
    while (true) {
      iteration++;
      this._autoNudge = null;
      // These describe the CURRENT assistant turn; they must not leak between
      // iterations or a card from turn N would be re-emitted on turn N+1.
      // (`@verify:2026-11-16`)
      terminalSearchChunk = null;
      searchCardsEmitted = false;
      // Don't reset token usage - it should persist across iterations
      // Only reset at the start of fresh conversations
      
      // CLEANUP: Remove nudges and auto-generated messages from previous iteration
      // Keep only: system prompt, user messages, assistant responses, and RECENT tool results
      messages = messages.filter(m => {
        // Always keep non-nudge messages
        if (!m._isNudge && !m._isAuto) return true;
        
        // Keep user nudges (they're part of conversation history)
        if (m.role === 'user' && m._isNudge) return true;
        
        // Remove assistant nudges and auto-messages from previous iterations
        return false;
      });
      
      // MESSAGE BLOAT PREVENTION (token-aware + anchored):
      // 1. Consult sessionManager.getLimits().maxPromptTokens when available.
      // 2. Always preserve system + first user turn (the task) and the most recent
      //    assistant↔tool pair.
      // 3. Never allow the non-system head to be a dangling `tool` message.
      // 4. On a resumed conversation the cap never drops below the injected
      //    transcript size (+ slack for this turn's live rounds): trimming a
      //    resumed history to the live cap erased the model's grounding and
      //    made "go on" re-explore from scratch. (`@anchor:resume-baseline-cap`)
      const bloatLimits = this.sessionManager?.getLimits?.();
      const tokenBudget = bloatLimits?.maxPromptTokens;
      const MAX_MESSAGES = 8;
      const effectiveCap = resumedHistoryCount > 0
        ? Math.max(MAX_MESSAGES, resumedHistoryCount + 1 + 16)
        : MAX_MESSAGES;
      const overMessageCap = messages.length > effectiveCap;
      let overTokenBudget = false;
      if (tokenBudget && tokenBudget > 0) {
        // Cheap char/4 approximation; ContextMeter only tracks reported usage,
        // it doesn't estimate prompt size ahead of the call.
        const approxChars = messages.reduce((sum, m) => {
          const c = (m as any).content;
          if (typeof c === 'string') return sum + c.length;
          if (Array.isArray(c)) return sum + c.reduce((s: number, part: any) => s + (typeof part?.text === 'string' ? part.text.length : 0), 0);
          return sum;
        }, 0);
        overTokenBudget = approxChars / 4 > tokenBudget;
      }
      if (overMessageCap || overTokenBudget) {
        // Token-budget overflow still trims to the live cap; message-count
        // overflow trims to the resume baseline (see effectiveCap above).
        messages = AgentBridge.trimMessagesToCap(
          messages,
          overTokenBudget ? MAX_MESSAGES : effectiveCap,
        );
        this.log(
          `Message bloat prevention: trimmed to ${messages.length} messages ` +
          `(tokenAware=${!!tokenBudget}, cap=${overTokenBudget ? MAX_MESSAGES : effectiveCap}, resumed=${resumedHistoryCount})`
        );
      }
      
      this.stateMachine.incrementIteration();
      
      // STATE: INTENT - Classify user intent
      if (iteration === 1) {
        // On a resumed conversation that was saved mid-flow (e.g. EXPLORING),
        // preserve the restored phase + intent instead of re-classifying as
        // default and restarting from REASONING.
        if (this.stateMachine.state !== AgentState.IDLE) {
          this.log(
            `Resuming in state=${this.stateMachine.state} ` +
            `(intent=${this.stateMachine.context.intentType}, ` +
            `iteration=${this.stateMachine.context.iteration})`
          );
        } else {
          const userInputResult = this.stateMachine.dispatch(AgentEvent.USER_INPUT);
          this.logStateTransition(AgentState.IDLE, this.stateMachine.state, AgentEvent.USER_INPUT, `Starting new task`);
          
          const intentResult = this.stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, { 
            intentType: taskType,
            taskDescription: userInput,
          });
          this.logStateTransition(AgentState.INTENT, this.stateMachine.state, AgentEvent.INTENT_CLASSIFIED, `Intent: ${taskType}`);
          
          if (options.streaming) {
            yield { type: 'thinking', message: `Understanding task: ${taskType}`, timestamp: Date.now() };
          }
        }
      }
      
      // Check iteration limits
      if (iteration >= maxIterations) {
        const failureResult = this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
        this.logStateTransition(this.stateMachine.state, failureResult.state, AgentEvent.MAX_ITERATIONS, `Max iterations reached: ${iteration}/${maxIterations}`);
        this.log(`Agent stopped: Reached maximum iterations (${iteration})`, 'info');
        
        // Provide helpful summary instead of negative error message
        const toolSummary = this._toolCallHistory.length > 0 
          ? `Completed ${this._toolCallHistory.length} tool operations: ${[...new Set(this._toolCallHistory.map(t => t.toolName))].join(', ')}`
          : 'No tools were executed';
        
        if (options.streaming) {
          yield { type: 'text', text: `ℹ️ Agent reached maximum iterations (${maxIterations})`, timestamp: Date.now() };
          yield { 
            type: 'text', 
            text: `📋 TASK SUMMARY: ${toolSummary}`, 
            timestamp: Date.now() 
          };
          yield { 
            type: 'text',
            text: `⚠️ Task hit iteration limit (${maxIterations}) - not all changes may have been applied. Use "continue" to resume.`,
            timestamp: Date.now() 
          };
          yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: maxIterations };
        }
        return;
      }
      
      // TERMINAL STATE CHECK: If the state machine is in a terminal state (FAILED),
      // break out of the loop instead of continuing to call the LLM.
      // Hard stops dispatch MAX_ITERATIONS → FAILED, but then `continue` keeps
      // the loop running, causing repeated LLM calls that re-trigger the same
      // detection logic in an infinite cycle.
      if (this.stateMachine.state === AgentState.FAILED) {
        this.log(`Agent stopped: State machine is in FAILED state after hard stop`, 'info');
        if (options.streaming) {
          yield { type: 'text', text: `❌ Task failed: session terminated due to repeated issues.`, timestamp: Date.now() };
          yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: iteration };
        }
        return;
      }
      if (this.stateMachine.isPlanLoopStuck()) {
        this.log('Plan loop detected - forcing tool usage');
        this._strategyRotationCount++;
        
        // Strategy rotation on repeated failures
        if (this._strategyRotationCount >= 2) {
          const strategies = [
            'Read the file and look for structural issues (mismatched brackets, missing imports, syntax errors)',
            'List the directory and check if related files have changed',
            'Run the build to see the full error output',
            'Check git diff to see what changed recently',
            'Search for similar patterns in other files that work correctly',
            'Read the file from the beginning, not just the error area',
            'Look at the imports and dependencies - something might be missing',
            'Check if there are TypeScript/Kotlin type errors in the file'
          ];
          
          const unusedStrategy = Array.from(strategies).find(s => !this._triedStrategies.has(s));
          
          if (unusedStrategy) {
            this._triedStrategies.add(unusedStrategy);
            this.log(`Strategy rotation: trying "${unusedStrategy}"`);
            messages.push({
              role: 'user',
              content: `Your current approach isn't working. Try a different strategy: ${unusedStrategy}`,
              _isNudge: true
            });
            continue; // Skip to next iteration with new strategy
          } else {
            this.log('All strategies exhausted - asking user for guidance');
            messages.push({
              role: 'user',
              content: 'Multiple approaches have failed. Please explain what you tried so far and ask the user for guidance on how to proceed.',
              _isNudge: true
            });
            continue;
          }
        }
      }
      this.currentIteration = iteration;

      // STATE: PLAN - Get tools based on current state
      const tools = this.getTools(contextProfile?.lazy, this.stateMachine.getToolFilter());
      const _offeredToolNames = tools.map(t => (t as any).function?.name ?? (t as any).name ?? '');
      
      // AUTO-FIX WORKFLOW (when in build-fix cycle with pending fixes)
      const smCtx = this.stateMachine.context;
      if (smCtx.pendingFixes && smCtx.pendingFixes.length > 0) {
        const filesToRead = [...smCtx.pendingFixes];
        smCtx.pendingFixes = [];
        
        for (const file of filesToRead) {
          const cleanPath = file.replace(/^(e:\/\/\/|file:\/\/\/)/, '');
          const normalizedPath = cleanPath.toLowerCase();
          if (this._autoReadFiles.has(normalizedPath)) continue;
          
          try {
            const autoCallId = `call_auto_read_${Date.now()}_${this._autoReadFiles.size}`;
            const result = await this.executeTool({ id: autoCallId, name: 'read_file', arguments: { path: cleanPath } });
            this._autoReadFiles.add(normalizedPath);
            // The assistant turn must carry the matching `tool_calls` entry —
            // otherwise the official DeepSeek API rejects the request with 400.
            // (`@anchor:tool-call-round-trip`)
            messages.push({
              role: 'assistant',
              content: `Reading ${cleanPath} to understand the compilation error.`,
              tool_calls: [{ id: autoCallId, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: cleanPath }) } }],
            });
            messages.push({ role: 'tool', content: `[AUTO-READ] ${cleanPath}:\n${result.result?.substring(0, 3000) || result.error}`, tool_call_id: autoCallId });
          } catch (e: any) {
            messages.push({ role: 'user', content: `[AUTO-READ ERROR] ${cleanPath}: ${e.message}`, _isAuto: true });
          }
        }
        
        const compilerErrors = smCtx.lastBuildErrors.split('\n').filter(l => l.includes('.kt:') || l.includes('.java:') || l.includes('Unresolved reference')).slice(0, 10);
        const fileList = filesToRead.slice(0, 5).map(f => `${path.basename(f)} → ${f}`).join('\n  ');
        const examplePath = filesToRead[0] || 'path/to/File.kt';

        messages.push({
          role: 'user',
          content: `I've automatically read the failing files. 

**COMPILATION ERRORS:**
${compilerErrors.map(e => `- ${e}`).join('\n') || '(see build output)'}

**FILES TO FIX:**
  ${fileList}

**USE apply_edits NOW:**
\`\`\`json
{
  "path": "${examplePath}",
  "edits": [
    { "search": "broken code", "replace": "fixed code" }
  ]
}
\`\`\`

DO NOT re-run build. DO NOT read more files. Call apply_edits NOW.`,
          _isNudge: true
        });
      }

      // FORCED BUILD VERIFICATION (after consecutive successful edits)
      if (this.stateMachine.shouldForceBuild()) {
        const editCount = smCtx.consecutiveEdits;
        this.log(`Consecutive edits (${editCount}) - forcing build verification`);
        smCtx.consecutiveEdits = 0;
        smCtx.pendingFixes = [];

        const buildCmd = this.commandExecutor.getDefaultCompileCommand();

        try {
          const buildCallId = `call_auto_build_${Date.now()}`;
          const buildResult = await this.executeTool({ id: buildCallId, name: 'run_terminal', arguments: { command: buildCmd, workingDir: this.workspaceRoot } });
          const buildOutput = buildResult.result || buildResult.error || 'No output';
          // Matching assistant `tool_calls` is mandatory for the tool result to
          // be accepted by the official API. (`@anchor:tool-call-round-trip`)
          messages.push({
            role: 'assistant',
            content: 'Running the build to verify the edits.',
            tool_calls: [{ id: buildCallId, type: 'function', function: { name: 'run_terminal', arguments: JSON.stringify({ command: buildCmd, workingDir: this.workspaceRoot }) } }],
          });
          messages.push({ role: 'tool', content: `[AUTO BUILD VERIFICATION]\n${buildOutput}`, tool_call_id: buildCallId });
          messages.push({ role: 'user', content: 'Build verification complete. Review results. If build passed, task is complete. If errors, fix them.', _isNudge: true });
          continue;
        } catch (e: any) {
          messages.push({ role: 'user', content: `Build verification failed to run: ${e.message}`, _isAuto: true });
        }

        
      }

      if (options.streaming && iteration > 0) yield { type: 'thinking', message: `Processing... (step ${iteration})`, timestamp: Date.now(), iteration: this.currentIteration };

      // INJECT PENDING MESSAGES (auto-context, auto-fix, etc.)
      const pendingMessages = this.sessionBridge.pendingMessages;
      if (pendingMessages && pendingMessages.length > 0) {
        messages.push(...pendingMessages);
        this.log(`Injected ${pendingMessages.length} pending message(s) into conversation`);
        this.sessionBridge.pendingMessages = []; // Clear after injection
      }

      // TOKEN BUDGET CHECK: Use ContextMeter for comprehensive limit detection,
      // falling back to estimateTokens when no LLM-reported usage exists yet.
      const meterSummary = this._contextMeter.getUsageSummary();
      const estimatedTokens = meterSummary.tokens.used > 0
        ? meterSummary.tokens.used
        : this.estimateTokens(messages);
      const tokenUsagePercent = (estimatedTokens / this.config.model.contextLength) * 100;
      if (tokenUsagePercent > 50) {
        this.log(`Token usage: ${estimatedTokens.toLocaleString()} / ${this.config.model.contextLength.toLocaleString()} (${tokenUsagePercent.toFixed(1)}%) [${meterSummary.status}]`);
      }
      // Only trim based on TOKEN usage, not message count or TTL.
      // isNearLimit() ORs all three metrics, which causes false "token warning"
      // when message count or TTL exceeds 80% but tokens are at 1-2%.
      const tokenNearLimit = meterSummary.tokens.used > 0
        ? meterSummary.tokens.percentage >= 80
        : estimatedTokens > this.config.model.contextLength * 0.8;
      if (tokenNearLimit) {
        this.log(`Token warning: ${estimatedTokens} exceeds 80% of context window - summarizing old messages`);
        let trimmedMessages = messages;
        try {
          trimmedMessages = await withTimeout(this.trimMessagesToBudget(messages, 0.75), 20_000, 'trimMessagesToBudget (summarization)');
        } catch (e: any) {
          this.log(`⚠️ ${e.message} — continuing with untrimmed messages`);
        }
        if (trimmedMessages.length < messages.length) {
          this.log(`Messages trimmed: ${messages.length} → ${trimmedMessages.length} (saved ~${this.estimateTokens(messages) - this.estimateTokens(trimmedMessages)} tokens)`);
          messages = trimmedMessages;
          // Invalidate baseline so next estimate uses a fresh full count
          this.llmAdapter.lastKnownPromptTokens = 0;
          this.llmAdapter.lastKnownMessageCount = 0;
          this.llmAdapter.lastKnownMessageChars = 0;
          this.log('Token baseline reset after trimming');
        }
      }

      // SESSION MANAGEMENT: Sync, health check, compaction, and context exhaustion
      // Sync + health check require sessionManagement
      // Compaction + exhaustion tracking require contextCompaction
      const sessionCaps = this.llmAdapter.providerCapabilities;

      if (this.sessionManager && this.sessionManager.name !== 'Null') {
        if (iteration === 1) {
          // SKIP sync on fresh conversations: resetSession() already cleared
          // local state above, and syncing from the proxy would re-discover the
          // old session by agent ID, defeating the purpose of a new chat.
          if (isFreshConversation) {
            this.log('Skipping session sync — fresh conversation, using reset state');
          } else {
            try {
              await withTimeout(this.sessionManager.syncSession(this.id), 8_000, 'sessionManager.syncSession');
            } catch (e: any) {
              this.log(`⚠️ ${e.message} — skipping sync, continuing with local state`);
            }
            const sessionState = this.sessionManager.getSessionState();
            if (sessionState) {
              this.log(`Session ${sessionState.id || 'new'} — ${sessionState.messageCount} msgs, ${Math.round((Date.now() - sessionState.createdAt) / 60000)} min old`);
            }
          }
        }

        // Proactive health check and reset (first iteration only — proxy doesn't change mid-task)
        if (iteration === 1) {
          let health: { healthy: boolean; warnings: string[] };
          try {
            health = await withTimeout(this.sessionManager.checkHealth(), 8_000, 'sessionManager.checkHealth');
          } catch (e: any) {
            this.log(`⚠️ ${e.message} — assuming healthy, skipping reset`);
            health = { healthy: true, warnings: [`checkHealth timed out`] };
          }
          if (!health.healthy) {
            this.log(`Session unhealthy: ${health.warnings.join('; ')}`);
            let resetOk = false;
            try {
              resetOk = await withTimeout(this.sessionManager.resetSession(this.id), 8_000, 'sessionManager.resetSession (health)');
            } catch (e: any) {
              this.log(`⚠️ ${e.message} — skipping reset`);
            }
            if (resetOk) {
              this.log('Session reset due to health check failure');
            }
          }
        }
      }

      // Context compaction: delegate to session manager when supported,
      // otherwise rely on AgentBridge's own trimMessagesToBudget (done above)
      if (sessionCaps?.contextCompaction && this.sessionManager) {
        try {
          messages = await withTimeout(this.sessionManager.manageMessages(messages), 10_000, 'sessionManager.manageMessages (contextCompaction)');
        } catch (e: any) {
          this.log(`⚠️ ${e.message} — continuing with untrimmed messages`);
        }

        // Check for context exhaustion (provider-specific token tracking)
        const sessionManagerAny = this.sessionManager as any;
        const isExhausted = sessionManagerAny.isContextExhausted ? sessionManagerAny.isContextExhausted() : false;
        if (isExhausted) {
          this.log('Context exhaustion detected - triggering automatic session reset');
          yield { type: 'thinking', message: 'Context limit reached - resetting session for stability', timestamp: Date.now() };
          let resetOk = false;
          try {
            resetOk = await withTimeout(sessionManagerAny.resetSession(this.id, 'token_limit'), 8_000, 'sessionManager.resetSession (token_limit)');
          } catch (e: any) {
            this.log(`⚠️ ${e.message} — skipping reset`);
          }
          if (resetOk) {
            this.log('Session reset successfully due to context exhaustion');
            // Clear token tracking after reset
            this.llmAdapter.lastKnownPromptTokens = 0;
          } else {
            this.log('Session reset failed - continuing with current context');
          }
        }
      }

      let responseText = '';
      // True when `responseText` was filled ONLY from the model's reasoning trace
      // because the provider returned empty `content` (a reasoning model that
      // narrated instead of acting). Such a turn is NOT a final answer: the
      // REASONING completion gate must treat it as narration and nudge for a tool
      // call rather than ending the turn. (`@anchor:reasoning-only-answer`)
      let responseIsReasoningOnly = false;
      let streamingToolCalls: LLMToolCall[] = [];
      // @task:T23 — Tool call IDs already started via `tool_call_started` during
      // streaming (bare JSON/YAML detection). Prevents duplicate `tool_start`
      // cards when the same calls are re-emitted at EXECUTE time (line 3053).
      let startedToolCallIds = new Set<string>();
      let textBuffer: string[] = [];
      let textAlreadyStreamed = false;
      // @task:T23 — true once this iteration forwarded at least one non-terminal
      // `text` delta downstream. A terminal chunk that repeats the body would
      // append the whole answer a second time.
      let textDeltasForwarded = false;
      // Reasoning deltas are streamed to the webview as they arrive;
      // a terminal chunk that repeats the full reasoning trace would render a
      // second, duplicate REASONING card. Track delta delivery so the terminal
      // echo can be suppressed, mirroring `textDeltasForwarded`.
      // (`@anchor:reasoning-dedupe`)
      let reasoningDeltasForwarded = false;
      let toolCallDetected = false;
      // @task:T23 — When the provider supports native tool calls, text-format
      // detection (bare JSON, YAML call_list, tool_call:) is unnecessary and
      // causes duplicate `tool_call_started` cards (one from text detection,
      // one from native call execution). Skip it.
      // Per-model capability: prompt-channel models always need text-format
      // detection even when the provider transport reports native calls.
      let skipTextFormatDetection = Boolean(getToolingChannel(getProviderProfile(this.config.model.provider), this.config.model.id) === 'native');
      let streamBuffer = '';
      // Reasoning produced by THIS iteration, kept so it can be attached to the
      // assistant history message (DeepSeek requires the round-trip when tools
      // are sent). (`@anchor:reasoning-round-trip`)
      let iterationReasoning = '';
      // Server-tool blocks produced by THIS iteration. They belong to the same
      // assistant turn as `iterationReasoning` and are echoed back verbatim on
      // the next request. (`@verify:2026-11-16`)
      let iterationServerToolBlocks: { server_tool_calls?: any[]; annotations?: any[] } = {};

      // UNIFIED MESSAGE PREPARATION: Apply compactToolTurnMessages to reduce
      // conversation history to the minimal tool-response turn before ANY LLM call.
      // This ensures both streaming and non-streaming paths send the same compacted messages.
      // Only compact when message count is growing large — compacting on every call
      // destroys conversation context prematurely (11→3 messages loses all prior turns).
      const hasToolResults = messages.some(m => m.role === 'tool');
      const MSG_COMPACT_THRESHOLD = 16; // Only compact above this to preserve context
      // Never compact tool turns during a resumed turn (any iteration): the
      // injected transcript IS the context, and collapsing it after the
      // first call still loses the grounding (84→4 observed). Growth stays
      // bounded by the resume-baseline bloat trim at the loop top.
      // (`@anchor:resume-compaction-skip`)
      const isResumedTurn = resumedHistoryCount > 0;
      this.llmAdapter.skipNextToolCompaction = isResumedTurn;
      if (hasToolResults && messages.length > MSG_COMPACT_THRESHOLD && !isResumedTurn) {
        const compacted = this.llmAdapter.compactToolTurnMessages(messages);
        if (compacted.length < messages.length) {
          this.log(`[MSG COMPACT] ${messages.length} → ${compacted.length} messages (tool turn compaction)`);
          messages = compacted;
        }
      }

      // TRANSPORT STREAMING: SSE parser now extracts tool_calls from delta.tool_calls,
      // so streaming works for tool-only responses. Only skip streaming after repeated
      // tool-only responses as a safety net for providers that don't stream tool calls.
      const isToolOnlyLikely = this._consecutiveToolCallsWithoutResponse >= 3;
      // If the provider declares streaming unsupported (e.g. Atria-Dawn puts
      // reasoning in a private channel and leaves content empty), always use the
      // non-streaming path which returns the full message in one shot.
      const useStreaming = options.streaming
        && this.llmAdapter.providerCapabilities?.streaming !== false
        && !isToolOnlyLikely
        // narration recovery: one non-streaming iteration (complete
        // message.tool_calls via a different gateway code path) to break a
        // reasoning-only streak. Consumed immediately.
        && !this._forceNonStreamingNext;
      this._forceNonStreamingNext = false;
      
      if (useStreaming) {
        this.log(`loop iteration ${iteration}: calling LLM (msgs=${messages.length}, tools=${tools?.length || 0})`);
        const rawResponse = await this.callLLMStreaming(messages, tools);
        this.log(`loop iteration ${iteration}: LLM returned (${typeof rawResponse})`);
        
        // Check if response is actually an AsyncGenerator (streaming supported)
        const isAsyncGenerator = rawResponse && typeof (rawResponse as any)[Symbol.asyncIterator] === 'function';
        // Decisive diagnostic: distinguishes "provider returned a plain object"
        // (no stream => no reasoning/text cards) from "generator not iterated".
        this.log(`loop iteration ${iteration}: isAsyncGenerator=${isAsyncGenerator} ctor=${(rawResponse as any)?.constructor?.name} keys=${rawResponse ? Object.keys(rawResponse as any).join(',') : 'null'}`);

        // Streaming works for this provider — reset the tool-only safety counter so it
        // never trips the streaming latch. The counter exists for providers that DON'T
        // stream tool calls; a provider that returns a working generator is by definition
        // fine, and disabling streaming would also suppress the reasoning channel (which
        // rides on the stream). Without this reset, a normal tool-calling loop increments
        // the counter every iteration and streaming gets killed after ~3 steps.
        if (isAsyncGenerator) {
          this._consecutiveToolCallsWithoutResponse = 0;
        }

        if (!isAsyncGenerator) {
          // Response is a plain object — either an error or the provider sent a complete
          // response without streaming support. Use it directly; do NOT retry with stream=false.
          const plainResponse = rawResponse as LLMResponse;
          responseText = plainResponse.content;
          let reasoningText = (plainResponse as any).reasoning || '';
          if (reasoningText) {
            iterationReasoning = reasoningText;
            yield { type: 'reasoning', reasoning: reasoningText, timestamp: Date.now() };
            yield { type: 'thinkingChunk', text: reasoningText, timestamp: Date.now() };
            yield { type: 'thinkingComplete', timestamp: Date.now() };
          }
          streamingToolCalls = plainResponse.toolCalls?.map(tc => ({ id: tc.id, name: tc.name, arguments: AgentBridge.normalizeToolArguments(tc.arguments) })) || [];
          if (Array.isArray(plainResponse.sources) && plainResponse.sources.length > 0) {
            searchSources = plainResponse.sources;
          }
          // Server-tool search (`deepseek_web_search`) surfaces sources on
          // `server_tool_calls[]` / `annotations[]`, not `sources`. Fold them
          // into the search-card path. (`@verify:2026-11-16`)
          {
            const stSources = this.extractServerToolSources(plainResponse as any);
            if (stSources.length > 0) searchSources = stSources;
            iterationServerToolBlocks = {
              ...(Array.isArray((plainResponse as any).server_tool_calls)
                ? { server_tool_calls: (plainResponse as any).server_tool_calls }
                : {}),
              ...(Array.isArray((plainResponse as any).annotations)
                ? { annotations: (plainResponse as any).annotations }
                : {}),
            };
          }
          // Carry forward token usage from the response
          if (plainResponse.tokenUsage) {
            this._lastTokenUsage = plainResponse.tokenUsage;
            this.llmAdapter.lastKnownPromptTokens = plainResponse.tokenUsage.prompt;
            
            // Update session manager token tracking (only when contextCompaction is supported)
            if (this.llmAdapter.providerCapabilities?.contextCompaction && this.sessionManager) {
              const sessionManagerAny = this.sessionManager as any;
              if (sessionManagerAny.updateTokenUsage) {
                sessionManagerAny.updateTokenUsage(
                  plainResponse.tokenUsage.prompt,
                  plainResponse.tokenUsage.completion
                );
              }
            }
          } else {
            const promptTokens = this.estimateTokens(messages);
            const completionTokens = Math.ceil(responseText.length / 4);
            this._lastTokenUsage = { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens };
            this.llmAdapter.lastKnownPromptTokens = promptTokens;
            this.log(`Estimated token usage (non-streaming): prompt=${promptTokens}, completion=${completionTokens}`);
          }
          this.llmAdapter.lastKnownMessageCount = messages.length;
          this.llmAdapter.lastKnownMessageChars = messages.reduce((s, m) => s + m.content.length, 0);
        } else {
          const streamResponse = rawResponse as AsyncGenerator<LLMChunk>;
          // ADAPTIVE STREAM TIMEOUT: Reduce timeout after consecutive empty
          // responses so we fall back to non-streaming sooner instead of
          // waiting the full 30s on a flaky proxy.
          const baseTimeoutMs = (this.config.streaming?.streamChunkTimeoutSeconds || 30) * 1000;
          const adaptiveTimeoutMs = Math.max(
            5000,
            Math.floor(baseTimeoutMs / (1 + this._consecutiveEmptyResponses * 0.5))
          );
          const timedStream = this.withStreamTimeout(streamResponse, adaptiveTimeoutMs);
          // DSML suppression is per-response state: a block never spans LLM
          // iterations, so reset it here. Persisting it across iterations
          // left _dsmlSuppress stuck true after the first tool call and
          // suppressed all later prose streaming in the turn.
          this._dsmlSuppress = false;
          this._dsmlClosed = false;
          this._dsmlBuf = '';
          this._dsmlFillerChunks = 0;
          let reasoningCaptured = false; let gotAnything = false;
          let thinkingStreamed = false;
          let _chunkDiagCount = 0;
          for await (const chunk of timedStream) {
            // if (_chunkDiagCount++ < 5) {
            //   this.log(`[STREAM-DIAG] chunk#${_chunkDiagCount} keys=${Object.keys(chunk as any).join(',')} reasoningLen=${(chunk as any).reasoning?.length ?? 0} textLen=${(chunk as any).text?.length ?? 0} toolCalls=${Array.isArray((chunk as any).toolCalls) ? (chunk as any).toolCalls.length : 0}`);
            // }
            if (chunk.reasoning) {
              // Reasoning is streamed output but does NOT count as productive
              // content for the empty-response check: a reasoning-only stream
              // yields no text and no tool calls, so the non-streaming fallback
              // must still be able to run. (`@anchor:reasoning-not-productive`)
              // @anchor:reasoning-dedupe — Skip the terminal aggregated echo
              // when the same reasoning was already delivered as deltas
              // (doubled REASONING card).
              const reasoningEcho = chunk.done === true && reasoningDeltasForwarded;
              if (!reasoningEcho) {
                iterationReasoning += chunk.reasoning;
                yield { type: 'reasoning', reasoning: chunk.reasoning, timestamp: Date.now() };
                yield { type: 'thinkingChunk', text: chunk.reasoning, timestamp: Date.now() };
                thinkingStreamed = true;
                if (chunk.done !== true) reasoningDeltasForwarded = true;
              }
            }
            // @task:T23 — a terminal chunk that repeats text already delivered
            // as deltas would be appended to the answer buffer twice, which
            // showed the same answer split across duplicate result cards.
            const terminalEcho = chunk.done === true && textDeltasForwarded;
            if (chunk.text && chunk.text.trim().length > 0 && !terminalEcho) {
              gotAnything = true;
              responseText += chunk.text;
              textBuffer.push(chunk.text);
              if (chunk.done !== true) textDeltasForwarded = true;
              // DSML-aware streaming gate: track whether we are inside a DSML
              // block so raw tag filler (</｜｜DSML｜｜>, <｜｜DSML｜｜ invoke> ...) is
              // never forwarded to the webview. See _dsmlDepth/_dsmlFillerRun.
              this._trackDsml(chunk.text);
              // EARLY-ABORT: if the outer DSML close tag has already been seen and
              // the model is now just re-emitting close-tag filler (tokenizer
              // repetition loop), stop reading the upstream stream immediately.
              // The buffered responseText already contains the real invoke blocks.
              if (this._dsmlSuppress && this._stripDsml(chunk.text).length === 0) {
                this._dsmlFillerChunks = (this._dsmlFillerChunks || 0) + 1;
                if (this._dsmlFillerChunks >= 12) {
                  this.log('DSML filler repetition detected — aborting upstream stream early');
                  break;
                }
              } else {
                this._dsmlFillerChunks = 0;
              }
              
              // Capture reasoning before tool calls
              if (!reasoningCaptured && !toolCallDetected) {
                streamBuffer += chunk.text;
                // Flow logic: detect bare JSON tool-call objects written as text
                // instead of native function calls. Yield them as tool_call_started
                // so they render as tool cards in the UI, not as streaming text.
                // When the buffer contains the start of a tool JSON object
                // (`{"name"`), hold back text emission until complete objects
                // resolve — otherwise partial tool JSON leaks into the streaming
                // card. `"arguments"` may arrive in a later chunk, so trigger on
                // `{"name"` alone and let brace-balancing find complete objects.
                const looksLikeToolJsonStart = /{\s*"name"\s*:/i.test(streamBuffer);
                // Claude-style <tool_call> wrapper (Atria-Dawn) — the JSON may be
                // a bare name/arguments object OR a `toolname{...}` prefix form.
                const looksLikeTaggedCall = /<\s*tool_call\b/i.test(streamBuffer);
                const hasToolJsonPatterns = looksLikeToolJsonStart || looksLikeTaggedCall || streamBuffer.includes('"arguments"');
                if (!skipTextFormatDetection && hasToolJsonPatterns) {
                  const bare = this.extractBareToolCallsFromStreamBuffer(streamBuffer);
                  if (bare) {
                    toolCallDetected = true;
                    if (bare.textBefore.trim()) {
                      const clean = this._stripDsml(bare.textBefore.trim());
                      if (clean && !this._dsmlSuppress) yield { type: 'text', text: clean, timestamp: Date.now() };
                    }
                    for (const tc of bare.toolCalls) {
                      streamingToolCalls.push(tc);
                      startedToolCallIds.add(tc.id);
                      yield { type: 'tool_call_started', toolName: tc.name, args: tc.arguments, timestamp: Date.now() } as AgentChunk;
                    }
                    streamBuffer = bare.remaining;
                    textAlreadyStreamed = true;
                  } else if (looksLikeTaggedCall && /\{[\s\S]*\}/.test(streamBuffer)) {
                    // Tagged call whose payload is a prefix form (no "name"):
                    // the bare extractor needs "name", so run the full text
                    // parser (tag-strip + brace + prefix) on the buffer.
                    const parsed = this.parseToolCallsFromText(streamBuffer, iteration);
                    if (parsed.length > 0) {
                      toolCallDetected = true;
                      for (const tc of parsed) {
                        streamingToolCalls.push(tc);
                        startedToolCallIds.add(tc.id);
                        yield { type: 'tool_call_started', toolName: tc.name, args: tc.arguments, timestamp: Date.now() } as AgentChunk;
                      }
                      streamBuffer = '';
                      textAlreadyStreamed = true;
                    } else if (streamBuffer.length > 500) {
                      const clean = this._stripDsml(streamBuffer.trim());
                      if (clean && !this._dsmlSuppress) yield { type: 'text', text: clean, timestamp: Date.now() };
                      streamBuffer = '';
                      textAlreadyStreamed = true;
                    }
                  } else if (streamBuffer.length > 500) {
                    // Safety valve: tool-JSON start present but no complete
                    // object after 500 chars — likely natural language discussing
                    // JSON, not a tool call. Emit as text to avoid indefinite
                    // buffering.
                    const clean = this._stripDsml(streamBuffer.trim());
                    if (clean && !this._dsmlSuppress) yield { type: 'text', text: clean, timestamp: Date.now() };
                    streamBuffer = '';
                    textAlreadyStreamed = true;
                  }
                  // else: keep buffering — JSON may be split across chunks; do NOT emit text yet.
                }
                // Detect YAML `call_list:` text-format tool calls so they never
                // leak into streaming cards. Hold back text until complete
                // entries (name + at least one argument) resolve.
                if (!skipTextFormatDetection && !toolCallDetected && !hasToolJsonPatterns && streamBuffer.includes('call_list')) {
                  const yaml = this.extractYamlToolCallsFromStreamBuffer(streamBuffer);
                  if (yaml) {
                    toolCallDetected = true;
                    if (yaml.textBefore.trim()) {
                      const clean = this._stripDsml(yaml.textBefore.trim());
                      if (clean && !this._dsmlSuppress) yield { type: 'text', text: clean, timestamp: Date.now() };
                    }
                    for (const tc of yaml.toolCalls) {
                      streamingToolCalls.push(tc);
                      startedToolCallIds.add(tc.id);
                      yield { type: 'tool_call_started', toolName: tc.name, args: tc.arguments, timestamp: Date.now() } as AgentChunk;
                    }
                    streamBuffer = yaml.remaining;
                    textAlreadyStreamed = true;
                  } else if (streamBuffer.length > 500) {
                    // Safety valve: call_list present but no complete entry
                    // after 500 chars — likely natural language, not a tool call.
                    const clean = this._stripDsml(streamBuffer.trim());
                    if (clean && !this._dsmlSuppress) yield { type: 'text', text: clean, timestamp: Date.now() };
                    streamBuffer = '';
                    textAlreadyStreamed = true;
                  }
                  // else: keep buffering — YAML may be split across chunks.
                }
                // Detect both `tool_call:` (singular object) and `tool_calls:` (plural array)
                // prompt-channel formats so the JSON is not forwarded as text.
                if (!skipTextFormatDetection && !toolCallDetected && !hasToolJsonPatterns) {
                  const toolCallIdx = streamBuffer.indexOf('tool_call:');
                  const toolCallsIdx = streamBuffer.indexOf('tool_calls:');
                  let triggerIdx = -1;
                  let triggerLen = 0;
                  if (toolCallIdx !== -1 && toolCallsIdx !== -1) {
                    triggerIdx = Math.min(toolCallIdx, toolCallsIdx);
                    triggerLen = triggerIdx === toolCallIdx ? 10 : 11;
                  } else if (toolCallIdx !== -1) {
                    triggerIdx = toolCallIdx;
                    triggerLen = 10;
                  } else if (toolCallsIdx !== -1) {
                    triggerIdx = toolCallsIdx;
                    triggerLen = 11;
                  }
                  if (triggerIdx !== -1) {
                    toolCallDetected = true;
                    const beforeToolCall = streamBuffer.substring(0, triggerIdx).trim();
                    // Extract and emit reasoning
                    const reasoningText = this.extractReasoning('reasoning: ' + beforeToolCall);
                    if (reasoningText) {
                      yield { type: 'reasoning', reasoning: reasoningText, timestamp: Date.now() };
                    }
                    if (beforeToolCall) {
                      textAlreadyStreamed = true;
                      const clean = this._stripDsml(beforeToolCall);
                      if (clean) yield { type: 'text', text: clean, timestamp: Date.now() };
                    }
                    streamBuffer = '';
                  } else if (streamBuffer.length > 20) {
                    const safeLength = streamBuffer.length - 10;
                    const textToStream = streamBuffer.substring(0, safeLength);
                    streamBuffer = streamBuffer.substring(safeLength);
                    if (textToStream) {
                      textAlreadyStreamed = true;
                      // Suppress tag filler while inside a DSML block.
                      if (!this._dsmlSuppress) {
                        const clean = this._stripDsml(textToStream);
                        if (clean) yield { type: 'text', text: clean, timestamp: Date.now() };
                      }
                    }
                  }
                }
              }
            }
            if (chunk.toolCalls && chunk.toolCalls.length > 0) {
              gotAnything = true;
              // When YAML call_list was already detected in the text buffer,
              // native calls are empty-arg duplicates from a provider that
              // cannot parse YAML — skip them to avoid duplicate execution.
              if (!toolCallDetected) {
                streamingToolCalls = chunk.toolCalls.map((tc: any) => ({
                  id: tc.id,
                  name: tc.name,
                  arguments: AgentBridge.normalizeToolArguments(tc.arguments),
                }));
              }
            }
            // A provider may put the flattened citations on the terminal chunk
            // (`sources`) instead of `server_tool_calls[]`. Take them whenever
            // search is on, so the card and history work without the `done`
            // branch. (`@verify:2026-11-16`)
            if (this.config.model.searchEnabled && Array.isArray((chunk as any).sources) && (chunk as any).sources.length > 0) {
              searchSources = (chunk as any).sources;
            }
            if (chunk.tokenUsage) {
              this._lastTokenUsage = chunk.tokenUsage;
              this.llmAdapter.lastKnownPromptTokens = chunk.tokenUsage.prompt;
              
              // Update session manager token tracking (only when contextCompaction is supported)
              if (this.llmAdapter.providerCapabilities?.contextCompaction && this.sessionManager) {
                const sessionManagerAny = this.sessionManager as any;
                if (sessionManagerAny.updateTokenUsage) {
                  sessionManagerAny.updateTokenUsage(
                    chunk.tokenUsage.prompt,
                    chunk.tokenUsage.completion
                  );
                }
              }
            }
            if (chunk.done) {
              terminalSearchChunk = chunk;
              // The terminal chunk is the last one: after it there
              // is no client tool call to render. When search is enabled AND the
              // provider profile declares a search backend, surface a
              // web_search card — with real sources when the provider attached
              // any, otherwise a truthful fallback (the observed proxy
              // default). Providers without a backend get no synthetic card:
              // emitting one would claim a search that never happened.
              // (`@anchor:server-side-search`)
              //
              // The emitted chunks must be JSON-safe: a `break` after
              // `tool_call_completed` skips this generator's `finally`, which
              // is what calls a generator's `.return()`, so the last chunk is
              // delivered unwrapped and can only carry plain data. Sources are
              // therefore flattened to `{title,url,snippet}` and the card text
              // is built by the renderer from `sources` — not here.
              if (this.config.model.searchEnabled) {
                let sources = Array.isArray((chunk as any).sources) ? (chunk as any).sources : [];
                // Server-tool search puts sources on `server_tool_calls[]` /
                // `annotations[]` instead of `sources`. (`@verify:2026-11-16`)
                if (sources.length === 0) {
                  sources = this.extractServerToolSources(chunk as any);
                }
                if (sources.length > 0) searchSources = sources;
                // The blocks themselves are echoed back on the next request.
                if (Array.isArray((chunk as any).server_tool_calls) || Array.isArray((chunk as any).annotations)) {
                  iterationServerToolBlocks = {
                    ...(Array.isArray((chunk as any).server_tool_calls)
                      ? { server_tool_calls: (chunk as any).server_tool_calls }
                      : {}),
                    ...(Array.isArray((chunk as any).annotations)
                      ? { annotations: (chunk as any).annotations }
                      : {}),
                  };
                }
                const profile = getProviderProfile(this.config.model.provider);
                const executor = getSearchExecutor(profile);
                // Search card is shown for every executor that actually
                // searches; `none` gets no card. `client` executor renders
                // web_search through the real tool loop (tool_start /
                // tool_complete), so no synthetic card here — emitting one
                // would duplicate the tool result with the user's message as
                // the query instead of the actual search query.
                if (executor === 'none' || executor === 'client') break;
                // A server-side search is API-decided: the model may not have
                // searched at all this turn. Without real sources there is
                // nothing to show, and a "no citations" card would claim a
                // search that never happened — render nothing instead.
                if (executor === 'server' && sources.length === 0) break;
                const query = (() => {
                  for (let mi = messages.length - 1; mi >= 0; mi--) {
                    const m: any = messages[mi];
                    if (m?.role === 'user' && typeof m.content === 'string') return m.content.slice(0, 200);
                  }
                  return undefined;
                })();
                const startedAt = Date.now();
                yield {
                  type: 'tool_call_started',
                  toolName: 'web_search',
                  args: query ? { query } : {},
                  timestamp: startedAt,
                  synthetic: true,
                } as AgentChunk;
                const resultText = sources.length > 0
                  ? sources.map((s: any) => `- ${s.title ? s.title + ': ' : ''}${s.url || ''}${s.snippet ? ' — ' + s.snippet : ''}`).join('\n')
                  : 'Web search enabled (server-side) — no structured citations returned by proxy.';
                yield {
                  type: 'tool_call_completed',
                  toolName: 'web_search',
                  result: resultText,
                  timestamp: Date.now(),
                  synthetic: true,
                  // Plain data only — see the JSON-safe note above.
                  sources: sources.map((s: any) => ({ title: s.title, url: s.url, snippet: s.snippet })),
                } as AgentChunk;
                searchCardsEmitted = true;
              }
              break;
            }
          }

          // Emit thinkingComplete if reasoning was streamed
          if (thinkingStreamed) {
            yield { type: 'thinkingComplete', timestamp: Date.now() };
          }

          // If the stream yielded nothing, fallback to non‑streaming call
          // Unless reasoning was streamed — treat that as the response instead of hanging on callLLM().
          if (!gotAnything) {
            // A reasoning-only stream is the model's internal monologue, not an
            // answer. Promote it to the response ONLY when it is substantive;
            // narration-of-intent ("Let me explore…", "I'll check…") must NOT be
            // promoted, or it becomes a fake text-only answer that drives the
            // generic nudge loop while the model keeps narrating and never emits
            // a tool call. (`@anchor:reasoning-only-retry`)
            const reasoningOnly = thinkingStreamed && iterationReasoning.trim().length > 0;
            const reasoningIsNarration = reasoningOnly && isNarrationOfIntent(iterationReasoning.trim());
            if (reasoningOnly && !reasoningIsNarration) {
              this.log('[AgentBridge] Streaming yielded only reasoning – using it as response, skipping non‑streaming fallback');
              responseText = iterationReasoning;
              textBuffer = [responseText];
              responseIsReasoningOnly = true;
              gotAnything = true;
            } else if (reasoningIsNarration) {
              // Narration-of-intent ("Let me look deeper…"). A non-streaming retry
              // returns the SAME empty content for a reasoning model (Atria-Dawn
              // puts the whole turn in reasoning_content), so it is a ~20s detour
              // that ends in the empty-response nudge anyway. Skip it: leave
              // responseText empty so the nudge (which carries the JSON tool-call
              // contract) fires on the next iteration. (`@anchor:narration-skip-nonstream`)
              this.log('[AgentBridge] Reasoning-only narration – skipping non‑streaming retry, nudging for a tool call');
              responseText = '';
              textBuffer = [''];
              gotAnything = true; // narration was streamed; not an empty transport
              // One-shot recovery for the reasoning-only streak: the
              // in-stream retry above was never actually tried on the native
              // path, and a terminal COMPLETE state (no phase guidance,
              // read-only tools) keeps the model narrating then ending the
              // turn. Retry once non-streaming and leave COMPLETE
              // (reset → INTENT restores guidance + full tools). Bounded by
              // _narrationRecoveryTried; reset on any real tool call.
              // (`@anchor:narration-recovery`)
              if (!this._narrationRecoveryTried) {
                this._narrationRecoveryTried = true;
                this._forceNonStreamingNext = true;
                if (this.stateMachine.state === AgentState.COMPLETE) {
                  this.stateMachine.reset();
                  this.stateMachine.dispatch(AgentEvent.USER_INPUT);
                  this.log('[AgentBridge] Narration recovery: left COMPLETE (reset → INTENT), next iteration non-streaming');
                }
              }
            } else {
              this.log('[AgentBridge] Streaming yielded nothing – retrying non‑streaming');
              const plainResponse = await this.callLLM(messages, tools);
              const plain = plainResponse as LLMResponse;
              const plainContent = (plain.content || '').trim();
              const plainReasoning = (plain as any).reasoning || '';
              // Do not let a narration-of-intent reasoning trace masquerade as the
              // answer: leave responseText empty so the empty-response nudge (which
              // carries the JSON tool-call contract) fires instead.
              const promoteReasoning = plainReasoning.trim().length > 0 && !isNarrationOfIntent(plainReasoning.trim());
              responseText = plainContent || (promoteReasoning ? plainReasoning : '');
              responseIsReasoningOnly = !plainContent && promoteReasoning;
              this.log(`[NON-STREAM FALLBACK] plain.content length: ${plain.content?.length || 0}, reasoning length: ${(plain as any).reasoning?.length || 0}, first 100 chars: "${(plain.content || '').substring(0, 100)}"`);
              this.log(`[NON-STREAM FALLBACK] responseText set to: ${responseText?.length || 0} chars`);
              let reasoningText = (plain as any).reasoning || '';
              if (reasoningText) {
                iterationReasoning = reasoningText;
                yield { type: 'reasoning', reasoning: reasoningText, timestamp: Date.now() };
                yield { type: 'thinkingChunk', text: reasoningText, timestamp: Date.now() };
                yield { type: 'thinkingComplete', timestamp: Date.now() };
              }
              this.log(`[TOOL_DEBUG] plain object keys: ${Object.keys(plain).join(', ')}`);
              this.log(`[TOOL_DEBUG] plain.toolCalls type: ${typeof plain.toolCalls}, isArray: ${Array.isArray(plain.toolCalls)}, length: ${plain.toolCalls?.length}`);
              if (plain.toolCalls && plain.toolCalls.length > 0) {
                this.log(`[TOOL_DEBUG] First toolCall: ${JSON.stringify(plain.toolCalls[0])}`);
              }
              
              streamingToolCalls = plain.toolCalls?.map(tc => {
                // Handle both flat {name} and nested {function: {name}} structures
                const name = tc.name || (tc as any).function?.name || '';
                const args = tc.arguments ?? (tc as any).function?.arguments ?? {};
                const result = { id: tc.id, name, arguments: AgentBridge.normalizeToolArguments(args) };
                this.log(`[TOOL_NORMALIZE] Raw: ${JSON.stringify(tc)} → Normalized: ${JSON.stringify(result)}`);
                return result;
              }).filter(tc => {
                const keep = !!tc.name;
                if (!keep) this.log(`[TOOL_FILTER] Dropping tool call with no name: ${JSON.stringify(tc)}`);
                return keep;
              }) || [];
              
              this.log(`[TOOL_EXTRACT] Non-streaming: extracted ${streamingToolCalls.length} tool calls: ${JSON.stringify(streamingToolCalls)}`);
              if (plain.tokenUsage) {
                this._lastTokenUsage = plain.tokenUsage;
                this.llmAdapter.lastKnownPromptTokens = plain.tokenUsage.prompt;
                if (this.llmAdapter.providerCapabilities?.contextCompaction && this.sessionManager) {
                  const sessionManagerAny = this.sessionManager as any;
                  if (sessionManagerAny.updateTokenUsage) {
                    sessionManagerAny.updateTokenUsage(plain.tokenUsage.prompt, plain.tokenUsage.completion);
                  }
                }
              } else {
                const promptTokens = this.estimateTokens(messages);
                const completionTokens = Math.ceil(responseText.length / 4);
                this._lastTokenUsage = { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens };
                this.llmAdapter.lastKnownPromptTokens = promptTokens;
                this.log(`Estimated token usage (non‑streaming fallback): prompt=${promptTokens}, completion=${completionTokens}`);
              }
              this.llmAdapter.lastKnownMessageCount = messages.length;
              this.llmAdapter.lastKnownMessageChars = messages.reduce((s, m) => s + m.content.length, 0);
              // Skip remaining streaming handling for this iteration (fallback already applied)
              // No continue; let execution proceed to post‑stream processing
              
              // FIX: Skip extractFinalResponse for non-streaming fallback - content is already clean
              textBuffer = [responseText || ''];
              gotAnything = true; // Mark as successful to avoid empty response detection
            }
          }

          // If the LLM provider did not include usage data (e.g. 3D LLM proxy SSE stream),
          // estimate token usage on EVERY iteration so the context meter updates
          // as conversation grows. Do NOT gate on !this._lastTokenUsage — that would
          // freeze the meter at the first iteration's value.
          const promptTokens = this.estimateTokens(messages);
          const completionTokens = Math.ceil(responseText.length / 4);
          this._lastTokenUsage = { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens };
          this.llmAdapter.lastKnownPromptTokens = promptTokens;
          this.log(`Estimated token usage (provider omitted usage): prompt=${promptTokens}, completion=${completionTokens}`);
          
          // Persist metrics after streaming response completes for delta estimation
          this.llmAdapter.lastKnownMessageCount = messages.length;
          this.llmAdapter.lastKnownMessageChars = messages.reduce((s, m) => s + m.content.length, 0);

          if (!toolCallDetected && streamBuffer.trim()) {
            textAlreadyStreamed = true;
            // Strip DSML residue: this leftover is the last <=10 buffered
            // chars (or the whole buffer when the tool-JSON gate held it
            // back), which for DSML turns is tag filler, not prose. Yielding
            // it raw leaked fragments like "ML｜｜ calls>" into the result
            // card. Prose after a closed DSML block survives _stripDsml.
            const clean = this._stripDsml(streamBuffer.trim());
            if (clean && !/DSML|\uFF5C\uFF5C/.test(clean)) {
              yield { type: 'text', text: clean, timestamp: Date.now() };
            }
          }

          // Fallback: parse tool calls from text when provider returned no native tool_calls
          if (streamingToolCalls.length === 0) {
            const parsed = this.parseToolCallsFromText(responseText, iteration);
            if (parsed.length > 0) {
              streamingToolCalls = parsed;
            }
          }

          // textBuffer already set from non-streaming fallback, skip extractFinalResponse
          if (textBuffer.length === 0 || textBuffer[0] === '') {
            responseText = this.extractFinalResponse(responseText);
            textBuffer = [responseText];
          }

          // `server-tools` search is decided by the API, so a search can complete
          // on a turn that produced no client tool call: the `done`-level card
          // in AgentTabManager is the only place left to show it. Emit the pair
          // here, without `break`, so the generator's `finally` runs normally
          // and the chunks are delivered. Only real citations produce a card.
          // (`@verify:2026-11-16`)
          if (terminalSearchChunk && !searchCardsEmitted && this.config.model.searchEnabled) {
            const executor = getSearchExecutor(getProviderProfile(this.config.model.provider));
            const sources: Array<{ title?: string; url?: string; snippet?: string }> =
              Array.isArray((terminalSearchChunk as any).sources) ? (terminalSearchChunk as any).sources : [];
            if (executor === 'server' && sources.length > 0) {
              const query = (() => {
                for (let mi = messages.length - 1; mi >= 0; mi--) {
                  const m: any = messages[mi];
                  if (m?.role === 'user' && typeof m.content === 'string') return m.content.slice(0, 200);
                }
                return undefined;
              })();
              yield {
                type: 'tool_call_started',
                toolName: 'web_search',
                args: query ? { query } : {},
                timestamp: Date.now(),
                synthetic: true,
              } as AgentChunk;
              yield {
                type: 'tool_call_completed',
                toolName: 'web_search',
                result: sources.map((s: any) => `- ${s.title ? s.title + ': ' : ''}${s.url || ''}${s.snippet ? ' — ' + s.snippet : ''}`).join('\n'),
                timestamp: Date.now(),
                synthetic: true,
                sources: sources.map((s: any) => ({ title: s.title, url: s.url, snippet: s.snippet })),
              } as AgentChunk;
              searchCardsEmitted = true;
            }
          }
        }
        // NON-STREAMING FALLBACK: If the stream timed out without tool calls,
        // retry with non-streaming to get a complete response instead of
        // continuing with a truncated partial response.
        // Skip if non-streaming has already failed multiple times consecutively
        // (avoids stream-timeout → non-streaming-empty loop).
        const wasStreamTimeout = this._streamJustTimedOut;
        if (this._streamJustTimedOut && streamingToolCalls.length === 0 && options.streaming
          && this._nonStreamingEmptyCount < AgentBridge.MAX_NON_STREAMING_EMPTY) {
          this._streamJustTimedOut = false;
          this.log('Stream timed out with no tool calls — falling back to non-streaming LLM call');
          const fallbackResponse = await this.callLLM(messages, tools);
          responseText = fallbackResponse.content;
          streamingToolCalls = fallbackResponse.toolCalls.map(tc => ({ id: tc.id, name: tc.name, arguments: AgentBridge.normalizeToolArguments(tc.arguments) }));
          if (streamingToolCalls.length === 0 && responseText) {
            const parsed = this.parseToolCallsFromText(responseText, iteration);
            if (parsed.length > 0) {
              streamingToolCalls = parsed;
            }
          }
          const fallbackWasEmpty = !responseText || responseText.trim().length === 0;
          if (fallbackWasEmpty) {
            this._nonStreamingEmptyCount++;
            this.log(`Non-streaming fallback empty (#${this._nonStreamingEmptyCount}/${AgentBridge.MAX_NON_STREAMING_EMPTY})`);
          } else {
            this._nonStreamingEmptyCount = 0;
          }
          if (responseText && responseText.length > 0) {
            textBuffer = [responseText];
          }
          if (fallbackResponse.tokenUsage) {
            this._lastTokenUsage = fallbackResponse.tokenUsage;
            this.llmAdapter.lastKnownPromptTokens = fallbackResponse.tokenUsage.prompt;
          }
          // If stream timeout fallback returned empty, don't count toward
          // consecutive empty responses — let the next iteration try streaming
          // fresh instead of spiraling into stream-timeout → non-streaming-empty loop.
          if (wasStreamTimeout && fallbackWasEmpty) {
            this._streamJustTimedOut = false; // ensure reset
          }
        }
      } else {
        const response = await this.callLLM(messages, tools);
        responseText = response.content;
        // Non-streaming reasoning model (Atria-Dawn with thinking on) returns the
        // whole turn in `reasoning` and leaves `content` empty. Surface it so the
        // user sees the model thinking and so the empty-response nudge can quote
        // what it planned instead of acting. (`@anchor:non-stream-reasoning-only`)
        const nonStreamReasoning = (response as any).reasoning || '';
        if (nonStreamReasoning) {
          iterationReasoning = nonStreamReasoning;
          yield { type: 'reasoning', reasoning: nonStreamReasoning, timestamp: Date.now() };
          yield { type: 'thinkingChunk', text: nonStreamReasoning, timestamp: Date.now() };
          yield { type: 'thinkingComplete', timestamp: Date.now() };
        }
        streamingToolCalls = response.toolCalls.map(tc => ({ id: tc.id, name: tc.name, arguments: AgentBridge.normalizeToolArguments(tc.arguments) }));
        // Fallback: parse tool calls from text when provider returned no native tool_calls
        if (streamingToolCalls.length === 0 && responseText) {
          const parsed = this.parseToolCallsFromText(responseText, iteration);
          if (parsed.length > 0) {
            streamingToolCalls = parsed;
          }
        }
        // Populate textBuffer so text-only responses are yielded to the user
        if (responseText && responseText.length > 0) {
          textBuffer = [responseText];
        }
        if (response.tokenUsage) {
          this._lastTokenUsage = response.tokenUsage;
          this.llmAdapter.lastKnownPromptTokens = response.tokenUsage.prompt;
        }
        // Successful non-fallback call — reset non-streaming empty counter
        this._nonStreamingEmptyCount = 0;
      }

      // Record token usage in ContextMeter after any LLM call path
      if (this._lastTokenUsage) {
        this._contextMeter.recordTokenUsage(this._lastTokenUsage);
        // Layer C: feed the FSM's budget guards (token window + cost cap).
        const budgetGuard = this.stateMachine.recordUsage({
          promptTokens: this._lastTokenUsage.prompt,
          completionTokens: this._lastTokenUsage.completion,
        });
        if (budgetGuard.shouldHalt) {
          this.log(`[Budget] Cost cap reached: ${budgetGuard.spentUsd.toFixed(4)}`);
        }
      }

      // Detect LLM communication failures (proxy 500, fetch failed, etc.)
      // The CLI catches provider errors and returns them as text content like
      // "Error: LLM call failed - ...". Surface these to the user immediately.
      const isLLMError = responseText.startsWith('Error: LLM call failed') ||
                         responseText.startsWith('Error:');
      if (isLLMError && streamingToolCalls.length === 0) {
        // Check if this is a retryable error: rate-limit (502/429) or transient
        // network error (fetch failed, connection refused, timeout, etc.)
        const isRetryableError = /502|429|rate.limit|too many|частые|fetch.failed|connection.refus|connection.reset|network.error|timeout|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket.hang.up|aborted/i.test(responseText);
        const { maxRetries, delayMs } = this.getRateLimitSettings();
        if (isRetryableError && this._rateLimitRetries < maxRetries) {
          this._rateLimitRetries++;
          this.increaseRateLimitBackoff();
          const waitMs = Math.round(delayMs * this._rateLimitBackoffMultiplier * 2);
          this.log(`Retryable LLM error — retrying (${this._rateLimitRetries}/${maxRetries}) after ${waitMs}ms backoff: ${responseText.substring(0, 120)}`);
          if (options.streaming) {
            yield { type: 'thinking', message: `LLM error, waiting ${Math.round(waitMs / 1000)}s before retry (${this._rateLimitRetries}/${maxRetries})...`, timestamp: Date.now() };
          }
          await new Promise(resolve => setTimeout(resolve, waitMs));
          // Reset _lastLLMCallTime so enforceLLMCallInterval doesn't add another delay on top
          this._lastLLMCallTime = 0;
          continue;
        }
        this.log(`LLM communication error detected — yielding to user: ${responseText.substring(0, 200)}`);
        if (options.streaming) {
          yield { type: 'text', text: `❌ ${responseText}`, timestamp: Date.now() };
          yield { type: 'error', error: responseText, timestamp: Date.now() };
          yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: iteration };
        }
        return;
      }

      // Successful LLM response — reset rate limit retry counter
      this._rateLimitRetries = 0;

      // LEARNED HELPLESSNESS DETECTION: Check if model claims tools are broken
      // when tool results in conversation history show success.
      // Pattern: "terminal returned empty", "cannot read files", "all tools failing"
      // when previous tool calls actually succeeded.
      const hasFalseFailureClaim = this._detectLearnedHelplessness(responseText, messages);
      if (hasFalseFailureClaim) {
        this._falseFailureClaims++;
        this.log(`[LEARNED HELPLESSNESS] False failure claim #${this._falseFailureClaims}/${AgentBridge.MAX_FALSE_CLAIMS}: model claims tools broken but they succeeded`, 'error');
        
        if (this._falseFailureClaims >= AgentBridge.MAX_FALSE_CLAIMS) {
          // Hard stop after 2 false claims
          const hardStopMessage = `❌ CRITICAL: You have falsely claimed tool failures ${AgentBridge.MAX_FALSE_CLAIMS} times.\n\nFACTS:\n- Your terminal commands RETURNED OUTPUT (check conversation history)\n- File operations SUCCEEDED\n- Search operations FOUND RESULTS\n\nYou are exhibiting learned helplessness - assuming failure without evidence.\n\nSESSION TERMINATED. Restart with accurate assessment of tool results.`;
          
          this.log(`[LEARNED HELPLESSNESS] Hard stop triggered after ${this._falseFailureClaims} false claims`, 'error');
          messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
          this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
          this._falseFailureClaims = 0;
          continue;
        }
        
        // First false claim: Reality check nudge + FORCE ACTION STATE
        const realityCheckNudge = `⚠️ REALITY CHECK: Your claim that "tools are broken" is FALSE.\n\nEVIDENCE from conversation history:\n- Terminal commands RETURNED OUTPUT (not empty)\n- Tool calls show SUCCESS status\n- Results were ${this._lastToolResultLength > 0 ? this._lastToolResultLength + ' chars' : 'non-empty'}\n\nSTOP claiming failure. You MUST TAKE ACTION NOW with working tools:\n- apply_edits, write_file, run_terminal, git_commit\n\nNext false failure claim will terminate session.`;
        
        messages.push({ role: 'user', content: realityCheckNudge, _isNudge: true });
        this.log(`[LEARNED HELPLESSNESS] Reality check sent - claim #${this._falseFailureClaims}`, 'warn');
        
        // FORCE ACTION STATE: Ensure subsequent text-only responses trigger ACTION violations
        if (this.stateMachine.state !== AgentState.ACTION) {
          this.stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED); // Force transition to ACTION
          this.log(`[LEARNED HELPLESSNESS] Forced transition to ACTION state`, 'warn');
        }
        continue;
      }

      // CRITICAL: Detect completely empty responses (0 text + 0 tool calls)
      // This happens when the provider fails to return usable output format
      if (streamingToolCalls.length === 0 && (!responseText || responseText.trim().length === 0)) {
        // If the empty response came from non-streaming fallback after stream timeout,
        // don't count toward consecutive empty responses — let the next iteration
        // try streaming fresh instead of spiraling into a stream-timeout →
        // non-streaming-empty loop.
        const fromNonStreamingFallback = this._nonStreamingEmptyCount > 0;
        if (!fromNonStreamingFallback) {
          this._consecutiveEmptyResponses++;
        }
        const providerLabel = `${this.config.model.provider}/${this.config.model.id}`;
        this.log(`⚠️ EMPTY RESPONSE: ${providerLabel} returned nothing (0 text, 0 tool calls) - provider output unparseable (${this._consecutiveEmptyResponses}/${AgentBridge.MAX_CONSECUTIVE_EMPTY_RESPONSES})`, 'error');
        
        // Bound the retry loop: after N consecutive empty responses, stop instead of nudging forever
        if (this._consecutiveEmptyResponses >= AgentBridge.MAX_CONSECUTIVE_EMPTY_RESPONSES) {
          const hardStop = `❌ CRITICAL: ${providerLabel} returned empty responses ${this._consecutiveEmptyResponses} times in a row. The proxy is not returning usable output. Stopping to prevent an infinite retry loop.`;
          messages.push({ role: 'user', content: hardStop, _isNudge: true });
          this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
          if (options.streaming) {
            if (!textAlreadyStreamed) {
              for (const textChunk of textBuffer) {
                yield { type: 'text', text: textChunk, timestamp: Date.now() };
              }
            }
            yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: iteration };
          }
          return;
        }
        
        // Force retry with strong nudge + progressive backoff delay
        const reasoningTrace = iterationReasoning?.trim();
        const emptyResponseNudge = reasoningTrace
          ? `❌ ERROR: Your REPLY was empty — the system only reads the reply channel.\n\nYou wrote in your REASONING:\n${reasoningTrace.substring(0, 500)}\n\nBUT YOU EMITTED NO TOOL CALL IN YOUR REPLY.\n\nCRITICAL: You MUST output exactly ONE JSON tool call object as your REPLY text:\n{"name":"tool_name","arguments":{"key":"value"}}\n\nDo NOT narrate in reasoning — ACT by emitting the JSON in your reply.`
          : `❌ ERROR: Your response was empty. The proxy failed to parse your output from ${providerLabel}.\n\nCRITICAL: You MUST output tool calls in JSON format:\n{"name":"tool_name","arguments":{"key":"value"}}\n\nDo NOT use XML, markdown, or any other format. If you cannot use tools, provide a text response explaining what you learned.`;
        
        // Replace the previous empty-response nudge instead of
        // stacking user nudges: the bloat trim keeps the most recent tail, so
        // stacked nudges crowded out real context over 4-5 retries.
        const prevMessage = messages[messages.length - 1];
        if (prevMessage?.role === 'user' && (prevMessage as any)._isEmptyResponseNudge) {
          prevMessage.content = emptyResponseNudge;
        } else {
          messages.push({ role: 'user', content: emptyResponseNudge, _isNudge: true, _isEmptyResponseNudge: true });
        }
        this.log('Empty response nudge added - forcing retry');
        // Surface the retry to the user: a reasoning model (Atria-Dawn) that
        // returns empty content every turn otherwise looks like a silent hang
        // until the 5th hard stop. (`@anchor:empty-response-visible`)
        if (options.streaming) {
          yield { type: 'thinking', message: `⚠️ Model returned empty content — retrying with the tool-call contract (${this._consecutiveEmptyResponses}/${AgentBridge.MAX_CONSECUTIVE_EMPTY_RESPONSES})`, timestamp: Date.now() };
        }
        
        // Progressive backoff: wait longer after each consecutive empty response
        const backoffMs = Math.min(this._consecutiveEmptyResponses * 1000, 10000);
        this.log(`Empty response backoff: waiting ${backoffMs}ms before retry`);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        
        // Reset misbehavior counter since this is a proxy issue, not model misbehavior
        this._consecutiveTextResponsesWithoutToolCalls = 0;
        
        // If from non-streaming fallback, reset that counter so next stream timeout
        // can try non-streaming again (but capped by MAX_NON_STREAMING_EMPTY)
        if (fromNonStreamingFallback) {
          this._nonStreamingEmptyCount = 0;
        }
        
        // Continue to next iteration with the nudge
        continue;
      }

      // Reset parse-loop counter on any successful tool-call parse
      if (streamingToolCalls.length > 0) {
        (this as any)._unparsedToolCallNudges = 0;
        this._narrationRecoveryTried = false; // re-arm narration recovery
      }

      // Reset empty-response counter on any valid (non-empty) response
      this._consecutiveEmptyResponses = 0;

      // STATE: REASONING/PLANNING → ACTION/COMPLETE (or legacy PLAN → CONSTRAINTS/COMPLETE)
      // Classify LLM response and transition state machine
      const hasToolCalls = streamingToolCalls.length > 0;
      
      // COMPLETION DETECTION: Check if text-only response is actually task completion (synthesis/summary)
      // This prevents penalizing the model for providing final answers after doing work
      // STRICT patterns only — avoid false positives that cut sessions short
      // Require EXPLICIT completion language, not just mentions of "result" or "found"
      const isCompletionResponse = !hasToolCalls && responseText && responseText.trim().length > 0 && (
        // Explicit summary/conclusion with structural markers
        /^(in summary|to summarize|## summary|### summary|## conclusion|### conclusion)/im.test(responseText) ||
        // Explicit final answer markers
        /^(final answer|here is (my |the )?(analysis|summary|report|answer))/im.test(responseText) ||
        // Post-edit completion: "I have updated/modified/applied X" as opening statement
        /^i have (updated|modified|applied|edited|created|saved|completed)/im.test(responseText) ||
        // Task completion with "task" keyword
        /\b(the task is (complete|done|finished)|task complete)/i.test(responseText) ||
        // Analysis complete with explicit statement
        /\b(my analysis is (complete|done|finished)|analysis complete)/i.test(responseText)
      );

      // QUESTION-TO-USER: a legitimate turn boundary. "Say the word", "Shall I...",
      // a trailing '?', etc. must END the turn rather than be nudged into a loop.
      // Tail-limited (last 2 non-empty lines) so a rhetorical mid-text question
      // does not false-positive.
      const isQuestionToUser = detectUserDirectedQuestion(responseText);

      // LOOP-BREAKER: response contains a tool-call payload but parser yielded 0 calls.
      // Without this, an unparseable tool call falls through to completion/misbehavior
      // logic and the model just narrates — an invisible dead-end. Convert it into a
      // recoverable turn: one or two nudges, then surface a real error.
      const looksLikeToolCallPayload = !!responseText &&
        (responseText.includes('tool_call:') ||
         (responseText.includes('"name"') && responseText.includes('"arguments"')));
      if (streamingToolCalls.length === 0 && looksLikeToolCallPayload && !isCompletionResponse && !isQuestionToUser) {
        (this as any)._unparsedToolCallNudges = ((this as any)._unparsedToolCallNudges || 0) + 1;
        const n = (this as any)._unparsedToolCallNudges as number;
        this.log(`[PARSE-LOOP] tool-call payload present but 0 parsed (attempt ${n})`, 'error');
        this.log(`[PARSE-LOOP] raw responseText (${responseText.length} chars): ${responseText.substring(0, 200)}`, 'error');
        if (n <= 2) {
          messages.push({ role: 'user', _isNudge: true, content:
            '⚠️ Your previous reply contained a tool call that could not be parsed.\n' +
            'Common cause: invalid JSON escapes in Windows paths (\\p, \\A, \\i are NOT valid JSON).\n' +
            'Re-emit the tool call as a single JSON object with:\n' +
            '  • forward-slash paths: "d:/proj/..."  (or doubled backslashes "d:\\\\proj\\\\...")\n' +
            '  • no nested object literals in arguments\n' +
            '  • exact shape: {"name":"tool_name","arguments":{"key":"value"}}' });
          continue;
        }
        this.log('[PARSE-LOOP] repeated unparsed tool calls — surfacing to user', 'error');
        if (options.streaming) {
          yield { type: 'error', error: 'Repeated unparseable tool calls. Please retry with forward-slash paths.', timestamp: Date.now() };
          yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: iteration };
        }
        return;
      }

      // Check if model has done ANY work (exploration or action) in this session
      const explorationCount = this._toolCallHistory.filter(tc => EXPLORATION_TOOLS.includes(tc.toolName)).length;
      const actionCount = this._toolCallHistory.filter(tc => [...ACTION_TOOLS, ...['run_terminal', 'run_build']].includes(tc.toolName)).length;
      const hasDoneWork = (explorationCount + actionCount) >= 2;

      // EXPLORATION TURN CAP: Total exploration tool calls across the session
      // capped at MAX_EXPLORATION_TURNS to prevent infinite exploration loops.
      // After the cap, force completion — the model must summarize or act.
      if ((this.stateMachine.context.intentType === 'exploration' || this.stateMachine.context.intentType === 'default') && explorationCount >= MAX_EXPLORATION_TURNS && actionCount === 0) {
        // Classify the pending calls. If the model has finally begun taking
        // action (a non-exploration tool), let it proceed — the cap targets
        // runaway exploration, not action. Text-only means it is answering.
        const pendingIsAllExploration = hasToolCalls &&
          streamingToolCalls.every(tc => isExplorationToolCall(tc.name, tc.arguments));
        if (pendingIsAllExploration) {
          if (this._explorationCapNudged) {
            // Already nudged once — the model ignored the nudge and keeps
            // exploring. Synthesize a final answer from gathered evidence and
            // complete the task instead of erroring out.
            this.log(`Exploration cap reached (${explorationCount}/${MAX_EXPLORATION_TURNS}) - synthesizing final answer`, 'warn');
            const preCompleteState = this.stateMachine.state;
            this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
            this.logStateTransition(preCompleteState, this.stateMachine.state, AgentEvent.MAX_ITERATIONS, 'exploration cap');
            const summary = this._synthesizeExplorationSummary();
            if (options.streaming) {
              if (!textAlreadyStreamed) {
                for (const textChunk of textBuffer) {
                  yield { type: 'text', text: textChunk, timestamp: Date.now() };
                }
              }
              yield { type: 'text', text: `\n\n---\n\n**Exploration complete.** ${summary}`, timestamp: Date.now() };
              yield { type: 'done', outcome: 'success', timestamp: Date.now(), iterations: iteration };
            }
            return;
          }
          // First time: nudge the model and give it one more turn to produce a final answer.
          this._explorationCapNudged = true;
          this.log(`Exploration turn cap reached (${explorationCount}/${MAX_EXPLORATION_TURNS}) - nudging for final answer`, 'warn');
          const capNudge = `You have made ${explorationCount} exploration calls without taking action. You have gathered enough information.\n\nProvide a FINAL ANSWER summarizing your findings now. Do NOT make more exploration calls.`;
          messages.push({ role: 'user', content: capNudge, _isNudge: true });
          // Continue the loop so the model receives the nudge and can respond
          // (with a final answer) in the next iteration. This is the fix for the
          // turn ending with empty text: the old code returned immediately after
          // pushing the nudge, so the model never got a chance to summarise.
          continue;
        }
        // Either a text-only answer or a real action tool call — fall through so
        // normal completion / tool execution handles it.
      }

      // An explicit `FINAL ANSWER:` marker is the model's own turn-end signal — the
      // highest-precision completion indicator the regex recognises. Do NOT gate it on
      // a tool-call counter; a correct answer produced after a single read_file must
      // not be rejected and re-emitted (see 11:21:11/11:21:17 runaway). Keep the 2+
      // threshold for weaker markers ("## Summary", "I have updated...", etc.).
      // T8: accept markdown emphasis (**FINAL ANSWER**), headings (## FINAL ANSWER),
      // blockquotes, and the marker appearing anywhere in the text — not only at
      // line start with a trailing colon/period. The old `/^\s*final answer\s*[:.]/im`
      // missed `**FINAL ANSWER — Task Complete**` and caused 3 redundant LLM
      // iterations after a single read_file (hasDoneWork requires 2+ tool calls).
      const isExplicitFinalAnswer = !!responseText && /final\s+answer/i.test(responseText);

      // If completion response after sufficient work (2+ tool calls), treat as task complete
      // This prevents rapid violation loop: model does work → summarizes → gets nudged → summarizes → 502
      // Require 2+ tool calls to avoid premature completion after a single exploration.
      // EXCEPTION: an explicit FINAL ANSWER marker bypasses the threshold entirely.
      if ((isCompletionResponse || isQuestionToUser) && (hasDoneWork || isQuestionToUser || isExplicitFinalAnswer)) {
        const exitReason = isQuestionToUser ? 'awaiting user input (question detected)' : 'completion detected';
        this.log(`Turn ended: ${exitReason} (${explorationCount} explorations, ${actionCount} actions)`);
        
        if (options.streaming) {
          // Text was already forwarded token-by-token while streaming; replaying
          // the buffer here duplicated the whole answer in the webview.
          if (!textAlreadyStreamed) {
            for (const textChunk of textBuffer) {
              yield { type: 'text', text: textChunk, timestamp: Date.now() };
            }
          }
          const doneChunk: any = { type: 'done', outcome: 'success', timestamp: Date.now(), iterations: iteration };
          if (this._lastTokenUsage) doneChunk.tokenUsage = this._lastTokenUsage;
          if (searchSources.length > 0) doneChunk.sources = searchSources;
          if (isQuestionToUser) doneChunk.awaitingUser = true;
          yield doneChunk;
        }
        
        const preCompleteState = this.stateMachine.state;
        this.stateMachine.dispatch(AgentEvent.TEXT_ONLY);
        this.logStateTransition(preCompleteState, this.stateMachine.state, AgentEvent.TEXT_ONLY, exitReason);
        return; // Task complete - exit loop
      }
      
      const responseEvent = this.stateMachine.classifyLLMResponse(responseText, hasToolCalls, this.stateMachine.context);

      // PRE-DISPATCH: Misbehavior detection (proxy format issue, not model behavior)
      // DeepSeek sometimes outputs tool-call-like text patterns but no actual tool_calls array.
      // This happens when proxy session history teaches DeepSeek to output its own "Calling:" format.
      // Skip misbehavior detection for explore tasks with significant exploration work —
      // the model may legitimately produce summary/analysis text instead of tool calls.
      if (!hasToolCalls) {
        const currentIntent = this.stateMachine.context.intentType;
        const isExploreIntent = currentIntent === 'explore' || currentIntent === 'default';
        const totalExplorationCount = this._toolCallHistory.filter(tc => 
          ['list_directory', 'read_file', 'search_files', 'get_file_context'].includes(tc.toolName)).length;
        // Substantive answers are never misbehavior: a long report that follows
        // successful tool calls is the deliverable, not a broken call. Without
        // this gate a correct analysis (which necessarily names tools) was
        // wiped by a session reset right after it was produced.
        const isSubstantiveAnswer = responseText.trim().length >= 150 && explorationCount > 0;
        const isMisbehavior = (!isExploreIntent || totalExplorationCount < 5) && !isQuestionToUser && !isSubstantiveAnswer
          ? this.detectProxyMisbehavior(responseText)
          : false;
        if (isMisbehavior) {
          this._consecutiveTextResponsesWithoutToolCalls++;
          this.log(`DeepSeek misbehavior detected (${this._consecutiveTextResponsesWithoutToolCalls}/3): raw tool-call syntax in text, 0 parsed calls`);

          // THIRD misbehavior: hard stop — the model is stuck in a loop
          if (this._consecutiveTextResponsesWithoutToolCalls >= 3) {
            this.log('HARD STOP: 3 misbehavior detections — model is stuck, terminating task', 'error');
            yield { type: 'error', error: 'Model repeatedly produced text with tool-like patterns instead of actual tool calls. Task terminated.', timestamp: Date.now() };
            return;
          }

          // SECOND misbehavior: nudge the model instead of resetting proxy session again.
          // The first reset didn't help, so the problem is model behavior, not proxy history.
          if (this._consecutiveTextResponsesWithoutToolCalls === 2) {
            this.log('Second misbehavior — nudging model to use JSON tool call format');
            // T10 FIX: no literal JSON examples in the nudge. Literal example
            // objects cause the model to mirror them back as text, which is
            // re-detected as misbehavior (self-reinforcing loop).
            const misbehaviorNudgeCount = this.trackNudge('misbehavior');
            const nudgeMessage = 'You are producing prose that DESCRIBES tool calls but you are NOT emitting actual tool calls. Your previous reply made no changes to the workspace.\n\nRequired behavior: invoke the tool directly through the structured tool-call channel (the function/arguments mechanism), not by writing the call in your text. Do not include raw call syntax, code fences, XML tags, or placeholder objects in your prose. Every tool invocation must supply all required arguments with non-empty values.\n\nDo not say "I will read" or "Let me check" — actually invoke the tool.';
            messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
            this.log(`Misbehavior nudge sent (repeat #${misbehaviorNudgeCount})`);
            // T10 FIX: same terminal trap as the reset branch — do not dispatch
            // TEXT_ONLY while in ACTION (ACTION --TEXT_ONLY--> COMPLETE).
            if (this.stateMachine.state !== AgentState.ACTION) {
              this.stateMachine.dispatch(responseEvent);
            } else {
              this.log('Nudge recovery: suppressing TEXT_ONLY dispatch to avoid ACTION->COMPLETE terminal trap');
            }
            continue;
          }

          // FIRST misbehavior: reset proxy session and rebuild clean context.
          // Don't add a nudge — the corrupted proxy history is the problem.
          if (this._consecutiveTextResponsesWithoutToolCalls === 1) {
            this.log('Misbehavior detected — resetting proxy session and rebuilding clean context');
            if (this.sessionManager && this.sessionManager.name !== 'Null') {
              const resetOk = await this.sessionManager.resetSession(this.id);
              if (resetOk) {
                this.log('Proxy session reset successfully, re-attempting with clean history');
                await this.sessionManager.syncSession(this.id);
              } else {
                this.log('Proxy session reset failed');
              }
            }

            // Rebuild messages: keep the system prompts, the turn's user task(s) and a
            // compact state summary; drop everything else.
            const systemPrompts = messages.filter(m => m.role === 'system');

            // Step D2: preserve a compact summary of actions already taken so the
            // rebuilt context does not lose all progress (prevents the model from
            // repeating the identical reads/searches after a reset).
            const priorActions: string[] = [];
            const changedFiles: string[] = [];
            const priorUserMessages: string[] = [];
            const mutatingTools = ['apply_edits', 'write_file', 'create_file'];
            for (const m of messages) {
              const anyM = m as any;
              if (m.role === 'user' && !anyM._isNudge && typeof m.content === 'string' && m.content.trim()) {
                // Keep the task text, not the synthetic nudges/errors.
                if (!/^[❌⚠️🛑]/.test(m.content.trim())) priorUserMessages.push(m.content.trim());
              } else if (m.role === 'assistant' && Array.isArray(anyM.tool_calls)) {
                for (const tc of anyM.tool_calls) {
                  const name = tc?.function?.name ?? tc?.name ?? 'tool';
                  priorActions.push('  - called ' + name);
                  if (mutatingTools.includes(name)) {
                    let args: any = tc?.function?.arguments ?? tc?.arguments;
                    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
                    const p = args?.path ?? args?.file ?? args?.file_path;
                    if (typeof p === 'string' && p && !changedFiles.includes(p)) changedFiles.push(p);
                  }
                }
              } else if (m.role === 'tool') {
                const c = typeof m.content === 'string' ? m.content : '';
                const preview = c.slice(0, 160).replace(/\s+/g, ' ');
                if (preview) priorActions.push('    -> ' + preview);
              }
            }
            messages = [...systemPrompts];
            const stateLines: string[] = [];
            if (changedFiles.length > 0) {
              stateLines.push('FILES CHANGED THIS SESSION:');
              for (const f of changedFiles) stateLines.push('  - ' + f);
            }
            if (priorActions.length > 0) {
              stateLines.push('ACTIONS ALREADY TAKEN THIS SESSION (do NOT repeat these; continue from here):');
              stateLines.push(...priorActions.slice(-12));
            }
            if (stateLines.length > 0) {
              messages.push({ role: 'system', content: stateLines.join('\n') });
            }
            // Rebuild the user side: all substantive user messages of this turn,
            // falling back to the last input only if none were recorded.
            const userTexts = priorUserMessages.slice(-3).filter(t => !AgentBridge.isFollowUpPing(t));
            if (userTexts.length === 0) {
              const fallback = this._sessionTask || this._lastUserInput;
              if (fallback) userTexts.push(fallback);
            }
            for (const t of userTexts) messages.push({ role: 'user', content: t });
            this.log(`Rebuilt messages: ${messages.length} items (system + state summary + ${userTexts.length} user task message(s))`);

            // Reset LLMAdapter injection flags so prompt parts (core-rules, tool-protocol,
            // project-context) are re-injected into the rebuilt messages.
            if (this.llmAdapter) this.llmAdapter.resetPromptInjectionFlags();
            
            // Reset forceActionMode after context rebuild — the model starts fresh
            this._setForceActionMode(false);

            // T10 FIX: reset the consecutive-text counter after a successful
            // rebuild. Otherwise the very next text turn escalates to 2/3 and
            // then hard-stops at 3/3, preventing any recovery.
            this._consecutiveTextResponsesWithoutToolCalls = 0;
          }

          // T10 FIX: Do NOT dispatch the triggering event here. Dispatching
          // TEXT_ONLY while the machine is in ACTION fires the terminal
          // ACTION --TEXT_ONLY--> COMPLETE transition, which silently ends the
          // task and drops the tool filter to read_only forever. Keep the
          // machine in ACTION and simply retry the loop.
          if (this.stateMachine.state !== AgentState.ACTION) {
            this.stateMachine.dispatch(responseEvent);
          } else {
            this.log('Misbehavior recovery: suppressing TEXT_ONLY dispatch to avoid ACTION->COMPLETE terminal trap');
          }
          continue;
        }

        // PRE-DISPATCH: Unparseable tool call format detection
        // DeepSeek outputting tool calls in wrong format (XML, markdown, etc.)
        if (responseText.length > 0 && !responseText.startsWith('Error:')) {
          const hasUnparseableToolPattern = /<(?:explore|thinking|analysis|plan|reasoning|tool_call|system-reminder|invoke|file_action)[\s\S]*?<\/(?:explore|thinking|analysis|plan|reasoning|tool_call|system-reminder|invoke|file_action)>/i.test(responseText) ||
                                            /<file_action[\s\S]*?<\/file_action>/i.test(responseText) ||
                                            /<invoke\s+name=/i.test(responseText) ||
                                            /Calling:\s*\w+/i.test(responseText) ||
                                            /<\｜\｜DSML\｜\｜\s*invoke/i.test(responseText);
          
          // Only nudge when the fallback parser failed to recover anything.
          // parseToolCallsFromText now harvests DSML invokes (Strategy 0), so
          // if it succeeded the raw XML in responseText is already accounted
          // for — nudging would discard the parsed calls and burn a round trip.
          if (hasUnparseableToolPattern && streamingToolCalls.length === 0) {
            this.log('Unparseable tool call format detected — nudging model to use JSON format');
            const nudgeMessage = 'Tool call format is incorrect. Use ONLY JSON: {"name":"tool_name","arguments":{"key":"value"}}.\n\nCORRECT: {"name":"read_file","arguments":{"path":"src/main.ts"}}\nINCORRECT: never use XML/DSML tags around tool calls\nINCORRECT: {"name":"run_terminal","arguments":{}} (never emit empty arguments)\nEvery required argument MUST be present and non-empty.\n\nDo NOT use XML tags, markdown code blocks, or "Calling:" format.';
            messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
            this.stateMachine.dispatch(responseEvent);
            continue;
          }
          
          // Detect when LLM claims actions without tool calls (e.g., "I've saved", "I'll create")
          const actionClaimsPattern = /(?:I'?ve|I have|I'll|I will|I am|I'm)\s+(?:saved|created|written|fixed|updated|modified|added|removed|deleted|implemented|built|compiled|tested|deployed)\b/i.test(responseText);
          if (actionClaimsPattern) {
            this.log('LLM claims actions without tool calls — forcing tool usage', 'warn');
            const nudgeMessage = 'You claimed actions without using tools. Saying "I\'ve saved" or "I\'ll create" does NOTHING. You MUST call write_file, apply_edits, or run_terminal to actually perform actions. Text-only responses make no changes.';
            messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
            this.stateMachine.dispatch(responseEvent);
            continue;
          }
        }
      }

      // DISPATCH FIRST: Let the state machine process the event and update context counters.
      // The state machine is the sole decision-maker for intention switching.
      // All counter tracking (consecutiveTextOnly, consecutiveActionViolations) happens in transitions.
      // Pass raw tool calls as pendingToolCalls so guards can evaluate them before validation.
      // Pass response text as lastResponseText for completion checks (e.g., EXPLORING final answer).
      const contextUpdates: Partial<StateContext> = {};
      if (responseEvent === AgentEvent.TOOL_CALLS_RECEIVED && hasToolCalls) {
        contextUpdates.pendingToolCalls = streamingToolCalls.map(tc => ({
          toolName: tc.name,
          args: tc.arguments,
          toolCallId: tc.id,
        }));
      }
      if (responseEvent === AgentEvent.TEXT_ONLY) {
        contextUpdates.lastResponseText = responseText;
      }
      const preDispatchState = this.stateMachine.state;
      const dispatchResult = this.stateMachine.dispatch(responseEvent, contextUpdates);
      const currentState = dispatchResult.state;
      const ctx = dispatchResult.context;
      if (currentState !== preDispatchState) {
        this.logStateTransition(preDispatchState, currentState, responseEvent, `consecutiveTextOnly=${ctx.consecutiveTextOnly}, consecutiveActionViolations=${ctx.consecutiveActionViolations}`);
      }

      // BRANCH ON RESULTING STATE

      // COMPLETE is terminal only when there are no tool calls to execute.
      // If the model returned tool calls while in COMPLETE, the state machine
      // transitions COMPLETE → ACTION (unguarded edge) and we proceed to
      // validate/execute them instead of ending the turn.
      if (currentState === AgentState.COMPLETE && !hasToolCalls) {
        if (options.streaming) {
          if (!textAlreadyStreamed) {
            for (const textChunk of textBuffer) {
              yield { type: 'text', text: textChunk, timestamp: Date.now() };
            }
          }
          const doneChunk: any = { type: 'done', outcome: 'success', timestamp: Date.now(), iterations: iteration };
          if (this._lastTokenUsage) doneChunk.tokenUsage = this._lastTokenUsage;
          if (searchSources.length > 0) doneChunk.sources = searchSources;
          yield doneChunk;
        }
        this._consecutiveToolCallsWithoutResponse = 0;
        return;
      }

      // Tool calls received — reset action violation counter if a real action tool was used.
      // The state machine already reset consecutiveTextOnly via the TOOL_CALLS_RECEIVED transition.
      // We additionally reset consecutiveActionViolations when file-mutating tools are called.
      if (hasToolCalls) {
        // Model made actual tool calls — reset misbehavior counter
        this._consecutiveTextResponsesWithoutToolCalls = 0;
        const wasActionTool = streamingToolCalls.some(tc => ACTION_TOOLS.includes(tc.name));
        if (wasActionTool) {
          this.stateMachine.updateContext({ consecutiveActionViolations: 0 });
          this.log(`[ACTION RESET] Real action tool executed (${streamingToolCalls.map(tc => tc.name).join(', ')}) - reset violation counters`);
        } else {
          this.log(`[EXPLORATION TOOL] ${streamingToolCalls.map(tc => tc.name).join(', ')} - violation counters NOT reset (model must still take action)`);
        }

        // Proceed to tool validation and execution
        this.log(`Validating ${streamingToolCalls.length} tool calls against constraints...`);
      } else {
        // TEXT-ONLY RESPONSE: Branch on resulting state machine state.
        // The state machine has already dispatched the event and updated counters.
        // A text response is productive — reset the streaming latch counter.
        this._consecutiveToolCallsWithoutResponse = 0;

        // GLOBAL HARD STOP: Max consecutive text-only responses across ALL states
        if (ctx.consecutiveTextOnly >= MAX_CONSECUTIVE_TEXT_ONLY) {
          const nudgeCount = this.trackNudge('text-only-global');
          const nudgeMessage = `You have provided ${ctx.consecutiveTextOnly} consecutive text-only responses without using tools. You MUST call a tool to act on the task, or provide a FINAL ANSWER if the task is complete. Text-only analysis makes no changes.`;
          messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
          this.log(`[NUDGE:text-only-global#${nudgeCount}] ${nudgeMessage}`, 'warn');
          // Escalation: if the same nudge repeats MAX_NUDGE_REPEATS times, hard stop
          if (nudgeCount >= AgentBridge.MAX_NUDGE_REPEATS) {
            const hardStopMessage = `❌ CRITICAL: Text-only global nudge repeated ${nudgeCount} times. Model is stuck narrating without tool calls or a final answer. Terminating session.`;
            this.log(`[ESCALATION] Hard stop after ${nudgeCount} repeated text-only nudges`, 'error');
            messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
            this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
            this._nudgeTypeCounts.clear();
            return;
          }
          continue;
        }

        // ACTION-SPECIFIC TEXT-ONLY LIMIT: After the model has already taken
        // at least one tool call, text-only narration in ACTION means it is
        // stuck repeating itself. Force COMPLETE so the model treats its text
        // as a final answer instead of looping forever.
        if (currentState === AgentState.ACTION
          && this._toolCallHistory
          && this._toolCallHistory.length > 0
          && ctx.consecutiveTextOnly >= MAX_ACTION_TEXT_ONLY) {
          this.log(`ACTION text-only limit reached (${ctx.consecutiveTextOnly}/${MAX_ACTION_TEXT_ONLY}) - forcing COMPLETE as final answer`, 'warn');
          this.stateMachine.dispatch(AgentEvent.TEXT_ONLY);
          continue;
        }

        // ACTION state: Text-only in ACTION state is a protocol violation
        // The state machine's ACTION→ACTION on PLAN_ONLY transition already incremented
        // consecutiveActionViolations and consecutiveTextOnly.
        if (currentState === AgentState.ACTION && ctx.consecutiveActionViolations > 0) {
          const violations = ctx.consecutiveActionViolations;
          this.log(`[PROTOCOL ERROR] Text-only violation #${violations} (consecutiveTextOnly: ${ctx.consecutiveTextOnly}): model ignoring action requirement`, 'error');

          if (violations >= MAX_ACTION_VIOLATIONS) {
            // HARD STOP: After MAX_ACTION_VIOLATIONS, terminate session
            const hardStopMessage = `❌ CRITICAL PROTOCOL ERROR: You have provided text-only responses ${MAX_ACTION_VIOLATIONS} times after taking action.\n\nYou MUST use tools to mutate the workspace (apply_edits, write_file, run_terminal, git_commit).\n\nText-only analysis is PROHIBITED after you've already taken action. You have sufficient information.\n\nSESSION TERMINATED.`;
            this.log(`[PROTOCOL ERROR] Hard stop triggered after ${violations} violations`, 'error');
            messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
            this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
            continue;
          }

          // First violation: Strong nudge (only mutating tools the model has).
          const mutatingOffered = this
            .getOfferedToolNames()
            .filter((n) => ['apply_edits', 'write_file', 'run_terminal', 'git_commit'].includes(n));
          if (mutatingOffered.length === 0) {
            // The allow-list exposes no mutating tool — the model cannot act on
            // the workspace, so do not fabricate a violation. Let the turn end.
            this.log('Action-violation suppressed: no mutating tool offered (allow-list)');
            break;
          }
          const violationNudgeCount = this.trackNudge('action-violation');
          const violationNudge = `⚠️ ACTION REQUIRED: You provided text-only output after already taking action. This is violation #${violations}/${MAX_ACTION_VIOLATIONS}.\n\nYou MUST call a tool that MUTATES the workspace (${mutatingOffered.join(', ')}).\n\nThis is your ONLY warning. Next violation terminates the session.`;
          messages.push({ role: 'user', content: violationNudge, _isNudge: true });
          this.log(`[NUDGE:action-violation#${violationNudgeCount}] ${violationNudge}`, 'warn');
          continue;
        }

        // USER-YIELD GATE (must precede REASONING/PLANNING short-circuits):
        // model addressed the user (question / hand-off) — stop, don't nudge.
        if (detectUserDirectedQuestion(textBuffer.join(''))) {
          this.log('Model asked the user a question — yielding control (no auto-nudge)');
          break;
        }

        // REASONING state: Allow analysis (max 2 turns, enforced by state machine)
        // After the first reasoning turn, nudge the model to call tools instead
        // of continuing to reason without acting.
        if (currentState === AgentState.REASONING) {
          // Yield text to user if not already streamed (non-streaming path).
          // A reasoning-only turn was already shown as a REASONING card — do not
          // re-emit it as the answer text.
          if (options.streaming && !textAlreadyStreamed && !responseIsReasoningOnly) {
            for (const textChunk of textBuffer) {
              yield { type: 'text', text: textChunk, timestamp: Date.now() };
            }
            textAlreadyStreamed = true;
          }
          this.log(`Reasoning phase: Allowing text analysis (turn ${ctx.consecutiveReasoning}/2, text-only count: ${ctx.consecutiveTextOnly})`);
          // COMPLETION CHECK: a text-only turn that carries the FINAL ANSWER
          // marker, or that follows an already-executed tool call, is the
          // model's answer. End the turn instead of nudging it to call another
          // tool — that nudge is what made the model loop (it re-called a tool
          // after it had already answered). (`@anchor:reasoning-completion`)
          const reasoningText = textBuffer.join('');
          const hasFinalMarker = /\bFINAL\s+ANSWER\b/i.test(reasoningText);
          const hadPriorToolCall = messages.some((m) => m.role === 'tool');
          // @task:T34 @doc:changelog.md#fixed
          // A response that is ONLY the promoted reasoning trace (empty content)
          // is narration, not an answer, regardless of length — never complete on
          // it. (`@anchor:reasoning-only-answer`)
          const trimmedReasoning = reasoningText.trim();
          const isNarration = responseIsReasoningOnly
            || (trimmedReasoning.length > 0 && isNarrationOfIntent(trimmedReasoning));
          if (hasFinalMarker || (hadPriorToolCall && !isNarration)) {
            this.log(
              hasFinalMarker
                ? 'Reasoning phase: FINAL ANSWER marker present — completing turn'
                : 'Reasoning phase: text answer after a tool call — completing turn',
            );
            break;
          }
          // On the second reasoning turn, nudge the model to call tools.
          // The force override to PLAN_ONLY only triggers at consecutiveReasoning >= 2
          // (3rd turn), so we nudge earlier to avoid 3 iterations of pure narration.
          if (ctx.consecutiveReasoning >= 1) {
            // Only tools the provider/model actually offers (allow-list aware).
            const offeredTools = this.getOfferedToolNames();
            if (offeredTools.length === 0) {
              // e.g. `experimental_supported_tools: none` — there is nothing to
              // call, so a text answer is the only valid outcome. Let it finish
              // instead of nudging the model toward a tool it does not have.
              this.log('Reasoning phase: no tools offered (allow-list) — allowing completion');
              break;
            }
            const reasoningNudgeCount = this.trackNudge('reasoning-to-tools');
            const reasoningNudge = `You've analyzed the task. Now STOP reasoning and emit a JSON tool call to act on it.\n\nReply with ONLY one JSON object (no prose, no code fences):\n{"name":"tool_name","arguments":{"key":"value"}}\n\nUse one of the available tools (${offeredTools.join(', ')}). Do not just describe what you would do — emit the JSON tool call.`;
            messages.push({ role: 'user', content: reasoningNudge, _isNudge: true });
            this.log(`Reasoning nudge #${reasoningNudgeCount} sent — model must call tools next`);
            // Escalation: hard stop if reasoning nudge repeats MAX_NUDGE_REPEATS times
            if (reasoningNudgeCount >= AgentBridge.MAX_NUDGE_REPEATS) {
              const hardStopMessage = `❌ CRITICAL: Reasoning-to-tools nudge repeated ${reasoningNudgeCount} times. Model is stuck narrating without calling tools. Terminating session.`;
              this.log(`[ESCALATION] Hard stop after ${reasoningNudgeCount} repeated reasoning nudges`, 'error');
              messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
              this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
              this._nudgeTypeCounts.clear();
              return;
            }
          }
          continue;
        }

        // PLANNING state: Allow planning (max 1 turn, enforced by state machine)
        if (currentState === AgentState.PLANNING) {
          // Yield text to user if not already streamed (non-streaming path)
          if (options.streaming && !textAlreadyStreamed) {
            for (const textChunk of textBuffer) {
              yield { type: 'text', text: textChunk, timestamp: Date.now() };
            }
            textAlreadyStreamed = true;
          }
          this.log(`Planning phase: Allowing plan formulation (turn ${ctx.consecutivePlanning}/1, text-only count: ${ctx.consecutiveTextOnly})`);
          continue;
        }

        // PLAN_ONLY nudging: LLM described a plan but didn't call tools
        if (responseEvent === AgentEvent.PLAN_ONLY) {
          const lastBuildError = messages.filter(m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('BUILD FAILED')).pop();
          const trimmedResponse = responseText.trim();
          let nudgeMessage = `STOP describing plans. Emit a JSON tool call NOW — reply with ONLY one JSON object (no prose, no code fences): {"name":"tool_name","arguments":{"key":"value"}}`;

          // TOOL CALL ENFORCEMENT: Detect when LLM mentions specific tools but doesn't call them
          const toolMentionPatterns = [
            { pattern: /apply_edits\s*(?:on|to|for)/i, tool: 'apply_edits', message: 'You mentioned apply_edits but did not call it. CALL apply_edits NOW with the exact file path and edits.' },
            { pattern: /read_file\s*(?:to|for|from)/i, tool: 'read_file', message: 'You mentioned read_file but did not call it. CALL read_file NOW with the exact file path.' },
            { pattern: /write_file\s*(?:to|for|with)/i, tool: 'write_file', message: 'You mentioned write_file but did not call it. CALL write_file NOW with the exact file path and content.' },
            { pattern: /search_files\s*(?:for|with|using)/i, tool: 'search_files', message: 'You mentioned search_files but did not call it. CALL search_files NOW with the exact pattern.' },
            { pattern: /run_terminal\s*(?:with|using|command)/i, tool: 'run_terminal', message: 'You mentioned run_terminal but did not call it. CALL run_terminal NOW with the exact command.' }
          ];

          for (const { pattern, tool, message } of toolMentionPatterns) {
            if (pattern.test(trimmedResponse)) {
              nudgeMessage = message;
              this.log(`TOOL CALL ENFORCEMENT: LLM mentioned ${tool} but didn't call it`, 'warn');
              break;
            }
          }

          // Add specific file context if available
          if (lastBuildError) {
            const content = lastBuildError.content as string;
            const fileMatch = content.match(/FILES TO READ AND FIX:[\s\S]*?(?:COMPILER ERRORS|$)/);
            if (fileMatch) {
              const files = fileMatch[0].split('\n').filter(line => line.includes('.kt:') || line.includes('.java')).map(line => line.replace(/^\s*-\s*/, '').trim());
              nudgeMessage += `\n\nBuild failed. Use apply_edits to fix:\n${files.map(f => `- ${f}`).join('\n')}`;
            }
          }

          messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
          this.log(`[NUDGE:plan-only-tool-enforcement] ${nudgeMessage}`, 'warn');
          continue;
        }

        // Default: early text-only (before action phase) — gentle nudge.
        // NOTE: ctx.consecutiveTextOnly is already updated by the state machine
        // transition that ran before this branch. Do NOT increment here — that
        // caused double counting (state machine + this line).
        this.log(`Text-only response (consecutiveTextOnly: ${ctx.consecutiveTextOnly}): model provided analysis without tool calls`);
        if (ctx.consecutiveTextOnly >= MAX_CONSECUTIVE_TEXT_ONLY) {
          this.log(`Text-only streak at ${ctx.consecutiveTextOnly} - nudging model to use tools (continuing)`, 'warn');
        }
        // @task:T32 — When tools have already been called, the generic nudge is
        // too weak: the model keeps narrating instead of acting on results or
        // finishing. Give it a specific directive based on prior tool calls and
        // detect any tools mentioned in the narration so we can point to them.
        const trimmedResponse = responseText.trim();
        const lowerResponse = trimmedResponse.toLowerCase();
        const toolMentionPatterns = [
          // Natural language "read" references to specific files
          { pattern: /(?:read|look at|check|open|view)\s+(?:the\s+)?(README|AGENTS|changelog|package\.json|\w+\.(?:md|kt|java|ts|js|json|xml|gradle|yml|yaml))\b/i, tool: 'read_file', message: null },
          // Literal tool name references
          { pattern: /read_file\s*(?:to|for|from|on|the)?\s*(['"]?)([^'"]+\.md|['"]?[^'"]*\.kt|['"]?[^'"]*)/i, tool: 'read_file', message: null },
          { pattern: /apply_edits\s*(?:on|to|for)/i, tool: 'apply_edits', message: null },
          { pattern: /write_file\s*(?:to|for|with)/i, tool: 'write_file', message: null },
          { pattern: /search_files\s*(?:for|with|using)/i, tool: 'search_files', message: null },
          { pattern: /run_terminal\s*(?:with|using|command)/i, tool: 'run_terminal', message: null },
          { pattern: /list_directory/i, tool: 'list_directory', message: null },
        ];

        let nudgeMessage = null;
        let detectedTool = null;
        let detectedFile = null;
        for (const { pattern, tool, message } of toolMentionPatterns) {
          const match = trimmedResponse.match(pattern);
          if (match) {
            detectedTool = tool;
            detectedFile = match[1] || match[2] || null;
            this.log(`TOOL CALL ENFORCEMENT: LLM mentioned ${tool} but didn't call it`, 'warn');
            break;
          }
        }

        if (detectedTool === 'read_file' && detectedFile) {
          nudgeMessage = `You mentioned reading "${detectedFile}" but did not call read_file. CALL read_file NOW with path: "${detectedFile}". Text-only responses make no changes.`;
        } else if (detectedTool) {
          nudgeMessage = `You mentioned ${detectedTool} but did not call it. CALL ${detectedTool} NOW with the required arguments. Text-only responses make no changes.`;
        } else if (this._toolCallHistory && this._toolCallHistory.length > 0) {
          const lastTool = this._toolCallHistory[this._toolCallHistory.length - 1];
          nudgeMessage = `You already called ${lastTool.toolName} and received results — either call a tool to act on them now, or provide a FINAL ANSWER if the task is complete. Text-only responses make no changes.`;
        }

        if (!nudgeMessage) {
          const offered = this.getOfferedToolNames();
          const toolHint = offered.length > 0 ? ` Available tools: ${offered.join(', ')}.` : '';
          nudgeMessage = `You provided analysis without emitting a tool call. To act, reply with ONLY one JSON object (no prose, no code fences):\n{"name":"tool_name","arguments":{"key":"value"}}.${toolHint}\nIf the task is complete, reply with a final answer starting with FINAL ANSWER:`;
        }

        messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
        this.log(`[NUDGE:default-text-only] ${nudgeMessage}`, 'warn');
        continue;
      }

      // STATE: CONSTRAINTS - Validate tool calls
      // Dispatch TOOL_CALLS_RECEIVED again to transition from ACTION → CONSTRAINTS.
      // The first dispatch (above) handled intention switching (REASONING/PLANNING → ACTION).
      // This second dispatch moves into the constraint validation phase.
      const preConstraintsState = this.stateMachine.state;
      this.stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      if (this.stateMachine.state !== preConstraintsState) {
        this.logStateTransition(preConstraintsState, this.stateMachine.state, AgentEvent.TOOL_CALLS_RECEIVED, 'Moving to constraint validation');
      }
      // Phase trace (issue #6): phase -> tools offered -> tools chosen this turn
      this.diag.logPhaseTrace(this.stateMachine.state, _offeredToolNames, streamingToolCalls.map(tc => tc.name), this.currentIteration);
      const toolCallObjs = streamingToolCalls.map(tc => ({ toolName: tc.name, args: tc.arguments }));
      const validation = this.stateMachine.validateConstraints(toolCallObjs);
      
      if (!validation.passed) {
        this.log(`Constraints validation failed: ${validation.violations.join(', ')}`);
        this.stateMachine.dispatch(AgentEvent.PLAN_INVALID, {
          constraintsValidation: validation,
        });
        
        // Inject constraint violations as user message
        messages.push({ 
          role: 'user', 
          content: `⚠️ Plan validation failed:\n${validation.violations.join('\n')}\n\nPlease revise your tool calls to comply with constraints.`,
          _isNudge: true
        });
        continue;
      }
      
      if (validation.warnings.length > 0) {
        this.log(`Constraints warnings: ${validation.warnings.join(', ')}`);
      }
      
      this.stateMachine.dispatch(AgentEvent.PLAN_VALIDATED, {
        constraintsValidation: validation,
        safetyFlags: validation.safetyFlags,
        validatedToolCalls: streamingToolCalls.map(tc => ({ toolName: tc.name, args: tc.arguments, toolCallId: tc.id })),
      });
      
      // STATE: SEQUENCE - Optimize execution order
      this.log('Optimizing tool execution sequence...');
      const optimizedSequence = this.stateMachine.optimizeSequence(
        streamingToolCalls.map(tc => ({ toolName: tc.name, args: tc.arguments, toolCallId: tc.id }))
      );
      
      this.stateMachine.dispatch(AgentEvent.SEQUENCE_READY, {
        executionSequence: optimizedSequence,
      });
      
      // LOOP DETECTION - Skip for search_files on first failure (auto-explore will guide)
      const repeatCountMap = new Map<string, number>();
      const shouldNudge: string[] = [];
      const thisIterationCalls = new Map<string, string>();
      // Calls surviving dedup — the execution loop must iterate
      // THIS list (it previously iterated the raw list, so the "DUPLICATE:
      // Skipping" log lied and every duplicate executed).
      const executableToolCalls: typeof streamingToolCalls = [];

      for (const toolCall of streamingToolCalls) {
        // Safety check: skip tool calls with no name (shouldn't happen, but be defensive)
        if (!toolCall.name) {
          this.log(`Skipping tool call with missing name: ${JSON.stringify(toolCall)}`, 'warn');
          continue;
        }
        
        const normalizedArgs = { ...toolCall.arguments };
        if (toolCall.name === 'list_directory' && !('recursive' in normalizedArgs)) normalizedArgs.recursive = false;
        
        const argsSignature = JSON.stringify(normalizedArgs);
        const normalizedToolName = toolCall.name.toLowerCase().replace(/[_-]/g, '');
        const callKey = `${normalizedToolName}:${argsSignature}`;
        
        if (thisIterationCalls.has(callKey)) {
          this.log(`DUPLICATE: Skipping ${toolCall.name} (same args in same iteration)`);
          continue;
        }
        thisIterationCalls.set(callKey, argsSignature);
        
        // Skip loop detection for search_files if we're in auto-explore mode (first failed search)
        const isAutoExploreMode = toolCall.name === 'search_files' && this.searchPatternCache.failedSearchCount === 1;
        
        if (!isAutoExploreMode && this.stateMachine.detectLoop(toolCall.name, normalizedArgs, iteration)) {
          this.log(`LOOP DETECTED: ${toolCall.name} with same arguments - adding nudge`, 'warn');
          
          // Add nudge to try different approach instead of stopping
          const loopTool = toolCall.name;
          const nudgeMessage = `⚠️ You just called ${loopTool} with the same arguments. Try a DIFFERENT approach:
- If exploring: read a DIFFERENT file or list another directory
- If searching: try a different pattern or examine results you already have
- If stuck: summarize what you've learned and take ACTION (edit, build, commit)

Do NOT call ${loopTool} again with similar arguments.`;
          
          messages.push({ role: 'user', content: nudgeMessage, _isNudge: true });
          
          // Record the loop but continue - the nudge should redirect the agent
          this.stateMachine.dispatch(AgentEvent.LOOP_DETECTED);
          this.logStateTransition(this.stateMachine.state, this.stateMachine.state, AgentEvent.LOOP_DETECTED, `Tool loop: ${toolCall.name} - nudge added`);
        }
        
        // Only track history for non-search tools during auto-explore
        if (!isAutoExploreMode) {
          toolCallHistory.push({ toolName: toolCall.name, argsSignature, iteration });
        }
        executableToolCalls.push(toolCall); // 
      }

      // Apply the dedup result before execution/history. Identical
      // calls here are usually an empty-arguments batch (every call signs as
      // `name:{}`), which previously executed N times, tool-guard blocked N
      // times, and hard-stopped the turn at 5 consecutive errors.
      if (executableToolCalls.length < streamingToolCalls.length) {
        this.log(`Duplicate filter: executing ${executableToolCalls.length}/${streamingToolCalls.length} tool calls`);
        streamingToolCalls = executableToolCalls;
      }

      // Empty-arguments batch guard: if EVERY call in the batch is
      // missing required parameters, the response is malformed (gateway/model
      // dropped the arguments) — do not execute any of them. Divert to a
      // corrective nudge and retry the iteration; cap consecutive diversions
      // so a persistently malformed provider still terminates via the normal
      // error path. (`@anchor:malformed-tool-batch`) (`@doc:changelog.md#unreleased`)
      const missingParamsOf = (name: string, args: Record<string, any>): string[] => {
        const def = this.toolRegistry.getTool(name) as any;
        const required: string[] = Array.isArray(def?.parameters?.required) ? def.parameters.required : [];
        return required.filter(p => args?.[p] === undefined || args?.[p] === null || args?.[p] === '');
      };
      const malformedCalls = streamingToolCalls.filter(tc => missingParamsOf(tc.name, tc.arguments).length > 0);
      if (malformedCalls.length === 0) {
        this._consecutiveMalformedBatches = 0;
      } else if (malformedCalls.length === streamingToolCalls.length && this._consecutiveMalformedBatches < 3) {
        this._consecutiveMalformedBatches++;
        const detail = malformedCalls.map(tc => `${tc.name} (missing: ${missingParamsOf(tc.name, tc.arguments).join(', ')})`).join('; ');
        this.log(`MALFORMED TOOL BATCH: all ${malformedCalls.length} call(s) missing required arguments — ${detail}. Diverting to corrective nudge (${this._consecutiveMalformedBatches}/3)`, 'warn');
        messages.push({
          role: 'user',
          content: `⚠️ Your previous tool calls arrived WITHOUT their required arguments: ${detail}.\nName-only tool calls cannot execute. Resend each call WITH its arguments as a JSON object, e.g. {"path":"vscode-app/src"} or {"pattern":"AgentTabManager","path":"vscode-app/src"}.`,
          _isNudge: true,
        });
        if (options.streaming) {
          yield { type: 'thinking', message: '⚠️ Tool calls arrived without arguments — asking the model to resend them with arguments', timestamp: Date.now() };
        }
        continue;
      }

      if (shouldNudge.length > 0) {
        messages.push({ role: 'user', content: `NOTICE: You called ${[...new Set(shouldNudge)].join(', ')} with same arguments. Try a DIFFERENT approach.`, _isNudge: true });
      }

      // STATE: EXECUTE - Execute tools
      this.stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      const currentIterationToolCalls: ToolCall[] = [];
      // Record the message array length before tool execution so we can insert
      // the assistant "Executed:" message BEFORE the tool results (standard ordering).
      const preToolExecutionLength = messages.length;

      // Guidance generated inside the loop. It is appended AFTER all tool
      // results, so an assistant `tool_calls` turn is always immediately
      // followed by the results it answers (official DeepSeek API: 400
      // "must be followed by tool messages" / "tool must be a response to a
      // preceding message with tool_calls").
      // (`@anchor:tool-call-round-trip`)
      const deferredNotes: Array<{ role: 'user' | 'assistant' | 'system' | 'tool'; content: string; _isAuto?: boolean; _isNudge?: boolean }> = [];

      // A tool call failed when it returned an error, or (read_file only) when
      // the path did not exist. Any failure sends the state machine EXECUTE →
      // PLAN (replan) instead of EXECUTE → VERIFY, so the model corrects the
      // call from the feedback it just received instead of grinding forward
      // through VERIFY iterations on the same broken calls. (`@anchor:tool-fail-replan`)
      let hadToolFailure = false;
      for (const toolCall of streamingToolCalls) {
        // Check for cancellation before each tool execution
        const cancelSource = this.getCancellationTokenSource();
        if (cancelSource?.token.isCancellationRequested) {
          this.log('Tool execution cancelled by user');
          break;
        }
        
        const startTime = Date.now();
        
        if (options.streaming) {
          if (!startedToolCallIds.has(toolCall.id)) {
            yield { type: 'tool_call_started', toolName: toolCall.name, args: toolCall.arguments, timestamp: Date.now() };
            
            // Emit state change for monitoring
            yield { 
              type: 'state_change', 
              from: this.stateMachine.state, 
              to: AgentState.EXECUTE, 
              event: AgentEvent.TOOL_CALLS_RECEIVED,
              timestamp: Date.now() 
            };
          }
        }

        const toolCallObj: ToolCall = { toolName: toolCall.name, args: toolCall.arguments, toolCallId: toolCall.id };
        let toolResult: ToolResult | null = null;

        try {
          this.log(`Executing tool: ${toolCall.name} args=${JSON.stringify(toolCall.arguments)}`, 'info');
          const toolExecStart = Date.now();
          const result = await this.executeToolRateLimited(toolCall);
          this.log(`Tool execution finished: ${toolCall.name} (${Date.now() - toolExecStart}ms, error=${result.error ?? 'none'})`, result.error ? 'warn' : 'info');
          toolCallObj.result = result.result;
          if (result.error) toolCallObj.error = result.error;
          toolResult = result;

          // Track tool failures: any tool that returned an error, or a
          // read_file on a missing path (FILE_NOT_FOUND is a result, not an
          // error, but it is still a failed call the model must correct).
          if (result.error || (toolCall.name === 'read_file' && typeof result.result === 'string' && result.result.trim() === 'FILE_NOT_FOUND')) {
            hadToolFailure = true;
          }
          
          if (result.error) {
            this.log(`Tool ${toolCall.name} failed: ${result.error}`, 'error');
            this._lastToolResultLength = 0;
          } else {
            this.log(`Tool ${toolCall.name} completed successfully`, 'info');
            this._lastToolResultLength = result.result?.length || 0;
          }

          const durationMs = Date.now() - startTime;

          // Record in state machine for loop detection and metrics
          this.stateMachine.recordToolCall(toolCall.name, toolCall.arguments, result.result, result.error, durationMs);
          
          // BELIEF REVISION: Analyze observation for contradictions with existing beliefs
          if (!result.error && toolResult?.result) {
            try {
              const planPath = path.join(this.workspaceRoot, 'plan.md');
              const planContent = this._cachedPlanContent || (fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf-8') : '');
              if (!this._cachedPlanContent && fs.existsSync(planPath)) {
                this._cachedPlanContent = planContent;
              }
              
              const analysis = this.beliefTracker.analyzeObservation(toolCall.name, toolCall.arguments, result.result, planContent);
              
              // Handle contradictions
              if (analysis.contradictions.length > 0) {
                this.log(`BELIEF REVISION: ${analysis.contradictions.length} contradiction(s) detected`, 'warn');
                for (const contradiction of analysis.contradictions) {
                  this.log(`  - ${contradiction.explanation}`, 'warn');
                }
                
                // Apply plan updates if any
                if (analysis.planUpdates.length > 0 && fs.existsSync(planPath)) {
                  this.log(`Applying ${analysis.planUpdates.length} plan update(s)...`);
                  const lines = planContent.split('\n');
                  for (const update of analysis.planUpdates) {
                    if (update.line <= lines.length) {
                      lines[update.line - 1] = update.newText;
                      this.log(`  Line ${update.line}: ${update.reason}`);
                    }
                  }
                  const updatedPlan = lines.join('\n');
                  await fs.promises.writeFile(planPath, updatedPlan, 'utf-8');
                  this._cachedPlanContent = updatedPlan;
                }
                
                // Update state machine context
                const ctx = this.stateMachine.context;
                ctx.contradictionsDetected += analysis.contradictions.length;
                ctx.pendingPlanUpdates.push(...analysis.planUpdates.map(u => ({
                  line: u.line,
                  oldText: u.oldText,
                  newText: u.newText,
                  reason: u.reason,
                })));
                
                // Transition to BELIEF_REVISION state if contradictions found
                if (analysis.needsReplanning) {
                  this.stateMachine.dispatch(AgentEvent.CONTRADICTIONS_DETECTED);
                  this.logStateTransition(AgentState.BELIEF_REVISION, AgentState.PLANNING, AgentEvent.CONTRADICTIONS_DETECTED, 'Contradictions detected, replanning');
                }
              } 
              // Handle stalling (exploration without learning)
              else if (analysis.isStalling) {
                this.log(`BELIEF REVISION: Stalling detected - ${analysis.stallingReason}`, 'warn');
                
                // Add nudge to force action
                const stallingNudge = `⚠️ EXPLORATION STALLING DETECTED\n\nYour ${toolCall.name} call returned no new information. You are stuck in an exploration loop.\n\nSTOP exploring and TAKE ACTION now:\n- If you've gathered enough information, start implementing (apply_edits, write_file)\n- If you need more info, be SPECIFIC about what you're looking for\n- If stuck, provide a FINAL ANSWER summarizing what you've learned\n\nContinued exploration without action will terminate this session.`;
                
                messages.push({ role: 'user', content: stallingNudge, _isNudge: true });
                this.log('Stalling nudge added - forcing action');
                
                // Force transition to PLANNING
                this.stateMachine.dispatch(AgentEvent.CONTRADICTIONS_DETECTED);
              }
              else {
                // No contradictions, continue to VERIFY
                // OBSERVATION_ANALYZED is dispatched once per batch after the
                // tool execution loop (see below), not per tool. Firing it per
                // tool caused EXECUTE → BELIEF_REVISION → COMPLETE after two
                // clean results, silently ending the turn with unexecuted calls.
              }
            } catch (e: any) {
              this.log(`Belief analysis failed: ${e.message}`, 'warn');
              // Non-critical failure, continue execution
            }
          }

          if (options.streaming) {
            yield { type: 'tool_call_completed', toolName: toolCall.name, args: toolCall.arguments, result: result.result, sources: result.sources, error: result.error, durationMs: durationMs, timestamp: Date.now() };
          }
        } catch (error: any) {
          toolCallObj.error = error.message;
          this.log(`Tool ${toolCall.name} execution failed with exception: ${error.message}`, 'error');
          this.log(`Stack trace: ${error.stack}`, 'error');
          this.stateMachine.recordToolCall(toolCall.name, toolCall.arguments, undefined, error.message);
          if (options.streaming) {
            yield { type: 'tool_call_completed', toolName: toolCall.name, args: toolCall.arguments, result: `Error: ${error.message}`, sources: [], timestamp: Date.now() };
            yield { type: 'error', error: `TOOL_EXECUTION_FAILED: ${toolCall.name}: ${error.message}`, timestamp: Date.now() };
          }
        }

        currentIterationToolCalls.push(toolCallObj);
        toolCalls.push(toolCallObj);
        
        // CRITICAL: Add tool result to conversation history so model sees it
        if (toolResult && !toolResult.error) {
          // FIX: read_file needs a much larger cap than other tools. The default
          // MAX_TOOL_RESULT_LENGTH (2000) truncates every file to its first ~47
          // lines, which starves the model and causes an infinite exploration
          // loop (see session 2026-10-25: 10x read_file on FreeDeepSeekProvider.ts
          // returning identical 2000-char prefix each time).
          const capForTool = toolCall.name === 'read_file'
            ? AgentBridge.MAX_READ_FILE_RESULT_LENGTH
            : AgentBridge.MAX_TOOL_RESULT_LENGTH;
          const fullLen = toolResult.result.length;
          let resultContent: string;
          if (fullLen > capForTool) {
            // Explicit truncation marker so the model knows it can request a
            // narrower range instead of re-issuing the same call.
            resultContent =
              toolResult.result.substring(0, capForTool) +
              `\n\n[TRUNCATED: showing ${capForTool} of ${fullLen} chars. ` +
              `Call read_file with offset/limit to read the rest.]`;
            this.log(`Tool result TRUNCATED for ${toolCall.name}: ${fullLen} → ${capForTool} chars (marker appended)`);
          } else {
            resultContent = toolResult.result;
          }
          messages.push({
            role: 'tool',
            content: resultContent,
            tool_call_id: toolCallObj.toolCallId
          });
          this.log(`Tool result added to history: ${toolCall.name} → ${resultContent.length} chars`);
        } else if (toolResult?.error) {
          // For search_files overflow/empty, do NOT poison history with the bare
          // error code — the model can't act on "MANY_RESULTS". The block below
          // (L2395) injects an actionable narrow-search hint instead.
          if (toolCall.name === 'search_files' &&
              (toolResult.error === 'MANY_RESULTS' || toolResult.error === 'NO_RESULTS')) {
            this.log(`Search ${toolResult.error} suppressed from history (hint injected below)`);
          } else {
            messages.push({
              role: 'tool',
              content: `Error: ${toolResult.error}`,
              tool_call_id: toolCallObj.toolCallId
            });
            this.log(`Tool error added to history: ${toolCall.name} → ${toolResult.error}`);
          }
        }
        
        // OPTIMIZATION #2: Smart search strategy - narrow patterns after MANY_RESULTS
        // When search_files returns too many results, guide the agent to use more specific patterns.
        // Injected guidance must NOT sit between later tool results and the
        // assistant turn that produced them, so it is queued and appended after
        // the loop (`deferredNotes`).
        // (`@anchor:tool-call-round-trip`)
        if (toolCall.name === 'search_files' && (toolResult?.error === 'MANY_RESULTS' || toolResult?.error === 'NO_RESULTS')) {
          const originalPattern = toolCall.arguments?.pattern || toolCall.arguments?.query;
          if (originalPattern && typeof originalPattern === 'string') {
          const pipeCount = (originalPattern.match(/\|/g) || []).length;
          
          if (pipeCount >= 1) {
            // Pattern has multiple alternatives - suggest splitting into separate searches
            const patterns = originalPattern.split('|').map((p: string) => p.trim()).filter((p: string) => p.length > 0);
            const singlePattern = patterns[0] || originalPattern;
            
            const narrowSearchMessage = `[SEARCH OPTIMIZATION] Your search "${originalPattern}" returned too many results.
            
Instead of searching for multiple patterns at once, search for ONE specific term:
  search_files(pattern: "${singlePattern}", path: "vscode-app/src/providers")

OR narrow the search path:
  search_files(pattern: "${singlePattern}", path: "vscode-app/src/providers/deepseek")

TIP: After finding relevant files, READ them directly instead of searching more.`;
            
            // Injected guidance is NOT a tool result: a `tool` message without a
            // preceding assistant `tool_calls` entry is rejected by the official
            // DeepSeek API (400). Deliver it as a user note AFTER the loop.
            deferredNotes.push({
              role: 'user',
              content: narrowSearchMessage,
              _isAuto: true
            });
            this.log(`Search optimization: MANY_RESULTS for "${originalPattern}" - suggesting narrower pattern`);
          } else if (originalPattern.length > 20) {
            // Long single pattern - suggest shorter, more targeted search
            const shortPattern = originalPattern.split(/[\s|]/)[0].substring(0, 15);
            
            const narrowSearchMessage = `[SEARCH OPTIMIZATION] Your search pattern is too broad.
            
Try a SHORTER, more specific pattern:
  search_files(pattern: "${shortPattern}", path: "vscode-app/src")

OR read files you already found instead of searching again.`;
            
            deferredNotes.push({
              role: 'user',
              content: narrowSearchMessage,
              _isAuto: true
            });
            this.log(`Search optimization: pattern too long (${originalPattern.length} chars) - suggesting shorter pattern`);
          }
          } // end if (originalPattern valid)
        }
        
        // Track consecutive tool errors to detect when agent is stuck
        if (toolResult?.error) {
          this._consecutiveToolErrors = (this._consecutiveToolErrors || 0) + 1;
          
          // CRITICAL: Stop after 5 consecutive errors to prevent wasting tokens
          if (this._consecutiveToolErrors >= 5) {
            const hardStopMessage = `❌ CRITICAL: ${this._consecutiveToolErrors} consecutive tool failures. STOP immediately.
            
You are calling tools incorrectly. DO NOT continue with the current approach.

Common mistakes:
- run_terminal: Use ONLY for shell commands (dir, type, cd, gradlew, npm) - NOT for code snippets
- write_file/apply_edits: Use for code changes - NOT run_terminal
- read_file: Use to read files - NOT to execute code

Reset your approach completely. If unsure, ask for clarification.`;
            
            messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
            this.log(`HARD STOP: ${this._consecutiveToolErrors} consecutive errors - terminating turn`, 'error');
            
            // Must actually END the turn. Previously this only reset counters and
            // pushed a nudge, so the loop kept running for 30+ more iterations after
            // the "HARD STOP: 5 consecutive errors" line (11:15:15 → 11:19:13 runaway).
            this._setForceActionMode(false);
            this._consecutiveToolErrors = 0;
            this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
            if (options.streaming) {
              if (!textAlreadyStreamed) {
                for (const textChunk of textBuffer) {
                  yield { type: 'text', text: textChunk, timestamp: Date.now() };
                }
              }
              yield { type: 'done', outcome: 'error', timestamp: Date.now(), iterations: iteration };
            }
            return;
          } else if (this._consecutiveToolErrors >= 3) {
            const nudgeMessage = `⚠️ You've had ${this._consecutiveToolErrors} consecutive tool failures. Change your approach:
- If terminal commands fail: check the OS (Windows uses 'dir', 'type', 'cd' - NOT 'ls', 'cat', 'pwd')
- If file operations fail: verify the path exists first
- If searches fail: try a different pattern or explore directories
- Consider using a different tool category entirely`;
            
            deferredNotes.push({ role: 'user', content: nudgeMessage, _isNudge: true });
            this.log(`Consecutive error nudge added after ${this._consecutiveToolErrors} failures`);
          }
        } else {
          // Reset on success
          this._consecutiveToolErrors = 0;
        }
        
        // AUTO-EXPLORE: Track failed searches and guide agent to explore directories
        // SIMILAR SEARCH DETECTION: Detect variant patterns of previous searches
        if (toolCall.name === 'search_files') {
          const searchPattern = toolCall.arguments?.pattern || toolCall.arguments?.query;
          if (searchPattern && typeof searchPattern === 'string') {
            // Check for similar search patterns (variants of previous searches)
            const similarPattern = this.findSimilarSearch(searchPattern);
            if (similarPattern) {
              const similarSearchMessage = `[AUTO] You've already searched for a similar pattern ("${similarPattern}"). The results won't change. Read the files you found instead of searching again with a slightly different pattern.`;
              deferredNotes.push({
                role: 'user',
                content: similarSearchMessage,
                _isAuto: true
              });
              this.log(`Similar search detected: "${searchPattern}" is similar to previous "${similarPattern}"`);
            }
            
            // Record this search pattern for future detection
            this.recordSearchPattern(searchPattern);
            
            // Check if search returned no results
            if (toolResult?.result && toolResult.result.includes('No files found')) {
              this.searchPatternCache.failedSearchCount++;
              this.searchPatternCache.lastSearchPattern = searchPattern;
            
            // First failed search - use domain knowledge to guide exploration
            if (this.searchPatternCache.failedSearchCount === 1) {
              // Use domain-aware directories if available
              const directoriesToList = this._suggestedDirectories.length > 0 
                ? this._suggestedDirectories 
                : [this.workspaceRoot];
              
              const domainContext = this._domainResolution?.primaryDomain !== 'unknown'
                ? `This appears to be a **${this._domainResolution.primaryDomain}** task.\n\n`
                : '';
              
              const exploreMessage = `[AUTO-EXPLORE] Search for "${searchPattern}" found nothing.

${domainContext}Instead of searching again, explore these directories first:
${directoriesToList.map(d => `  - ${d}`).join('\n')}

TIP: Use list_directory on these folders to understand the structure, THEN search or read specific files.

Example:
  list_directory(path: "${directoriesToList[0] || 'frontend/src'}")
`;
              deferredNotes.push({
                role: 'user',
                content: exploreMessage,
                _isAuto: true
              });
              this.log(`Auto-explore: Listed ${directoriesToList.length} directories after failed search for "${searchPattern}" (domain: ${this._domainResolution?.primaryDomain || 'unknown'})`);
            } else if (this.searchPatternCache.failedSearchCount >= 2) {
              // Second failed search - stronger nudge
              const domainTip = this._domainResolution?.primaryDomain !== 'unknown'
                ? ` Focus on ${this._domainResolution.primaryDomain} directories.`
                : '';
              this._autoNudge = `⚠️ You've searched ${this.searchPatternCache.failedSearchCount} times without finding results. STOP searching. Use list_directory to explore the project structure first.${domainTip}`;
            }
          } else {
            // Successful search - reset counter
            this.searchPatternCache.failedSearchCount = 0;
            this.searchPatternCache.lastSearchPattern = null;
          }
          } // end if (searchPattern valid)
        }
      }

      // OBSERVATION_ANALYZED fires once per tool batch, only from EXECUTE state.
      // Moved out of the per-tool loop to prevent EXECUTE → BELIEF_REVISION → COMPLETE
      // after two clean results, which silently ended turns with unexecuted tool calls.
      if (this.stateMachine.state === AgentState.EXECUTE) {
        this.stateMachine.dispatch(AgentEvent.OBSERVATION_ANALYZED);
      }

      // Guidance generated during the loop is appended AFTER every tool result
      // of this iteration. Placing it earlier splits the assistant
      // `tool_calls` turn from its results, which the official DeepSeek API
      // rejects with 400 ("insufficient tool messages following tool_calls
      // message"). (`@anchor:tool-call-round-trip`)
      if (deferredNotes.length > 0) {
        for (const note of deferredNotes) {
          messages.push(note as LLMMessage);
        }
        this.log(`Deferred ${deferredNotes.length} injected note(s) after the tool results`);
        deferredNotes.length = 0;
      }

      let assistantContent = responseText;
      // @task:T31 — Don't echo "Executed: toolName" as assistant content; it leaks
      // into later turns and gets re-narrated as duplicated text. tool_calls field
      // already records what was called.
      // When model outputs text prose alongside actual JSON tool calls, don't save
      // the prose to history — it teaches the model that "I will: Calling X" is valid.
      if (currentIterationToolCalls.length > 0) {
        assistantContent = '';
      } else if (!assistantContent || assistantContent.trim() === '') {
        assistantContent = 'No tool calls.';
      }
      
      // Insert the assistant "Executed:" message BEFORE the tool results (at the
      //
      // `reasoning_content` is carried along because DeepSeek rejects the next
      // request (400) when `tools` is sent and prior assistant turns lost their
      // reasoning. Other providers ignore the extra field. (`@anchor:reasoning-round-trip`)
      //
      // Server-tool blocks (`server_tool_calls[]` / `annotations[]`) are stored
      // VERBATIM as well: the API pairs each call with its result and restores a
      // read page from its `signature`. Dropping them still succeeds, but the
      // pages read earlier leave the context. They are not `tool_calls` and are
      // never executed by this loop. (`@verify:2026-11-16`)
      const assistantReasoning = (iterationReasoning || '').trim();
      const serverToolBlocks: Record<string, any> = {
        ...(Array.isArray(iterationServerToolBlocks.server_tool_calls) && iterationServerToolBlocks.server_tool_calls.length > 0
          ? { server_tool_calls: iterationServerToolBlocks.server_tool_calls }
          : {}),
        ...(Array.isArray(iterationServerToolBlocks.annotations) && iterationServerToolBlocks.annotations.length > 0
          ? { annotations: iterationServerToolBlocks.annotations }
          : {}),
      };
      if (currentIterationToolCalls.length > 0) {
        // The assistant turn MUST carry `tool_calls` matching the `tool_call_id`
        // of every result below it. Tool calls extracted from plain text have no
        // native counterpart, so the history loses the link and the official
        // DeepSeek API rejects the next request with 400 ("Messages with role
        // 'tool' must be a response to a preceding message with 'tool_calls'").
        // Reconstruct the field from what we executed.
        // (`@anchor:tool-call-round-trip`)
        const toolCallsForHistory = currentIterationToolCalls.map((tc, idx) => ({
          id: tc.toolCallId || `call_${iteration}_${idx}`,
          type: 'function',
          function: { name: tc.toolName, arguments: JSON.stringify(AgentBridge.normalizeToolArguments(tc.args)) },
        }));
        // The assistant turn must sit immediately BEFORE its tool results.
        // `preToolExecutionLength` is exactly where this iteration's first tool
        // result was pushed (nothing else is appended inside the loop), so the
        // insert stays there. Advancing past `tool` messages would place the
        // assistant turn after its own results and break the contract.
        messages.splice(preToolExecutionLength, 0, {
          role: 'assistant',
          content: assistantContent || '',
          tool_calls: toolCallsForHistory,
          ...(assistantReasoning ? { reasoning_content: assistantReasoning } : {}),
          ...serverToolBlocks,
        } as LLMMessage);
      } else {
        messages.push({
          role: 'assistant',
          content: assistantContent || '',
          ...(assistantReasoning ? { reasoning_content: assistantReasoning } : {}),
          ...serverToolBlocks,
        } as LLMMessage);
      }

        // Record tool calls in history for pattern detection
        if (currentIterationToolCalls.length > 0) {
          // Count iterations with tool calls, not individual calls.
          // Reset when the model also provides text (productive response).
          if (responseText && responseText.trim().length > 0) {
            this._consecutiveToolCallsWithoutResponse = 0;
          } else {
            this._consecutiveToolCallsWithoutResponse += 1;
          }
          currentIterationToolCalls.forEach(tc => {
            this._toolCallHistory.push({ toolName: tc.toolName, args: tc.args, iteration });
          });

        // --- NEW: Loop detection ------------------------------------------------
        // If the same tool+args pattern repeats, force a hard stop.
        const loopDetected = this.stateMachine.detectLoop(
          currentIterationToolCalls[0].toolName,
          currentIterationToolCalls[0].args,
          this.currentIteration
        );
        if (loopDetected) {
          const loopTool = currentIterationToolCalls[0].toolName;
          // A2/A3 escalation: track consecutive detections. First hit -> nudge;
          // second hit -> hard-stop via FSM (LOOP_DETECTED routes EXECUTE/PLAN -> FAILED).
          (this as any)._loopDetectCount = ((this as any)._loopDetectCount || 0) + 1;
          if ((this as any)._loopDetectCount >= 2) {
            this.log(`LOOP ESCALATION: ${loopTool} repeated after nudge (count=${(this as any)._loopDetectCount}). Dispatching LOOP_DETECTED.`, 'error');
            this.stateMachine.dispatch(AgentEvent.LOOP_DETECTED);
            messages.push({ role: 'user', content: `❌ STOPPED: repeated tool call pattern (${loopTool}) persisted after a warning. Terminating to avoid an infinite loop.`, _isNudge: true });
            this._setForceActionMode(false);
          } else {
            const loopMsg = `❌ CRITICAL: Detected repeated tool call pattern (${loopTool}). STOP exploring and provide a final answer.`;
            messages.push({ role: 'user', content: loopMsg, _isNudge: true });
            this._setForceActionMode(false);
          }
        } else if (this.stateMachine.detectRepeatedErrorClass(this.currentIteration)) {
          // Repeated error class detected - stop the turn and report to user
          this.log(`REPEATED ERROR CLASS: Same error pattern persisted 3+ times - forcing action stop.`, 'warn');
          const errorMsg = `❌ STOPPED: The same tool error has persisted across multiple attempts. STOP exploring and provide a final answer or take direct action.`;
          messages.push({ role: 'user', content: errorMsg, _isNudge: true });
          this._setForceActionMode(false);
        } else {
          // Not a loop -> reset the escalation counter.
          (this as any)._loopDetectCount = 0;
        }
        // -----------------------------------------------------------------------
        
        // Keep history bounded (last 20 calls)
        if (this._toolCallHistory.length > 20) {
          this._toolCallHistory.shift();
        }
        
        // PATTERN DETECTION: Check for over-exploration (4+ exploration tools with no action)
        // ONLY trigger for create/debug/refactor tasks - NOT for explore tasks
        const taskType = this.stateMachine.context.intentType;
        const isExplorationTask = taskType === 'explore' || taskType === 'default';
        
        const explorationTools = EXPLORATION_TOOLS;
        const realActionTools = ACTION_TOOLS;
        
        const explorationCount = this._toolCallHistory.filter(tc => explorationTools.includes(tc.toolName)).length;
        const realActionCount = this._toolCallHistory.filter(tc => realActionTools.includes(tc.toolName)).length;
        // run_build always mutates; run_terminal only counts as action when the
        // command mutates (read-only terminal calls are exploration, not action).
        const terminalActionCount = this._toolCallHistory.filter(tc => {
          if (tc.toolName === 'run_build') return true;
          if (tc.toolName === 'run_terminal') return !isExplorationToolCall('run_terminal', tc.args);
          return false;
        }).length;
        const totalActionCount = realActionCount + terminalActionCount;
        
        // Force action mode for non-exploration tasks at 4, for exploration tasks at 15
        const explorationForceThreshold = isExplorationTask ? 15 : 4;
        if (explorationCount >= explorationForceThreshold && totalActionCount === 0) {
          this.log(`Pattern detected: ${explorationCount} exploration calls with no action (task=${taskType}, threshold=${explorationForceThreshold}) - forcing action mode`);
          this._autoNudge = `⚠️ STOP exploring. You've called ${explorationCount} exploration tools without taking any action. You have enough information. Either:
1. Run a command (run_terminal, run_build)
2. Apply edits (apply_edits, write_file)
3. Provide a final answer

Do NOT search, list, or read any more files. RESPOND NOW.`;
          this._consecutiveToolCallsWithoutResponse = 0;
          // Latch action-only mode so the next getTools() call offers
          // write/execute tools instead of read-only exploration tools.
          // This unblocks the COMPLETE dead-end: the model is told to act
          // AND handed the tools to act with. Applies to both exploration
          // and non-exploration tasks.
          this._setForceActionMode(true);
        } else if (isExplorationTask && explorationCount >= 10 && totalActionCount === 0) {
          // Warn exploration tasks at 10+ calls and force action mode
          // so further exploration calls are blocked/redirected.
          this.log(`Exploration task (${taskType}) - ${explorationCount} exploration calls, forcing action mode`);
          this._autoNudge = `⚠️ You've explored ${explorationCount} times without taking action. You have enough information.\n\nSTOP exploring. Do NOT call list_directory, read_file, search_files, or get_file_context again.\n\nEither take action (apply_edits, write_file, run_terminal, run_build) or provide a FINAL ANSWER summarizing your findings.`;
          this._setForceActionMode(true);
        } else if (isExplorationTask) {
          this.log(`Exploration task detected (${taskType}) - allowing exploration (count=${explorationCount})`);
          // If only exploration tools were called and no real actions, move to REASONING so the model can decide next steps.
          if (isExplorationTask && totalActionCount === 0) {
            this.stateMachine.dispatch(AgentEvent.REASONING);
          }
        } else if (realActionCount > 0 && this._forceActionMode) {
          this.log(`Force action mode: REAL action tool detected (${realActionTools.join('/')}) - resetting`);
          this._setForceActionMode(false);
        } else if (terminalActionCount > 0 && this._forceActionMode && explorationCount > 4) {
          this.log(`Terminal action detected but exploration continues (${explorationCount} explorations) - keeping force action mode`);
          this._autoNudge = `⚠️ You are using run_terminal to READ files instead of taking ACTION. This is still exploration.

You MUST use one of these to make ACTUAL changes:
- apply_edits: Edit existing code
- write_file: Create/overwrite files  
- git_commit: Save completed changes

Reading files via terminal (run_terminal) does NOT count as action.`;
        }
      }

      // OPTIMIZATION #3: Conditional auto-nudges (only when stalling)
      // Track consecutive exploration calls to detect stalling
      // For exploration-type tasks, use a higher threshold (15) to allow more exploration
      // while still preventing infinite loops and rate limiting.
      const currentTaskType = this.stateMachine.context.intentType;
      const isExplorationTask = currentTaskType === 'explore' || currentTaskType === 'default';
      // Explore tasks get a higher limit and nudges toward completion (not action).
      // Action tasks get a lower limit and nudges toward taking action.
      const explorationHardLimit = isExplorationTask ? 200 : 50;
      const explorationNudgeThreshold = isExplorationTask ? 100 : 25;
      // Use the EXPLORATION_TOOLS constant from AgentStateMachine as the single
      // source of truth. Git read-only tools (git_status, git_diff, git_log,
      // git_branch) are also exploration — they read state without mutating.
      // run_terminal is included because the model uses it for exploration
      // (echo, dir, cat, type) — without it, run_terminal calls are invisible
      // to the exploration counter, allowing infinite terminal stalling.
      const currentCallIsAllExploration = currentIterationToolCalls.length > 0 &&
        currentIterationToolCalls.every(tc => isExplorationToolCall(tc.toolName, tc.args));
      const currentCallHasMutation = currentIterationToolCalls.length > 0 &&
        currentIterationToolCalls.some(tc => !isExplorationToolCall(tc.toolName, tc.args));

      if (currentCallHasMutation) {
        // Real progress: clear the counter AND release the action-only latch.
        this._consecutiveExplorations = 0;
        if (this._forceActionMode) {
          this._setForceActionMode(false);
          this.log('Mutation detected - clearing action-only mode latch');
        }
      } else if (currentCallIsAllExploration) {
        this._consecutiveExplorations++;
        this.log(`Consecutive exploration #${this._consecutiveExplorations} (task=${currentTaskType}, limit=${explorationHardLimit})`);
      } else {
        this._consecutiveExplorations = 0;
      }

      // CRITICAL: enforce exploration hard limit (higher for exploration tasks)
      if (this._consecutiveExplorations >= explorationHardLimit) {
        if (isExplorationTask) {
          // Explore tasks: nudge toward completion, do NOT force action mode.
          // The model was asked to explore — it should summarize findings, not write files.
          const completionNudge = `You've made ${this._consecutiveExplorations} consecutive exploration calls. You have gathered enough information.\n\nProvide a FINAL ANSWER summarizing your findings. Do NOT make more exploration calls.`;
          messages.push({ role: 'user', content: completionNudge, _isNudge: true });
          this.log(`Exploration limit reached (${this._consecutiveExplorations}) — nudging toward completion (explore task)`);
        } else {
          // Action tasks: force action mode as before.
          const hardStopMessage = `❌ CRITICAL: You've made ${this._consecutiveExplorations} consecutive exploration calls without taking action.
        
This violates the exploration limit. You MUST take action NOW.

STOP all exploration. Do NOT read, list, or search any more files.

IMMEDIATELY use one of these:
- apply_edits or write_file to make code changes
- run_terminal or run_build to execute commands
- git_commit to save changes
- Provide final answer if task is complete

Do NOT continue exploring. ACTION REQUIRED NOW.`;
        
          messages.push({ role: 'user', content: hardStopMessage, _isNudge: true });
          this._setForceActionMode(true);
          this.log(`HARD STOP: ${this._consecutiveExplorations} consecutive explorations - forcing action mode`, 'error');
        }
      }
      // Strong nudge: at 4 for action tasks, at explorationNudgeThreshold-2 for exploration tasks
      else if (this._consecutiveExplorations >= Math.max(4, explorationNudgeThreshold - 2)) {
        if (isExplorationTask) {
          messages.push({
            role: 'user',
            content: `You've made ${this._consecutiveExplorations} exploration calls. Consider wrapping up: provide a summary of your findings or take action if you have enough context.`,
            _isNudge: true
          });
        } else {
          const strongNudge = `⚠️ WARNING: ${this._consecutiveExplorations} consecutive exploration calls. You're stalling.
        
STOP exploring. You have enough information. Take ACTION now:
- apply_edits, write_file (code changes)
- run_terminal, run_build (execute commands)
- git_commit (save changes)
- Or provide a FINAL ANSWER summarizing what you've learned

Do NOT read, list, or search any more files.`;
        
          messages.push({ role: 'user', content: strongNudge, _isNudge: true });
        }
        this.log(`Strong nudge added after ${this._consecutiveExplorations} consecutive explorations`);
      }
      // Gentle nudge: at 3 for action tasks, at explorationNudgeThreshold-4 for exploration tasks
      else if (this._consecutiveExplorations >= Math.max(3, explorationNudgeThreshold - 4)) {
        messages.push({ 
          role: 'user', 
          content: 'You have explored enough. Take ACTION now or provide a FINAL ANSWER: use apply_edits, write_file, run_build, or run_terminal.', 
          _isNudge: true 
        });
        this.log(`Auto-nudge added after ${this._consecutiveExplorations} consecutive explorations`);
      } else {
        this.log(`Skipping auto-nudge (exploration count: ${this._consecutiveExplorations}, task=${taskType})`);
      }

      // Force action mode nudge (always added when in action-only mode)
      if (this._forceActionMode) {
        const actionOnlyNudge = `⚠️ ACTION-ONLY MODE ACTIVE: You MUST use one of these tools:
- apply_edits: Edit code
- write_file: Create/overwrite files
- run_terminal: Execute commands (build, run, git)
- run_build: Compile project
- git_commit: Save changes

❌ BLOCKED: search_files, read_file, list_directory, get_file_context

You have enough information. STOP exploring and TAKE ACTION now.`;
        
        messages.push({ role: 'user', content: actionOnlyNudge, _isNudge: true });
        this.log('Force action mode nudge added - explicit tool restrictions');
      }

      // STATE: VERIFY vs PLANNING - Transition based on tool execution outcome.
      // Any tool failure (error, or read_file on a missing path) routes
      // ACTION → PLANNING so the model replans from the feedback it just got.
      // Only a clean batch proceeds ACTION → VERIFY. (`@anchor:tool-fail-replan`)
      if (hadToolFailure) {
        const preFailState = this.stateMachine.state;
        this.stateMachine.dispatch(AgentEvent.TOOL_FAILED);
        if (this.stateMachine.state !== preFailState) {
          this.logStateTransition(preFailState, this.stateMachine.state, AgentEvent.TOOL_FAILED, 'Tool failure → replan (EXECUTE→PLAN)');
        }
      } else {
        // STATE: VERIFY - Transition and check results
        const batchHadMutation = currentIterationToolCalls.some(tc => !isExplorationToolCall(tc.toolName, tc.args));
        this.stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: batchHadMutation });

        // ZERO-MUTATION HARD STOP: break REASONING→ACTION→CONSTRAINTS→REASONING
        // infinite loops where every tool batch is read-only/exploration with
        // zero file mutations. After N consecutive non-mutation iterations,
        // synthesize a final answer from gathered evidence and COMPLETE.
        // 
        // IMPORTANT: Skip this check in EXPLORING state — exploration tools
        // are EXPECTED there. The StateMachine tracks explorationTurns with
        // MAX_EXPLORATION_TURNS = 8 budget and handles completion via its
        // own guarded transition.
        const currentState = this.stateMachine.state;
        if (currentState !== AgentState.EXPLORING && !batchHadMutation && currentIterationToolCalls.length > 0) {
          this._consecutiveNonMutationIterations++;
          this.log(`Zero-mutation iteration ${this._consecutiveNonMutationIterations}/${AgentBridge.MAX_NON_MUTATION_ITERATIONS} (state: ${currentState})`);
          if (this._consecutiveNonMutationIterations >= AgentBridge.MAX_NON_MUTATION_ITERATIONS) {
            this.log(`Zero-mutation hard stop: ${this._consecutiveNonMutationIterations} consecutive non-mutation iterations - forcing COMPLETE`, 'warn');
            const preCompleteState = this.stateMachine.state;
            this.stateMachine.dispatch(AgentEvent.MAX_ITERATIONS);
            this.logStateTransition(preCompleteState, this.stateMachine.state, AgentEvent.MAX_ITERATIONS, 'zero-mutation hard stop');
            const summary = this._synthesizeExplorationSummary();
            if (options.streaming) {
              if (!textAlreadyStreamed) {
                for (const textChunk of textBuffer) {
                  yield { type: 'text', text: textChunk, timestamp: Date.now() };
                }
              }
              yield { type: 'text', text: `\n\n---\n\n**Task complete (zero-mutation hard stop).** ${summary}`, timestamp: Date.now() };
              yield { type: 'done', outcome: 'success', timestamp: Date.now(), iterations: iteration };
            }
            return;
          }
        } else if (batchHadMutation) {
          this._consecutiveNonMutationIterations = 0;
        }
        // Reset zero-mutation counter when entering EXPLORING state
        // (exploration is intentional there, tracked by StateMachine's explorationTurns)
        if (currentState === AgentState.EXPLORING) {
          this._consecutiveNonMutationIterations = 0;
        }
      }

      // If a completion nudge was sent and the model responded with text‑only, force it to be treated as a final answer.
      if (this._forceCompleteOnNextText && currentIterationToolCalls.length === 0) {
        this._forceCompleteOnNextText = false;
        this.stateMachine.dispatch(AgentEvent.TEXT_ONLY);
      }

      if (options.streaming) {
        // Emit token usage after each LLM response, even when tool calls follow
        if (this._lastTokenUsage) {
          yield { type: 'token_usage', tokenUsage: this._lastTokenUsage, timestamp: Date.now() };
        }
        yield { type: 'iteration_complete', iteration, timestamp: Date.now() };
      }
    }
  }

  /**
   * Normalize search pattern by removing regex special characters and converting to lowercase
   * Used for detecting similar search patterns (e.g., "ZoomToolsUI" vs "ZoomToolsUI|UnifiedEditor")
   */
  private normalizeSearchPattern(pattern: string): string {
    return this.searchPatternCache.normalizeSearchPattern(pattern);
  }

  private findSimilarSearch(currentPattern: string): string | null {
    return this.searchPatternCache.findSimilarSearch(currentPattern);
  }

  private recordSearchPattern(pattern: string): void {
    this.searchPatternCache.recordSearchPattern(pattern);
  }

  /**
   * Estimate token count for messages using actual LLM-reported prompt tokens
   * as a baseline, plus a delta estimate for new content since the last call.
   * Falls back to conservative character counting when no baseline exists.
   */
  private estimateTokens(messages: LLMMessage[]): number {
    return this.llmAdapter.estimateTokens(messages);
  }

  private async summarizeConversation(messages: LLMMessage[]): Promise<string> {
    return this.llmAdapter.summarizeConversation(messages);
  }

  private async trimMessagesToBudget(messages: LLMMessage[], maxTokenPercentage: number = 0.8): Promise<LLMMessage[]> {
    return this.llmAdapter.trimMessagesToBudget(this.config.model.contextLength, messages, maxTokenPercentage);
  }

  /**
   * Get the project context block (from AGENTS.md / .i2vision/goal.md), cached for the session.
   * Returns undefined if no project context files exist.
   */
  private getProjectContext(): string | undefined {
    if (this._projectContextBlock === undefined) {
      this._projectContextBlock = getProjectContextBlock(this.workspaceRoot) || '';
    }
    return this._projectContextBlock || undefined;
  }

  /**
   * Watch the project-context files (AGENTS.md / agents.md / .i2vision/goal.md).
   * When any of them is created, changed, or deleted mid-session, bust the
   * cached project-context block so the next LLM call reads fresh content.
   */
  private registerProjectContextWatcher(): void {
    const pattern = new vscode.RelativePattern(
      vscode.Uri.file(this.workspaceRoot),
      '{AGENTS.md,agents.md,Agents.md,.i2vision/goal.md}',
    );
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const invalidate = (uri: vscode.Uri) => {
      this._projectContextBlock = undefined;
      this.log('Project context invalidated (' + uri.fsPath + '); will reload on next turn');
    };
    watcher.onDidChange(invalidate);
    watcher.onDidCreate(invalidate);
    watcher.onDidDelete(invalidate);
    this.disposables.push(watcher);
  }

  /**
   * Rate-limit profile of the provider this bridge talks to
   * (`rateLimit[<provider>]`), falling back to the defaults.
   */
  private getRateLimitSettings() {
    const settings = this.settingsManager?.getSettings();
    const id = this.config?.model?.provider;

    // Read from per-provider rateLimiting config (primary location)
    let rl: any = {};
    if (id && settings?.providers && (settings.providers as any)[id]) {
      rl = (settings.providers as any)[id].rateLimiting || {};
    }

    // Fallback to legacy top-level rateLimit[providerId] if present
    if (!rl.delayMs && settings?.rateLimit) {
      const legacyRl = (settings.rateLimit as any)[id || ''];
      if (legacyRl) {
        rl = { ...legacyRl, ...rl };
      }
    }

    return {
      delayMs: rl.delayMs ?? 3000,
      maxCallsBeforePause: rl.maxCallsBeforePause ?? 10,
      pauseMs: rl.pauseMs ?? 10000,
      maxRetries: rl.maxRetries ?? 2,
      backoffStep: rl.backoffStep ?? 0.5,
      maxBackoff: rl.maxBackoff ?? 3.0
    };
  }

  /**
   * Fallback tool-call parser — extracts tool calls from LLM text responses when
   * the provider returns no native tool_calls. Used by both streaming and non-streaming
   * paths. Tries multiple formats in order: tool_call: JSON, embedded JSON, Calling:,
   * DSML <invoke>, DSML <Tool>.
   * Returns parsed tool calls; modifies nothing.
   */
  /** A4: Remove DSML/XML tool-call wrapper tokens so they never reach the JSON parser. */
  private stripDSMLTokens(text: string): string {
    if (!text) return text;
    let out = text;
    out = out.replace(/<[|｜]{1,2}DSML[|｜]{1,2}[^>]*>/gi, '');
    out = out.replace(/<\/?DSML\b[^>]*>/gi, '');
    out = out.replace(/<\/?(?:invoke|parameter|calls|Tool)\b[^>]*>/gi, '');
    // Claude-style <tool_call> tags are not DSML, but they wrap the same
    // text-channel JSON. Strip the tags so the brace/prefix extractors see the
    // bare payload (the tag itself carries no tool identity here). (`@anchor:tag-tool-call`)
    out = out.replace(/<\/?\s*tool_call\s*>?/gi, '');
    return out;
  }

  /**
   * @anchor:tool-call-repair Normalise the near-miss tool-call shape the model
   * occasionally emits in the text channel:
   *   {"name":"search_files":{...}}     <-- missing "arguments" key, invalid JSON
   * into the canonical shape the downstream parser understands:
   *   {"name":"search_files","arguments":{...}}
   * Without this, brace-balancing skips the block (it requires both
   * "name" and "arguments") and the turn ends as TEXT_ONLY with 0 tools.
   */
  private repairNameColonBraceShape(text: string): string {
    if (!text) return text;
    if (!/"(?:name|tool)"\s*:\s*"[^"]+"\s*:\s*\{/.test(text)) return text;
    const repaired = text.replace(
      /("(?:name|tool)"\s*:\s*"[^"]+")\s*:\s*(\{)/g,
      '$1,"arguments":$2'
    );
    if (repaired !== text) {
      this.log('[TOOL-CALL-REPAIR] name:brace shape normalised to name+arguments');
    }
    return repaired;
  }

  /**
   * A6: Normalise Windows backslash paths inside JSON string values to
   * forward slashes. Models sometimes emit paths like
   *   {"path":"d:\\proj\\file.ts"}  or  {"path":"d:\proj\file.ts"}
   * The latter has invalid JSON escapes (\p, \A, \i) and fails JSON.parse.
   * This runs before the brace-balancer extracts tool-call JSON blocks.
   */
  private normaliseWindowsPaths(text: string): string {
    if (!text || text.indexOf('\\') === -1) return text;
    const BS = String.fromCharCode(92);
    const validEscapes = '"' + BS + '/bfnrtu';
    let out = '';
    let inStr = false;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (!inStr) {
        if (ch === '"') inStr = true;
        out += ch;
        i++;
        continue;
      }
      // Inside a JSON string literal
      if (ch === BS) {
        const next = text[i + 1] || '';
        if (validEscapes.includes(next)) {
          out += ch + next;
          i += 2;
        } else {
          // Lone backslash (e.g. \U, \p, \A) is not a valid JSON escape —
          // double it so the string becomes parseable.
          out += BS + BS;
          i++;
        }
        continue;
      }
      if (ch === '"') {
        inStr = false;
        out += ch;
        i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  private safeParseJson(raw: string, tag: string): any {
    try {
      return JSON.parse(raw);
    } catch {
      // Targeted repair: inside string literals only, escape any single '\\'
      // that is NOT followed by a valid JSON escape char. Does NOT touch ""
      // or apostrophes (unlike the removed replace(/""/g,...) hammer).
      const BS = String.fromCharCode(92);
      const validEscapes = '"' + BS + '/bfnrtu';
      let repaired = '';
      let inStr = false;
      let i = 0;
      while (i < raw.length) {
        const ch = raw[i];
        if (!inStr) {
          if (ch === '"') inStr = true;
          repaired += ch;
          i++;
          continue;
        }
        if (ch === '"') { inStr = false; repaired += ch; i++; continue; }
        if (ch === BS) {
          const next = raw[i + 1] || '';
          if (validEscapes.includes(next)) {
            repaired += ch + next;
            i += 2;
          } else {
            repaired += BS + BS;
            i++;
          }
          continue;
        }
        repaired += ch;
        i++;
      }
      try {
        const obj = JSON.parse(repaired);
        this.log(tag + '.repaired: invalid JSON escapes fixed');
        return obj;
      } catch (e2: any) {
        const excerpt = raw.length > 200 ? raw.slice(0, 200) + '...' : raw;
        this.log(tag + '.failed: ' + (e2 && e2.message ? e2.message : e2) + ' | ' + excerpt);
        return null;
      }
    }
  }

  /**
   * Strategy 0: harvest tool calls from DSML / Claude-style XML invokes.
   * MUST run before stripDSMLTokens(): the sanitizer erases the opening tag
   * (including the name attribute), destroying tool identity.
   */
  private parseDSMLToolCalls(text: string, iteration: number): LLMToolCall[] {
    if (!text) return [];
    if (!/<\s*[|｜]*DSML[|｜]*\s*invoke\b/i.test(text)) return [];
    const calls: LLMToolCall[] = [];
    const blockRe = /<\s*[|｜]*DSML[|｜]*\s*invoke\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\s*\/\s*[|｜]*DSML[|｜]*\s*invoke\s*>/gi;
    let m: RegExpExecArray | null;
    let idx = 0;
    while ((m = blockRe.exec(text)) !== null) {
      const name = (m[1] || '').trim();
      const body = m[2] || '';
      if (!name) continue;
      const args: Record<string, any> = {};
      const paramRe = /<\s*[|｜]*DSML[|｜]*\s*parameter\s+name\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]*DSML[|｜]*\s*parameter\s*>/gi;
      let pm: RegExpExecArray | null;
      while ((pm = paramRe.exec(body)) !== null) {
        const key = (pm[1] || '').trim();
        const attrs = pm[2] || '';
        const raw = pm[3] || '';
        if (!key) continue;
        if (/string\s*=\s*["']false["']/i.test(attrs)) {
          try { args[key] = JSON.parse(raw); continue; } catch { /* string */ }
        }
        args[key] = raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      }
      // Some tool-call shapes wrap the payload in a single `arguments`/
      // `args`/`input` param (Claude-style), either as an object or as a JSON
      // string. Unwrap so tool executors see top-level fields (path, pattern,
      // command, etc.).
      calls.push({ id: `dsml_${iteration}_${idx++}`, name, arguments: AgentBridge.normalizeToolArguments(args) });
    }
    return calls;
  }

  /**
   * Coerce tool-call arguments into a plain object.
   *
   * Different providers/parsers hand over different shapes: an object, a JSON
   * string, or an object still wrapped in a single `arguments`/`args`/`input`
   * key whose value is itself a JSON string (double-encoded). Tool handlers
   * read top-level fields (`path`, `pattern`, `command`), so a wrapper string
   * turns into `undefined` params — e.g. `list_directory` failing with
   * `The "path" argument must be of type string. Received undefined`.
   * (`@anchor:tool-argument-normalization`)
   */
  static normalizeToolArguments(raw: unknown): Record<string, any> {
    const WRAPPER_KEYS = ['arguments', 'args', 'input'];
    let args: any = raw;
    // Unwrap layers: a JSON string, or an object holding exactly one wrapper key.
    for (let depth = 0; depth < 4; depth++) {
      if (typeof args === 'string') {
        const text = args.trim();
        if (!text.startsWith('{') && !text.startsWith('[')) break;
        try {
          args = JSON.parse(text);
          continue;
        } catch {
          break;
        }
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) break;
      const keys = Object.keys(args);
      const wrapper = keys.find(k => WRAPPER_KEYS.includes(k));
      if (!wrapper) break;
      const inner = (args as any)[wrapper];
      if (keys.length !== 1) break; // `arguments` is a real tool param here.
      if (typeof inner !== 'string' && (typeof inner !== 'object' || inner === null)) break;
      args = inner;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
    // @task:T33 — Normalize common argument-name aliases models hallucinate
    // (e.g. "dir" instead of "path" for list_directory, "file" instead of "path"
    // for read_file/write_file). Only alias when the canonical key is absent.
    const ALIASES: Record<string, string> = {
      dir: 'path',
      file: 'path',
      file_path: 'path',
      filepath: 'path',
      contents: 'content',
      text: 'content',
      cmd: 'command',
    };
    const normalized: Record<string, any> = {};
    for (const [key, value] of Object.entries(args)) {
      const canonical = ALIASES[key] ?? key;
      if (!(canonical in normalized)) {
        normalized[canonical] = value;
      }
    }
    // Nested apply_edits edits[] aliases (old_string/new_string, incl. the
    // hybrid {new_string, replace-as-old}) -> {search, replace},
    // so toolGuard/dispatch see the canonical shape. (`@anchor:edit-alias-normalization`)
    return canonicalizeApplyEditsArgs(normalized);
  }

  static normalizeToolName(name: string): string {
    // @task:T33 — Normalize common tool-name abbreviations models hallucinate
    // (e.g. "list_dir" instead of "list_directory", "ls" instead of
    // "list_directory"). Returns the input unchanged if no alias matches.
    const ALIASES: Record<string, string> = {
      list_dir: 'list_directory',
      ls: 'list_directory',
      read: 'read_file',
      write: 'write_file',
      search: 'search_files',
      grep: 'search_files',
      terminal: 'run_terminal',
      shell: 'run_terminal',
      exec: 'run_terminal',
      build: 'run_build',
      compile: 'run_build',
      commit: 'git_commit',
      status: 'git_status',
      diff: 'git_diff',
      log: 'git_log',
      branch: 'git_branch',
      revert: 'revert_file',
      snapshot: 'list_snapshots',
      kill: 'kill_terminal',
    };
    // Recover the real tool token from a mangled name that swallowed JSON,
    // quotes or newlines (observed: `read_file"path":"x"}`). The leading
    // identifier is the tool; the trailing junk is the argument object, which
    // the prefix extractor recovers. (`@anchor:tool-name-sanitize`)
    let n = (name ?? '').trim();
    const lead = n.match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
    if (lead && lead[0] !== n) {
      n = lead[0];
    }
    return ALIASES[n] ?? n;
  }

  /**
   * Return the balanced `{...}` substring starting at `openIdx` (which must be
   * '{'), honouring JSON string/escape state, or undefined when unbalanced.
   * (`@anchor:balanced-braces`)
   */
  private sliceBalancedBraces(text: string, openIdx: number): string | undefined {
    if (openIdx < 0 || openIdx >= text.length || text[openIdx] !== '{') return undefined;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let k = openIdx; k < text.length; k++) {
      const ch = text[k];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return text.slice(openIdx, k + 1);
      }
    }
    return undefined;
  }

  /**
   * Append the closing brace(s) a truncated JSON object is missing. Scans
   * outside string literals so braces inside values do not skew the count.
   * Returns the input unchanged when it is already balanced (or has too many
   * closes). (`@anchor:append-missing-braces`)
   */
  private appendMissingBraces(text: string): string {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let k = 0; k < text.length; k++) {
      const ch = text[k];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    return depth > 0 ? text + '}'.repeat(depth) : text;
  }

  /**
   * Insert a `null` value for an object key that has none. Atria-Dawn emits
   * `"recursive":}` (the boolean value is dropped), which is invalid JSON.
   * The `(?=[},])` lookahead only fills a key immediately followed by a
   * close brace or separator, so real values are untouched.
   * (`@anchor:repair-missing-values`)
   */
  private repairMissingValues(text: string): string {
    return text.replace(/("(?:[^"\\]|\\.)*")\s*:\s*(?=[},])/g, '$1:null');
  }

  private parseToolCallsFromText(responseText: string, iteration: number): LLMToolCall[] {
    // Strategy 0: DSML invokes BEFORE sanitization. stripDSMLTokens() below
    // erases the opening tag including its name attribute, so tool identity
    // would be lost. Harvest first, sanitize second.
    const dsmlCalls = this.parseDSMLToolCalls(responseText, iteration);
    if (dsmlCalls.length > 0) {
      this.log('[DSML] parsed ' + dsmlCalls.length + ' tool call(s): ' + dsmlCalls.map(c => c.name).join(', '));
      return dsmlCalls;
    }
    // A4: strip DSML/XML tool-call tokens BEFORE parsing.
    responseText = this.stripDSMLTokens(responseText);
    // T5-repair: normalise malformed {"name":"X":{...}} shape so brace-balancer can extract it.
    responseText = this.repairNameColonBraceShape(responseText);
    // A6: normalise Windows paths in JSON string values to forward slashes.
    // Some models emit paths like C:\Users\... which have invalid JSON escapes
    // (\U, \A, etc.). This normalises them so safeParseJson can succeed.
    responseText = this.normaliseWindowsPaths(responseText);
    const toolCalls: LLMToolCall[] = [];

    // Strategy 1: tool_call: JSON format
    if (responseText.includes('tool_call:')) {
      const toolCallPattern = /tool_call:\s*({[\s\S]*?})(?=\n|$|tool_call:)/g;
      let match;
      let parseIndex = 0;
      while ((match = toolCallPattern.exec(responseText)) !== null) {
        try {
          // FIX-A: no hand-rolled repair — it corrupted valid "" and apostrophes.
          const jsonStr = match[1];
          const toolCallObj = this.safeParseJson(jsonStr, 'Strategy1');
          if (toolCallObj && toolCallObj.tool) {
            toolCalls.push({ id: `call_${iteration}_${parseIndex}`, name: toolCallObj.tool, arguments: AgentBridge.normalizeToolArguments(toolCallObj.arguments ?? toolCallObj.args ?? {}) });
            parseIndex++;
          }
        } catch (e: any) {
          this.log(`Strategy1 tool_call parse failed: ${e?.message ?? e}`);
        }
      }
    }

    // Strategy 2: Embedded JSON {"name":"...","arguments":{...}}
    // Runs unconditionally when a name+arguments payload is present: Strategy 1
    // (tool_call:) may have found the flat call but missed a nested one, so the
    // balancer must still get a pass. Duplicates are collapsed in post-processing.
    if (toolCalls.length === 0 || (responseText.includes('"name"') && responseText.includes('"arguments"'))) {
      // Simple regex for flat JSON (quick)
      const simpleJsonPattern = /(?!)/g; // DISABLED: [^}]* cannot cross '}' inside string args (apply_edits code) — truncated JSON caused false "unterminated string" loops. Brace-balancer below is authoritative.
      let match;
      while ((match = simpleJsonPattern.exec(responseText)) !== null) {
        try {
          const toolCallObj = this.safeParseJson(match[0], 'Strategy2-flat');
          if (toolCallObj && toolCallObj.name && typeof toolCallObj.name === 'string') {
            toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name: toolCallObj.name, arguments: AgentBridge.normalizeToolArguments(toolCallObj.arguments ?? toolCallObj.args ?? {}) });
          }
        } catch (e: any) {
          this.log(`Strategy2 flat-regex parse failed: ${e?.message ?? e}`);
        }
      }

      // Brace-balancing for nested JSON (handles complex arguments)
      if (responseText.includes('"name"') && responseText.includes('"arguments"')) {
        // Scan the WHOLE text (not line-by-line) so calls embedded mid-line are
        // found, and collect EVERY top-level balanced {...} instead of stopping
        // at the first one. String/escape state is tracked so braces inside JSON
        // string values do not confuse the depth counter.
        let depth = 0;
        let start = -1;
        let inStr = false;
        let esc = false;
        for (let k = 0; k < responseText.length; k++) {
          const ch = responseText[k];
          if (inStr) {
            if (esc) {
              esc = false;
            } else if (ch === '\\') {
              esc = true;
            } else if (ch === '"') {
              inStr = false;
            }
            continue;
          }
          if (ch === '"') {
            inStr = true;
            continue;
          }
          if (ch === '{') {
            if (depth === 0) start = k;
            depth++;
          } else if (ch === '}' && depth > 0) {
            depth--;
            if (depth === 0 && start >= 0) {
              const jsonStr = responseText.slice(start, k + 1);
              if (jsonStr.includes('"name"') && jsonStr.includes('"arguments"')) {
                try {
                  const toolCallObj = this.safeParseJson(jsonStr, 'Strategy2-balanced');
                  if (toolCallObj && toolCallObj.name && typeof toolCallObj.name === 'string') {
                    toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name: toolCallObj.name, arguments: AgentBridge.normalizeToolArguments(toolCallObj.arguments ?? toolCallObj.args ?? {}) });
                    this.log(`Extracted tool call via brace-balancing: ${toolCallObj.name}`);
                  }
                } catch (e: any) {
                  this.log(`Failed to parse balanced JSON: ${e?.message ?? e}`);
                }
              }
              start = -1;
            }
          }
        }
      }
    }

    // Strategy 2b: tool-call-prefix — `toolname{...}` with NO "name"/"arguments"
    // wrapper. The model (Atria-Dawn) writes the tool name then the argument
    // object directly, e.g. `read_file{"path":"src/main.ts"}`. The brace-balancer
    // above skips these (it requires "name" and "arguments"), so recover them
    // here. Runs only when nothing else matched, and ignores JSON that is a
    // real name/arguments payload (handled above) to avoid double calls.
    // (`@anchor:tool-call-prefix`)
    if (toolCalls.length === 0) {
      const prefixRe = /([a-zA-Z_][a-zA-Z0-9_]*)\s*(\{)/g;
      let pm: RegExpExecArray | null;
      while ((pm = prefixRe.exec(responseText)) !== null) {
        const name = pm[1];
        const braceStart = pm.index + pm[0].length - 1;
        const jsonStr = this.sliceBalancedBraces(responseText, braceStart);
        if (!jsonStr) continue;
        if (jsonStr.includes('"name"') && jsonStr.includes('"arguments"')) continue;
        const args = this.safeParseJson(jsonStr, 'Strategy2b-prefix');
        if (args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length > 0) {
          toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name, arguments: AgentBridge.normalizeToolArguments(args) });
          this.log(`Extracted tool call via prefix: ${name}(${Object.keys(args).join(',')})`);
        }
      }
    }

    // Strategy 2c: incomplete-JSON repair — the model emitted
    // {"name":...,"arguments":{...} but the stream cut off before the closing
    // brace(s). The brace-balancer above needs a balanced object, so it skips
    // this. If name+arguments are present but nothing parsed, append the missing
    // closing braces and retry a direct parse. (`@anchor:tool-call-brace-repair`)
    if (toolCalls.length === 0 && responseText.includes('"name"') && responseText.includes('"arguments"')) {
      const firstBrace = responseText.indexOf('{');
      if (firstBrace >= 0) {
        const repaired = this.repairMissingValues(this.appendMissingBraces(responseText.slice(firstBrace)));
        if (repaired !== responseText.slice(firstBrace)) {
          const obj = this.safeParseJson(repaired, 'Strategy2c-brace-repair');
          if (obj && obj.name && typeof obj.name === 'string') {
            toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name: obj.name, arguments: AgentBridge.normalizeToolArguments(obj.arguments ?? obj.args ?? {}) });
            this.log(`Extracted tool call via brace-repair: ${obj.name}`);
          }
        }
      }
    }

    // Strategy 3: "Calling:" format
    if (toolCalls.length === 0) {
      const callingPattern = /Calling:\s*(\w+)\s*\n?\s*```(?:json)?\s*\n?([\s\S]*?)```|Calling:\s*(\w+)\s*\n?\s*(\{[\s\S]*?\})/gi;
      let match;
      while ((match = callingPattern.exec(responseText)) !== null) {
        try {
          const toolName = match[1] || match[3];
          const jsonStr = (match[2] || match[4]).trim();
          const args = this.safeParseJson(jsonStr, 'Strategy3');
          if (toolName) {
            toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name: toolName, arguments: AgentBridge.normalizeToolArguments(args || {}) });
          }
        } catch (e: any) {
          this.log(`Strategy3 Calling: parse failed: ${e?.message ?? e}`);
        }
      }
    }

    // Strategy 4: DSML <invoke> format (DeepSeek native XML function-calling)
    if (toolCalls.length === 0) {
      const dsmlPattern = /<\｜\｜DSML\｜\｜\s*invoke\s+name="([^"]+)">([\s\S]*?)<\/\｜\｜DSML\｜\｜\s*invoke>/g;
      let match;
      while ((match = dsmlPattern.exec(responseText)) !== null) {
        try {
          const toolName = match[1];
          const paramBlock = match[2];
          let args: Record<string, any> = {};
          const paramPattern = /<\｜\｜DSML\｜\｜\s*parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/\｜\｜DSML\｜\｜\s*parameter>/g;
          let pMatch;
          while ((pMatch = paramPattern.exec(paramBlock)) !== null) {
            const pName = pMatch[1];
            const pValue = pMatch[2].trim();
            if (pValue === 'true') args[pName] = true;
            else if (pValue === 'false') args[pName] = false;
            else if (/^-?\d+$/.test(pValue)) args[pName] = parseInt(pValue, 10);
            else args[pName] = pValue;
          }
          toolCalls.push({ id: `call_${iteration}_${toolCalls.length}`, name: toolName, arguments: args });
          this.log(`Parsed DSML tool call: ${toolName}(${JSON.stringify(args)})`);
        } catch (e: any) {}
      }
    }

    // Strategy 5: DSML <Tool> format
    if (toolCalls.length === 0) {
      const toolPattern = /<\｜\｜DSML\｜\｜\s*\d*>\s*<Tool>(\w+)\s*>([\s\S]*?)(?:<\/Tool>|$)/gi;
      let tMatch;
      while ((tMatch = toolPattern.exec(responseText)) !== null) {
        try {
          const toolName = tMatch[1].trim();
          const paramBlock = tMatch[2] || '';
          const args: any = {};
          const paramPattern = /<parameter\s+name__?\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)(?:<|$)/g;
          let pMatch;
          while ((pMatch = paramPattern.exec(paramBlock)) !== null) {
            const key = pMatch[1].trim();
            const value = (pMatch[2] || '').trim();
            if (key && value) {
              args[key] = value;
            }
          }
          if (Object.keys(args).length > 0 || ['git_status', 'git_diff', 'list_directory'].includes(toolName)) {
            toolCalls.push({
              id: `call_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
              name: toolName,
              arguments: args
            });
            this.log(`Parsed DSML <Tool> format: ${toolName}(${JSON.stringify(args)})`);
          }
        } catch (e: any) {}
      }
    }

    // Strategy 6: XML-style <tool_name>param="value"</tool_name> format
    // Model-preferred format: tool name as tag, params as key="value" lines
    if (toolCalls.length === 0) {
      const xmlPattern = /<([a-zA-Z_][a-zA-Z0-9_]*)>([\s\S]*?)<\/\1>/g;
      let xmlMatch: RegExpExecArray | null;
      while ((xmlMatch = xmlPattern.exec(responseText)) !== null) {
        try {
          const toolName = xmlMatch[1];
          const paramBlock = xmlMatch[2];
          const args: Record<string, any> = {};
          const paramPattern = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"([^"]*)"/g;
          let pMatch: RegExpExecArray | null;
          while ((pMatch = paramPattern.exec(paramBlock)) !== null) {
            const key = pMatch[1];
            const value = pMatch[2];
            args[key] = value;
          }
          if (Object.keys(args).length > 0 || ['list_directory', 'git_status', 'git_diff'].includes(toolName)) {
            toolCalls.push({
              id: `call_${iteration}_${toolCalls.length}`,
              name: toolName,
              arguments: AgentBridge.normalizeToolArguments(args)
            });
            this.log(`Extracted tool call via XML format: ${toolName}(${JSON.stringify(args)})`);
          }
        } catch (e: any) {
          this.log(`Strategy6 XML parse failed: ${e?.message ?? e}`);
        }
      }
    }

    // Strategy 7: GLM-style XML format - `<tool_name><arg_key>KEY</arg_key><arg_value>VALUE</arg_value></tool_name>`
    // The model emits plain-text XML tool calls with arg_key/arg_value pairs instead of JSON.
    if (toolCalls.length === 0) {
      const glmPattern = /<([a-zA-Z_][a-zA-Z0-9_]*)>([\s\S]*?)<\/\1>/g;
      let glmMatch: RegExpExecArray | null;
      while ((glmMatch = glmPattern.exec(responseText)) !== null) {
        try {
          const toolName = glmMatch[1];
          const inner = glmMatch[2];
          // Parse <arg_key>KEY</arg_key><arg_value>VALUE</arg_value> pairs
          const argPattern = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
          const args: Record<string, any> = {};
          let argMatch: RegExpExecArray | null;
          while ((argMatch = argPattern.exec(inner)) !== null) {
            const key = argMatch[1].trim();
            const value = argMatch[2].trim();
            if (key) args[key] = value;
          }
          // Also support <arg key="KEY" value="VALUE" /> self-closing
          if (Object.keys(args).length === 0) {
            const attrPattern = /<arg\s+key\s*=\s*"([^"]*)"\s+value\s*=\s*"([^"]*)"\s*\/?>/g;
            let attrMatch: RegExpExecArray | null;
            while ((attrMatch = attrPattern.exec(inner)) !== null) {
              args[attrMatch[1]] = attrMatch[2];
            }
          }
          if (Object.keys(args).length > 0 || ['list_directory', 'git_status', 'git_diff'].includes(toolName)) {
            toolCalls.push({
              id: `call_glm_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
              name: toolName,
              arguments: AgentBridge.normalizeToolArguments(args),
            });
            this.log(`Extracted tool call via GLM XML format: ${toolName}(${JSON.stringify(args)})`);
          }
        } catch (e: any) {
          this.log(`Strategy7 GLM XML parse failed: ${e?.message ?? e}`);
        }
      }
    }

    // ---- Post-processing: dedupe + argument size guard ----
    // (a) Dedupe by name + serialized arguments. The strategies overlap (flat
    //     regex and brace-balancing can both capture the same call), and the
    //     balancer now runs unconditionally, so identical calls must collapse.
    const seen = new Set<string>();
    const deduped: LLMToolCall[] = [];
    for (const call of toolCalls) {
      call.arguments = AgentBridge.normalizeToolArguments(call.arguments);
      call.name = AgentBridge.normalizeToolName(call.name);
      let key: string;
      try {
        key = call.name + '|' + JSON.stringify(call.arguments ?? {});
      } catch {
        key = call.name + '|' + String(call.arguments);
      }
      if (seen.has(key)) {
        this.log(`Dropped duplicate tool call: ${call.name}`);
        continue;
      }
      seen.add(key);
      deduped.push(call);
    }

    // (b) Argument size guard.
    //     8 KB: warn only. Large write_file / apply_edits payloads are legitimate.
    //     64 KB: drop. At that size it is a mis-parse (e.g. the balancer swallowing
    //     the whole response), and executing it could corrupt files.
    const ARG_WARN_BYTES = 8192;
    const ARG_DROP_BYTES = 65536;
    const sized: LLMToolCall[] = [];
    for (const call of deduped) {
      let size = 0;
      try {
        size = JSON.stringify(call.arguments ?? {}).length;
      } catch {
        size = 0;
      }
      if (size > ARG_DROP_BYTES) {
        this.log(`Dropped tool call ${call.name}: arguments ${size}B exceed ${ARG_DROP_BYTES}B hard limit (likely mis-parse)`);
        continue;
      }
      if (size > ARG_WARN_BYTES) {
        this.log(`Warning: tool call ${call.name} has large arguments (${size}B > ${ARG_WARN_BYTES}B)`);
      }
      sized.push(call);
    }

    return sized;
  }

  /**
   * Flow logic: scan a streaming text buffer for complete bare JSON tool-call
   * objects `{"name":"...","arguments":{...}}` that the model emits as text
   * instead of native function calls. Used by the streaming path so tool JSON
   * never leaks into the UI as streaming text.
   *
   * Returns { textBefore, toolCalls, remaining } when at least one complete
   * tool call is found, else null. Brace-balancing tracks string/escape state
   * so nested JSON in arguments does not confuse the depth counter.
   */
  private extractBareToolCallsFromStreamBuffer(buffer: string): { textBefore: string; toolCalls: LLMToolCall[]; remaining: string } | null {
    const toolCalls: LLMToolCall[] = [];
    let firstStart = -1;
    let lastEnd = 0;
    let foundAny = false;

    let depth = 0;
    let start = -1;
    let inStr = false;
    let esc = false;

    for (let k = 0; k < buffer.length; k++) {
      const ch = buffer[k];
      if (inStr) {
        if (esc) { esc = false; } else if (ch === '\\') { esc = true; } else if (ch === '"') { inStr = false; }
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') {
        if (depth === 0) {
          start = k;
          if (firstStart === -1) firstStart = k;
        }
        depth++;
      } else if (ch === '}' && depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          const jsonStr = buffer.slice(start, k + 1);
          if (jsonStr.includes('"name"') && jsonStr.includes('"arguments"')) {
            try {
              const normalised = this.normaliseWindowsPaths(jsonStr);
              const obj = this.safeParseJson(this.repairMissingValues(normalised), 'bare-stream');
              if (obj && obj.name && typeof obj.name === 'string') {
                toolCalls.push({ id: `call_stream_${toolCalls.length}`, name: obj.name, arguments: AgentBridge.normalizeToolArguments(obj.arguments ?? obj.args ?? {}) });
                lastEnd = k + 1;
                foundAny = true;
              }
            } catch (e) { /* invalid JSON — keep scanning */ }
          }
          start = -1;
        }
      }
    }

    if (!foundAny) return null;

    const textBefore = firstStart >= 0 ? buffer.substring(0, firstStart) : '';
    const remaining = buffer.substring(lastEnd);
    return { textBefore, toolCalls, remaining };
  }

  /**
   * Flow logic: scan a streaming text buffer for YAML `call_list:` tool-call
   * entries the model emits as text instead of native function calls.
   * Format:
   *   call_list:
   *   - name: list_directory
   *   - arguments:
   *       path: "vscode-app"
   *
   * Returns { textBefore, toolCalls, remaining } when at least one complete
   * entry (name + at least one argument) is found, else null. Incomplete
   * entries stay in the buffer for the next chunk.
   */
  private extractYamlToolCallsFromStreamBuffer(buffer: string): { textBefore: string; toolCalls: LLMToolCall[]; remaining: string } | null {
    const callListIdx = buffer.indexOf('call_list');
    if (callListIdx === -1) return null;

    const textBefore = buffer.substring(0, callListIdx);
    const yamlPart = buffer.substring(callListIdx);
    const lines = yamlPart.split('\n');

    const toolCalls: LLMToolCall[] = [];
    let currentName: string | null = null;
    let currentArgs: Record<string, any> = {};
    let inArgs = false;
    let argsIndent = -1;
    let argsStarted = false;
    let committedLines = 0;

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const trimmed = line.trim();
      const indent = line.length - line.trimStart().length;

      const nameMatch = trimmed.match(/^- name:\s*(.+)/);
      if (nameMatch) {
        // Save previous entry if complete (name + at least one argument)
        if (currentName && argsStarted) {
          toolCalls.push({ id: `call_yaml_${toolCalls.length}`, name: currentName, arguments: currentArgs });
          committedLines = li;
        }
        currentName = nameMatch[1].trim().replace(/['"]/g, '');
        currentArgs = {};
        inArgs = false;
        argsStarted = false;
        continue;
      }

      if (trimmed.match(/^- arguments:/)) {
        if (currentName) {
          inArgs = true;
          argsIndent = indent;
        }
        continue;
      }

      if (inArgs && currentName && indent > argsIndent && trimmed) {
        const kvMatch = trimmed.match(/^(\w+):\s*(.*)/);
        if (kvMatch) {
          let val = kvMatch[2].trim();
          const hadQuotes = (val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"));
          if (hadQuotes) val = val.slice(1, -1);
          if (val.length === 0) continue; // incomplete value — keep buffering
          if (val === 'true') currentArgs[kvMatch[1]] = true;
          else if (val === 'false') currentArgs[kvMatch[1]] = false;
          else if (/^-?\d+$/.test(val)) currentArgs[kvMatch[1]] = parseInt(val, 10);
          else if (/^-?\d+\.\d+$/.test(val)) currentArgs[kvMatch[1]] = parseFloat(val);
          else currentArgs[kvMatch[1]] = val;
          argsStarted = true;
        }
        continue;
      }

      if (inArgs && (indent <= argsIndent || !trimmed)) {
        inArgs = false;
      }
    }

    // Save last entry if complete
    if (currentName && argsStarted) {
      toolCalls.push({ id: `call_yaml_${toolCalls.length}`, name: currentName, arguments: currentArgs });
      committedLines = lines.length;
    }

    if (toolCalls.length === 0) return null;

    const remaining = lines.slice(committedLines).join('\n');
    return { textBefore, toolCalls, remaining };
  }

  /**
   * Enforces minimum interval between consecutive LLM calls to prevent proxy rate limiting.
   * Uses rateLimit.delayMs from settings multiplied by a backoff multiplier.
   * Also inserts a longer pause after rateLimit.maxCallsBeforePause consecutive calls.
   * The delay is applied only to models that use the prompt tool channel
   * (functionChannel === 'prompt'), since those models (free-deepseek, 3dllm,
   * inception) emit tool calls as text-JSON and share the proxy-based
   * rate-limit architecture. Native tool-call models (OpenAI, DeepSeek, Atria)
   * are excluded.
   */
  private async enforceLLMCallInterval(): Promise<void> {
    const profile = getProviderProfile(this.config.model.provider);
    const toolingChannel = getToolingChannel(profile, this.config.model.id);
    if (toolingChannel !== 'prompt') return;
    const { delayMs: baseDelayMs, maxCallsBeforePause, pauseMs } = this.getRateLimitSettings();
    const delayMs = Math.round(baseDelayMs * this._rateLimitBackoffMultiplier);

    // Pause after N consecutive LLM calls to let the proxy's rate limit window reset
    if (maxCallsBeforePause > 0 && this._llmCallCount >= maxCallsBeforePause) {
      this.log(`Rate limit pause: ${this._llmCallCount} calls reached, pausing ${pauseMs}ms`);
      await new Promise(resolve => setTimeout(resolve, pauseMs));
      this._llmCallCount = 0;
      return;
    }

    if (delayMs <= 0 || this._lastLLMCallTime === 0) {
      return;
    }
    const elapsed = Date.now() - this._lastLLMCallTime;
    if (elapsed < delayMs) {
      const wait = delayMs - elapsed;
      this.log(`LLM rate limit: waiting ${wait}ms before next LLM call (elapsed: ${elapsed}ms, minimum: ${delayMs}ms${this._rateLimitBackoffMultiplier > 1 ? `, backoff: ${this._rateLimitBackoffMultiplier}x` : ''})`);
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }

  /**
   * Called when an LLM call fails with a rate-limit or server error (502/503/429).
   * Increases the backoff multiplier to slow down subsequent calls.
   * Applies only to prompt-channel models (free-deepseek, 3dllm,
   * inception) that share the proxy rate-limit architecture.
   */
  private increaseRateLimitBackoff(): void {
    const profile = getProviderProfile(this.config.model.provider);
    const toolingChannel = getToolingChannel(profile, this.config.model.id);
    if (toolingChannel !== 'prompt') return;
    const { backoffStep, maxBackoff } = this.getRateLimitSettings();
    const prev = this._rateLimitBackoffMultiplier;
    this._rateLimitBackoffMultiplier = Math.min(this._rateLimitBackoffMultiplier + backoffStep, maxBackoff);
    if (this._rateLimitBackoffMultiplier !== prev) {
      this.log(`Rate limit backoff increased: ${prev}x → ${this._rateLimitBackoffMultiplier}x`);
    }
  }

  /**
   * Decay back‑off only for prompt-channel models (free-deepseek, 3dllm,
   * inception) that share the proxy rate-limit architecture.
   */
  private decayRateLimitBackoff(): void {
    const profile = getProviderProfile(this.config.model.provider);
    const toolingChannel = getToolingChannel(profile, this.config.model.id);
    if (toolingChannel !== 'prompt') return;
    const { backoffStep } = this.getRateLimitSettings();
    if (this._rateLimitBackoffMultiplier > 1) {
      const prev = this._rateLimitBackoffMultiplier;
      this._rateLimitBackoffMultiplier = Math.max(this._rateLimitBackoffMultiplier - backoffStep / 2, 1.0);
      if (this._rateLimitBackoffMultiplier !== prev) {
        this.log(`Rate limit backoff decayed: ${prev}x → ${this._rateLimitBackoffMultiplier}x`);
      }
    }
  }

  private async callLLM(messages: LLMMessage[], tools: LLMTool[]): Promise<LLMResponse> {
    await this.enforceLLMCallInterval();
    try {
      const startTime = Date.now();
      const providerModel = {...this.config.model, ...this.providerModelOverrides()};
      const result = await this.llmAdapter.callLLM({
        modelId: providerModel.id,
        provider: providerModel.provider,
        contextLength: providerModel.contextLength,
        maxOutputTokens: providerModel.maxOutputTokens,
        temperature: providerModel.temperature,
        topP: providerModel.topP,
        thinkingEnabled: providerModel.thinkingEnabled,
        thinkingExplicit: providerModel.thinkingExplicit,
        searchEnabled: providerModel.searchEnabled,
        providerProfile: getProviderProfile(providerModel.provider),
        // Per-chat stable session key so the proxy does not reuse sessions across chats.
        user: this.id,
        // Per-agent request timeout so a hung proxy surfaces instead of hanging forever.
        timeoutSeconds: this.config.llm.timeoutSeconds,
        // Layered prompt parts from config and settings
        systemPromptTemplate: this.config.systemPromptTemplate,
        systemPromptRules: this.config.systemPromptRules,
        projectContext: this.getProjectContext(),
        prompt: this.settingsManager.getSettings().prompt,
        modelProfiles: this.settingsManager.getSettings().modelProfiles,
        providerPromptRules: this.settingsManager.getSettings().providerPromptRules,
        state: this.getEffectiveStateForPrompt()
      }, messages, tools);
      const latencyMs = Date.now() - startTime;
      this._contextMeter?.recordLatency(latencyMs);
      this._lastLLMCallTime = Date.now();
      this._llmCallCount++;
      this.decayRateLimitBackoff();
      this.providerRateLimiter.reset();

      return result;
    } catch (error: any) {
      if (error?.message && /502|503|429|rate.limit|fetch.failed|connection.refus|connection.reset|network.error|timeout|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket.hang.up|aborted/i.test(error.message)) {
        await this.providerRateLimiter.maybeDelay(error);
      }
      throw error;
    }
  }

  /**
   * Streaming wrapper — routes through llmAdapter.callLLMStreaming so that
   * prepareMessages() (layered prompt, compaction, token trimming) runs
   * identically for both streaming and non-streaming paths.
   */
  private providerRateLimiter: ProviderRateLimiter;

  /**
   * Wraps an async generator so that each yield is bounded by a per-chunk
   * timeout. If the upstream stream stalls (no chunk arrives within
   * `timeoutMs`), the generator is terminated early and the partial response
   * is treated as complete. This prevents the `for await` stream loop from
   * blocking forever when an SSE provider keeps the connection open but stops
   * sending data.
   */
  private async *withStreamTimeout<T>(
    generator: AsyncGenerator<T>,
    timeoutMs: number
  ): AsyncGenerator<T> {
    const iterator = generator[Symbol.asyncIterator]();
    let lastMeaningfulChunk = Date.now();
    try {
      while (true) {
        const now = Date.now();
        // Per-chunk stall detection: timeout if no meaningful chunk has
        // arrived within timeoutMs. (Previously used Math.max(now - startedAt,
        // now - lastMeaningfulChunk) which made total elapsed time dominate,
        // killing streams that were still producing chunks.)
        const elapsed = Math.max(0, now - lastMeaningfulChunk);
        if (elapsed >= timeoutMs) {
          this.log(`[StreamTimeout] Stream stalled after ${timeoutMs}ms — breaking`);
          this._streamJustTimedOut = true;
          break;
        }
        const remaining = timeoutMs - elapsed;
        const timeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Stream chunk timeout')), remaining)
        );
        const result = await Promise.race([iterator.next(), timeout]);
        if (result.done) break;
        const chunk: any = result.value;
        if (chunk && (chunk.text || chunk.reasoning || chunk.done || chunk.toolCalls)) {
          lastMeaningfulChunk = Date.now();
        }
        yield result.value;
        // Yield to the event loop on empty chunks so a tight read() loop
        // (SSE keep-alives / empty data events) doesn't starve the timeout.
        if (chunk && !chunk.text && !chunk.reasoning && !chunk.done && !chunk.toolCalls) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }
    } catch (e: any) {
      if (e instanceof Error && e.message === 'Stream chunk timeout') {
        this.log(`[StreamTimeout] Stream stalled after ${timeoutMs}ms — breaking`);
      } else {
        throw e;
      }
    }
    // Do NOT await iterator.return() — it can block forever if reader.read()
    // is still pending (native promise can't be cancelled). Fire and forget.
    void iterator.return?.(undefined);
  }

  private async callLLMStreaming(messages: LLMMessage[], tools: LLMTool[]): Promise<LLMResponse | AsyncGenerator<any>> {
    this.log(`callLLMStreaming: invoking llmAdapter (msgs=${messages.length}, tools=${tools?.length || 0})`);
    await this.enforceLLMCallInterval();
    try {
      const startTime = Date.now();
      const providerModel = {...this.config.model, ...this.providerModelOverrides()};
      const result = await this.llmAdapter.callLLMStreaming({
        modelId: providerModel.id,
        provider: providerModel.provider,
        contextLength: providerModel.contextLength,
        maxOutputTokens: providerModel.maxOutputTokens,
        temperature: providerModel.temperature,
        topP: providerModel.topP,
        thinkingEnabled: providerModel.thinkingEnabled,
        thinkingExplicit: providerModel.thinkingExplicit,
        searchEnabled: providerModel.searchEnabled,
        providerProfile: getProviderProfile(providerModel.provider),
        user: this.id,
        timeoutSeconds: this.config.llm.timeoutSeconds,
        systemPromptTemplate: this.config.systemPromptTemplate,
        systemPromptRules: this.config.systemPromptRules,
        projectContext: this.getProjectContext(),
        prompt: this.settingsManager.getSettings().prompt,
        modelProfiles: this.settingsManager.getSettings().modelProfiles,
        providerPromptRules: this.settingsManager.getSettings().providerPromptRules,
        state: this.getEffectiveStateForPrompt()
      }, messages, tools);
      const latencyMs = Date.now() - startTime;
      this._contextMeter?.recordLatency(latencyMs);
      this._lastLLMCallTime = Date.now();
      this._llmCallCount++;
      this.decayRateLimitBackoff();
      return result;
    } catch (error: any) {
      if (error?.message && /502|503|429|rate.limit|fetch.failed|connection.refus|connection.reset|network.error|timeout|ECONNREFUSED|ECONNRESET|EAI_AGAIN|socket.hang.up|aborted/i.test(error.message)) {
        await this.providerRateLimiter.maybeDelay(error);
      }
      throw error;
    }
  }

  private async executeTool(toolCall: LLMToolCall): Promise<ToolResult> {
    return this.toolPipeline.executeTool(toolCall);
  }

  /**
   * Enhanced tool execution monitoring and analytics
   */
  private monitorToolExecution(toolCall: LLMToolCall, result: ToolResult): void {
    this.toolPipeline.monitorToolExecution(toolCall, result);
  }

  /**
   * Validate tool results to ensure they are meaningful
   */
  private validateToolResult(result: ToolResult, toolCall: LLMToolCall): ToolResult {
    return this.toolPipeline.validateToolResult(result, toolCall);
  }

  /**
   * Rate-limited tool execution wrapper
   * Prevents overwhelming the system with too many concurrent tool calls
   */
  private async executeToolRateLimited(toolCall: LLMToolCall): Promise<ToolResult> {
    return this.toolPipeline.executeToolRateLimited(toolCall);
  }

  /**
   * Process the tool execution queue
   */
  private processToolQueue() {
    this.toolPipeline.processToolQueue();
  }
  
  /**
   * Detect learned helplessness - when model claims tools are broken but the
   * MOST RECENT tool results actually succeeded. Only triggers when the last
   * tool results in the conversation are all successful — if any recent tool
   * result contains an error, the model's failure claim may be legitimate.
   */
  private _detectLearnedHelplessness(responseText: string, messages: LLMMessage[]): boolean {
    const failurePatterns = [
      /terminal.*(?:returned.*empty|not.*working|fail|error)/i,
      /cannot.*(?:read|write|execute|access)/i,
      /tools.*(?:broken|fail|not.*work)/i,
      /no.*output|empty.*result/i,
      /unable to/i
    ];
    
    // Check if response contains failure claims
    const hasFailureClaim = failurePatterns.some(pattern => pattern.test(responseText));
    if (!hasFailureClaim) return false;
    
    // Check the MOST RECENT tool results (trailing tool messages in the array).
    // If any of them contain errors, the model's failure claim is legitimate.
    const toolMessages = messages.filter(m => m.role === 'tool');
    if (toolMessages.length === 0) return false;
    
    // Look at the last group of consecutive tool messages (the current turn's results)
    const recentToolResults = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'tool') {
        recentToolResults.unshift(messages[i]);
      } else {
        break;
      }
    }
    
    if (recentToolResults.length === 0) return false;
    
    // If ANY recent tool result has an error, the model may be legitimately
    // reporting a failure — do NOT flag as learned helplessness.
    const hasRecentError = recentToolResults.some(m =>
      m.content.startsWith('Error:') ||
      m.content.includes('failed') ||
      m.content.includes('Command failed') ||
      m.content.includes('exit code')
    );
    if (hasRecentError) return false;
    
    // All recent tool results are successful — model's failure claim is false.
    const hasSuccessfulToolResult = recentToolResults.some(m =>
      m.content && m.content.length > 0 &&
      !m.content.startsWith('Error:') &&
      !m.content.includes('empty') &&
      !m.content.includes('failed')
    );
    
    return hasSuccessfulToolResult;
  }

  /**
   * Execute a tool with retry logic.
   * For 3D LLM: detects session errors and auto-resets, handles malformed JSON.
   */
  private async executeToolWithRetry(
    toolCall: LLMToolCall,
    maxRetries: number = 3
  ): Promise<{ result: string; error?: string }> {
    return this.toolPipeline.executeToolWithRetry(toolCall, maxRetries);
  }

  private isSessionError(errorText: string): boolean {
    return this.sessionBridge.isSessionError(errorText);
  }

  private isContextExhaustionError(errorText: string): boolean {
    return this.sessionBridge.isContextExhaustionError(errorText);
  }

  private injectSimplifiedToolPrompt(toolCall: LLMToolCall): void {
    this.sessionBridge.injectSimplifiedToolPrompt(toolCall);
  }







  private resolvePath(relativePath: string): string { return path.isAbsolute(relativePath) ? relativePath : path.join(this.workspaceRoot, relativePath); }
  
  /**
   * Cached file read with mtime-based invalidation.
   * Prevents redundant reads when the model re-reads the same file within a session.
   */
  private async readFileCached(filePath: string): Promise<string> {
    try {
      const stat = await fs.promises.stat(filePath);
      const mtime = stat.mtimeMs;
      const cached = this._fileReadCache.get(filePath);
      
      if (cached && cached.mtime === mtime) {
        this.log(`[CACHE HIT] ${filePath} (${cached.content.length} chars)`);
        return cached.content;
      }
      
      const content = await this.cli.readFile(filePath);
      this._fileReadCache.set(filePath, { mtime, content });
      return content;
    } catch (error: any) {
      // If stat fails, fall back to direct read
      return this.cli.readFile(filePath);
    }
  }
  
  /**
   * Invalidate cached file content after writes.
   */
  private invalidateFileCache(filePath: string): void {
    const hadCache = this._fileReadCache.delete(filePath);
    if (hadCache) {
      this.log(`[CACHE INVALIDATED] ${filePath}`);
    }
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.diag.dispose();
  }

  /**
   * Pre-load provider prompt configs (call during agent initialization)
   */
  static async preloadProviderPromptConfigs(configLoader: ProviderPromptConfigLoader): Promise<void> {
    await ProviderPromptBuilder.preloadConfigs(configLoader);
  }

  private async buildSystemPrompt(variables: Record<string, string>): Promise<string> {
    // Return cached prompt if available (prevents rebuilding on every call)
    if (this.cachedSystemPrompt) {
      return this.cachedSystemPrompt;
    }

    const providerId = this.config.model.provider;
    const modelId = this.config.model.id;
    const rules = this.rulesResolver?.getRulesForProvider(providerId) || [];
    // Ask the provider what it actually does. The official DeepSeek API returns
    // native `tool_calls`, so telling the model to emit JSON in its text would
    // waste a turn (and the API rejects `tool_choice: required` in thinking
    // mode). Proxies stay on the text-emulated format. (`@anchor:deepseek-native-tools`)
    const hasNativeTools = getProviderCapabilities(providerId, modelId).nativeToolCalls;

    // Delegate to ProviderPromptBuilder - loads from YAML config files
    // Config files located in: resources/provider-prompts/{providerId}.yaml
    this.cachedSystemPrompt = await ProviderPromptBuilder.build({
      providerId,
      templateVariables: variables,
      customRules: rules,
      configLoader: this.configLoader,
      hasNativeTools,
    });
    
    this.log(`System prompt built for provider '${providerId}' with ${rules.length} custom rules`);
    return this.cachedSystemPrompt;
  }
  
  /**
   * Invalidate cached prompt - call this when provider changes
   */
  invalidatePromptCache(): void {
    this.cachedSystemPrompt = undefined;
    this.log('System prompt cache invalidated');
  }

  /**
   * Force rebuild of system prompt - call when provider or rules change mid-session
   */
  async rebuildSystemPrompt(variables: Record<string, string>): Promise<string> {
    this.cachedSystemPrompt = undefined; // Invalidate cache
    return await this.buildSystemPrompt(variables);
  }

  /**
   * Get tool execution statistics for debugging
   */
  public getToolExecutionStats(): {
    totalToolsExecuted: number;
    errorRate: number;
    recentTools: Array<{ toolName: string; success: boolean; durationMs?: number }>;
    consecutiveErrors: number;
    queueLength: number;
    activeExecutions: number;
  } {
    return this.toolPipeline.getToolExecutionStats();
  }

  /**
   * Get current tool execution status for monitoring
   */
  public getCurrentToolStatus(): string {
    return this.toolPipeline.getCurrentToolStatus();
  }

  /**
   * Get detailed tool execution report for debugging
   */
  public getToolExecutionReport(): string {
    return this.toolPipeline.getToolExecutionReport();
  }
}
