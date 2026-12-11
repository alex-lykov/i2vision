/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentBridge.LLMAdapter - Encapsulates LLM communication and formatting logic.
 *
 * Extracted from AgentBridge.ts. Owns:
 *   - callLLM()
 *   - formatToolsForSystemPrompt()
 *   - extractReasoning() / extractFinalResponse()
 *   - detectProxyMisbehavior()
 *   - Token estimation and message trimming
 */

import {CLI, LLMChunk, LLMMessage, LLMResponse, LLMTool, LLMToolCall} from '../cliIntegration';
import {LLMProviderCapabilities} from '../types/provider-types';
import {
  getSearchTurnRule,
  getToolRules,
  NATIVE_TOOL_CHANNEL_RULE,
  ProviderProfile,
  stripSearchTurnRule,
  wrapSearchTurnRule,
} from '../providers/ProviderProfile';
import {composeToolRequest} from '../providers/ToolRequestComposer';
import {Diagnostics} from './AgentBridge.Diagnostics';
import {PromptConfig} from './prompt/PromptConfig';
import {assemblePrompt, defaultPromptParts} from './prompt/PromptAssembler';
import {PromptContext, AssembledPrompt} from './prompt/PromptPart';
import {AgentState} from './AgentStateMachine';

/**
 * Enforce the OpenAI-style tool-call contract on a message array, in place.
 *
 * A `tool` message is only valid when it answers an assistant turn that lists
 * its `tool_call_id` in `tool_calls`. When tool calls arrive as plain text and
 * the history is rebuilt elsewhere (or a nudge was injected as `tool`), that
 * link is missing and the official DeepSeek API rejects the whole request with
 * 400 "Messages with role 'tool' must be a response to a preceding message with
 * 'tool_calls'" — a failure that kills the turn after one tool call.
 * (`@anchor:tool-call-round-trip`)
 *
 * The repair REORDERS instead of dropping information:
 *
 *  1. `assistant(tool_calls)` + the tool messages answering it are treated as a
 *     single turn. Any note that was injected between the assistant turn and
 *     its results (loop nudges, search-optimization hints, auto-explore notes)
 *     is moved after the turn, so "must be followed by tool messages" holds.
 *  2. A `tool` result that the nearest preceding assistant turn does not
 *     declare is promoted back into that turn instead of being demoted,
 *     because demoting it leaves the turn with "insufficient tool messages".
 *
 * A result is only demoted to a `user` note when no assistant turn before it
 * could own it, or when that turn already has a result for the same id.
 *
 * @returns the number of messages that had to be moved or rewritten
 */
export function repairToolMessageOrder(
  messages: LLMMessage[],
  log?: (note: string) => void,
): number {
  const begin = messages[0]?.role === 'system' ? 1 : 0;
  const out: LLMMessage[] = messages.slice(0, begin);
  let repaired = 0;

  /**
   * An assistant turn carrying server-tool calls (e.g. `deepseek_web_search`)
   * is NOT a function-tool owner: the client never fulfils it, and it must be
   * echoed back unchanged, so the repair pass must never rewrite it, attach a
   * `tool` result to it, or drop it as an "unanswered" turn. (`@anchor:search-capability`)
   */
  const isServerToolTurn = (m: LLMMessage): boolean =>
    m.role === 'assistant' && Array.isArray((m as any).server_tool_calls)
    && (m as any).server_tool_calls.length > 0;

  /** Nearest assistant turn (scanning backwards) that already carries tool_calls. */
  const nearestAssistantWithToolCalls = (arr: LLMMessage[], from: number): number => {
    for (let k = arr.length - 1; k >= from; k--) {
      if (arr[k].role !== 'assistant') continue;
      // Server-tool turns are opaque to this repair pass; stop the hunt here so
      // an orphaned tool message is never grafted onto a search turn.
      if (isServerToolTurn(arr[k])) return -1;
      if ((arr[k].tool_calls ?? []).length > 0) return k;
      return -1; // a plain assistant turn ends the hunt
    }
    return -1;
  };

  // Index of the last assistant turn whose tool results may still be open.
  let ownerIdx = -1;
  // Results already attached to the current open turn (id → true).
  const answered = new Set<string>();
  /** Calls declared by the current open turn (used to detect unanswered ones). */
  let droppedCalls: Array<{ id: string }> = [];
  let pendingNotes: LLMMessage[] = [];

  const closeTurn = () => {
    // Notes that were injected between the assistant turn and its results are
    // re-inserted after the results, not before them.
    if (pendingNotes.length > 0) {
      out.push(...pendingNotes);
      pendingNotes = [];
    }
    if (ownerIdx >= 0) {
      // A declared call with no result at all is just as fatal as an orphaned
      // result ("insufficient tool messages following tool_calls message").
      // The result could not be recovered, so drop the unanswered declaration.
      const unanswered = droppedCalls.filter((tc) => !answered.has(tc.id));
      if (unanswered.length > 0) {
        const remaining = (out[ownerIdx].tool_calls ?? []).filter(
          (tc) => !unanswered.some((d) => d.id === tc.id),
        );
        if (remaining.length > 0) {
          out[ownerIdx].tool_calls = remaining;
        } else {
          // DeepSeek rejects empty tool_calls arrays (400). Remove the field
          // entirely when every call was dropped. (`@anchor:empty-tool-calls`)
          delete out[ownerIdx].tool_calls;
        }
        repaired++;
        log?.(`repairToolMessageOrder: dropped ${unanswered.length} unanswered tool_calls declaration(s) at #${ownerIdx}`);
      }
      // If the assistant turn is now empty — no content and no tool_calls —
      // DeepSeek rejects it as the last message. Drop it entirely so the
      // previous turn becomes the tail of the history. (`@anchor:empty-assistant-turn`)
      if (
        out[ownerIdx]?.role === 'assistant'
        && !(out[ownerIdx].tool_calls ?? []).length
        && !out[ownerIdx].content
      ) {
        out.splice(ownerIdx, 1);
        repaired++;
        ownerIdx = -1;
      }
    }
    ownerIdx = -1;
    answered.clear();
    droppedCalls = [];
  };

  for (let i = begin; i < messages.length; i++) {
    const msg = messages[i];

    if (msg.role === 'tool') {
      const id = msg.tool_call_id;
      // Attach to the open assistant turn; otherwise promote it if a prior
      // assistant message can own it.
      let target = ownerIdx;
      if (target < 0 && id) {
        for (let k = out.length - 1; k >= begin; k--) {
          if (out[k].role === 'assistant' && (out[k].tool_calls ?? []).some(tc => tc.id === id)) {
            target = k;
            break;
          }
        }
      }
      if (target >= 0 && id && !(out[target].tool_calls ?? []).some(tc => tc.id === id)) {
        // Nobody declares this call. Claim it in the nearest preceding
        // `tool_calls` turn (re-opening it) instead of demoting it: a demoted
        // result leaves that turn with "insufficient tool messages".
        const nearest = nearestAssistantWithToolCalls(out, begin);
        const turnAlreadyAnswered = nearest >= 0
          && (out[nearest].tool_calls ?? []).every(tc => answered.has(tc.id));
        if (nearest >= 0 && !turnAlreadyAnswered) {
          target = nearest;
          ownerIdx = nearest;
          droppedCalls = [...(out[nearest].tool_calls ?? [])];
        }
      }
      if (target >= 0) {
        const owner = out[target];
        const declared = owner.tool_calls ?? [];
        if (id && declared.some(tc => tc.id === id)) {
          if (answered.has(id)) {
            // Duplicate result for the same call — demote.
            out.push({
              role: 'user',
              content: `[tool result ${id}] ${typeof msg.content === 'string' ? msg.content : ''}`,
              _isAuto: true,
            } as LLMMessage);
            repaired++;
            log?.(`repairToolMessageOrder: demoted duplicate tool message at #${i} to a user note`);
            continue;
          }
        } else {
          // Promote: give the assistant turn the missing tool_calls entry.
          const newId = id || `call_repaired_${i}`;
          owner.tool_calls = [...declared, {
            id: newId,
            type: 'function',
            function: { name: 'unknown_tool', arguments: '{}' },
          }];
          msg.tool_call_id = newId;
          droppedCalls.push({ id: newId });
          repaired++;
          log?.(`repairToolMessageOrder: promoted orphaned tool message at #${i} into the preceding assistant turn`);
        }
        answered.add(msg.tool_call_id as string);
        out.push(msg);
        // Close the turn once every declared call has an answer.
        const remaining = (owner.tool_calls ?? []).filter(tc => !answered.has(tc.id));
        if (remaining.length === 0) {
          closeTurn();
        }
        continue;
      }
      // No assistant turn can own it — keep the information as a note.
      const prefix = id ? `[tool result ${id}] ` : '';
      out.push({
        role: 'user',
        content: `${prefix}${typeof msg.content === 'string' ? msg.content : ''}`,
        _isAuto: true,
      } as LLMMessage);
      repaired++;
      log?.(`repairToolMessageOrder: demoted orphaned tool message at #${i} to a user note`);
      continue;
    }

    if (msg.role === 'assistant') {
      // A new assistant turn closes the previous one.
      if (ownerIdx >= 0) closeTurn();
      // Server-tool turns carry API-executed calls + citations that must be
      // passed back unchanged. They are never a function-tool owner and never
      // subject to "unanswered call" dropping. (`@anchor:search-capability`)
      if (isServerToolTurn(msg)) {
        out.push(msg);
        continue;
      }
      if ((msg.tool_calls ?? []).length > 0) {
        ownerIdx = out.length;
        answered.clear();
        droppedCalls = [...(msg.tool_calls ?? [])];
      }
      out.push(msg);
      continue;
    }

    if (ownerIdx >= 0) {
      // A note injected between the assistant turn and its results: hold it
      // until the turn closes, so the tool messages stay adjacent.
      pendingNotes.push(msg);
      repaired++;
      continue;
    }

    out.push(msg);
  }

  if (pendingNotes.length > 0 || ownerIdx >= 0) closeTurn();

  messages.length = 0;
  messages.push(...out);
  return repaired;
}

export interface LLMAdapterConfig {
  modelId: string;
  provider: string;
  contextLength: number;
  maxOutputTokens: number;
  temperature: number;
  topP: number;
  thinkingEnabled: boolean;
  searchEnabled: boolean;
  /**
   * Whether the user actually toggled thinking in the UI. Without this an
   * enabled-by-default provider (official DeepSeek) enables thinking on every
   * request even when the tab shows it off.
   */
  thinkingExplicit?: boolean;
  /** Per-provider profile that owns model defaults, tool policy, and prompt tool rules. */
  providerProfile?: ProviderProfile;
  /** Timeout for a single chat-completion (seconds), forwarded to the provider. */
  timeoutSeconds?: number;
  /** Per-conversation session identifier (e.g. 3D LLM proxy sticky-session key). */
  user?: string;
  /** Layered prompt parts. These are sent once / on change, not repeated per turn. */
  systemPromptTemplate?: string;
  systemPromptRules?: { rules: string[] };
  projectContext?: string;
  /** Configurable prompt part toggles/text from AgentSettings. */
  prompt?: {
    coreRulesEnabled: boolean;
    projectContextEnabled: boolean;
    toolProtocolEnabled: boolean;
    coreRulesText: string;
    projectContextText: string;
  };

  /** Per-model prompt overrides; keyed by modelId. */
  modelProfiles?: {
    [modelId: string]: {
      coreRulesText?: string;
      projectContextText?: string;
      toolProtocolEnabled?: boolean;
    };
  };

  /** Per-provider prompt rule overrides; keyed by providerId. */
  providerPromptRules?: {
    [providerId: string]: {
      toolRules?: string;
      promptRules?: string;
    };
  };

  /** Current state machine phase — drives state-aware prompt section inclusion */
  state?: AgentState;
}

export class LLMAdapter {
  /** Tracks which prompt content has been injected to avoid re-injection */
  private _systemPromptInjected: boolean = false;
  private _toolProtocolInjected: boolean = false;
  /** Tracks injected part IDs by cache level for principled re-injection control */
  private _injectedParts: Set<string> = new Set();
  /**
   * Skip tool-turn compaction (and the plain-conversation tail slice) on the
   * next prepareMessages call. Set by AgentBridge for every call of a resumed
   * turn — compacting the restored transcript collapses it to the last tool
   * round. Consumed on use; the bridge re-sets it per iteration.
   * (`@anchor:resume-compaction-skip`)
   */
  skipNextToolCompaction: boolean = false;
  /**
   * Last context block injected into the first user message. Used to detect
   * content changes (e.g. AGENTS.md edited mid-session) and to strip the
   * previous copy before re-injecting, so refresh is idempotent (replace),
   * never additive (duplicate).
   */
  private _lastInjectedContextText?: string;

  /** Stable delimiters around the injected project-context block. */
  private static readonly CONTEXT_BLOCK_BEGIN = '<!-- i2vision:project-context:begin -->';
  private static readonly CONTEXT_BLOCK_END = '<!-- i2vision:project-context:end -->';

  /** True when the stable prompt parts are already in the session cache. */
  promptPartsCached(): boolean {
    return this._systemPromptInjected || this._injectedParts.size > 0;
  }

  /** Reset injection flags – called when a fresh conversation starts */
  resetPromptInjectionFlags(): void {
    this._systemPromptInjected = false;
    this._toolProtocolInjected = false;
    this._injectedParts.clear();
  }

  private cli: CLI;
  private diag: Diagnostics;

  /** Capabilities cache — updated from outside when provider changes */
  private _lastProviderCapabilities?: LLMProviderCapabilities;

  /** Token tracking baseline for delta estimation */
  private _lastKnownPromptTokens: number = 0;
  private _lastKnownMessageCount: number = 0;
  private _lastKnownMessageChars: number = 0;
  private static readonly PER_MESSAGE_OVERHEAD = 4;

  constructor(cli: CLI, diag: Diagnostics, capabilities?: LLMProviderCapabilities) {
    this.cli = cli;
    this.diag = diag;
    this._lastProviderCapabilities = capabilities;
  }

  // --- Public accessors for AgentBridge to set state after LLM calls ---

  get providerCapabilities(): LLMProviderCapabilities | undefined {
    return this._lastProviderCapabilities;
  }

  set providerCapabilities(caps: LLMProviderCapabilities | undefined) {
    this._lastProviderCapabilities = caps;
  }

  get lastKnownPromptTokens(): number { return this._lastKnownPromptTokens; }
  set lastKnownPromptTokens(v: number) { this._lastKnownPromptTokens = v; }

  get lastKnownMessageCount(): number { return this._lastKnownMessageCount; }
  set lastKnownMessageCount(v: number) { this._lastKnownMessageCount = v; }

  get lastKnownMessageChars(): number { return this._lastKnownMessageChars; }
  set lastKnownMessageChars(v: number) { this._lastKnownMessageChars = v; }

  /** Reset the token tracking baseline (e.g. on fresh conversation) */
  resetTokenBaseline(): void {
    this._lastKnownPromptTokens = 0;
    this._lastKnownMessageCount = 0;
    this._lastKnownMessageChars = 0;
  }

  // --- LLM Call ---

  async callLLM(config: LLMAdapterConfig, messages: LLMMessage[], tools: LLMTool[]): Promise<LLMResponse> {
    const preparedMessages = await this.prepareMessages(config, messages, tools);
    const result = await this.cli.callLLM(config.modelId, preparedMessages, {
      temperature: config.temperature,
      top_p: config.topP,
      max_tokens: config.maxOutputTokens,
      thinking_enabled: config.thinkingEnabled,
      thinkingExplicit: config.thinkingExplicit,
      search_enabled: config.searchEnabled,
      user: config.user,
      timeoutSeconds: config.timeoutSeconds,
      onActivity: (config as any).onActivity
    }, tools, false, config.provider);
    if (Symbol.asyncIterator in result) {
      // Providers (e.g. custom OpenAI gateways with stream pinned in the model
      // profile) return an AsyncGenerator even when stream=false is requested.
      // Drain it into a plain LLMResponse so the non-streaming fallback path
      // keeps working instead of throwing. (`@anchor:non-stream-generator`)
      const gen = result as unknown as AsyncGenerator<LLMChunk>;
      let content = '';
      let reasoning = '';
      let toolCalls: LLMToolCall[] = [];
      for await (const chunk of gen) {
        if (chunk.text) content += chunk.text;
        if (chunk.reasoning) reasoning += chunk.reasoning;
        if (chunk.toolCalls?.length) {
          toolCalls = chunk.toolCalls.map((tc: any) => ({
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
          }));
        }
      }
      return { content, reasoning, toolCalls } as LLMResponse;
    }
    return result as LLMResponse;
  }

  /**
   * Streaming variant of callLLM. Runs prepareMessages() (same as non-streaming)
   * then delegates to cli.callLLM with stream=true. Returns the raw response
   * which may be an AsyncGenerator (streaming) or a plain LLMResponse (fallback).
   */
  async callLLMStreaming(config: LLMAdapterConfig, messages: LLMMessage[], tools: LLMTool[]): Promise<LLMResponse | AsyncGenerator<any>> {
    const preparedMessages = await this.prepareMessages(config, messages, tools);
    return this.cli.callLLM(config.modelId, preparedMessages, {
      temperature: config.temperature,
      top_p: config.topP,
      max_tokens: config.maxOutputTokens,
      thinking_enabled: config.thinkingEnabled,
      thinkingExplicit: config.thinkingExplicit,
      search_enabled: config.searchEnabled,
      user: config.user,
      timeoutSeconds: config.timeoutSeconds,
      onToken: (config as any).onToken,
      onReasoning: (config as any).onReasoning,
      onActivity: (config as any).onActivity
    }, tools, true, config.provider);
  }

  /**
   * Assemble layered prompt parts once instead of re-sending every rule/tool catalog
   * on every LLM request. Core rules go to system (or first user), context chunks go
   * to the first user message, and tool protocol is sent only when tools are present.
   */
  // Public on purpose: the search-turn injection below lived in this `private`
  // method, and the shipped `out/agent/AgentBridge.*` build had lost the method
  // entirely (no prompt assembly in a live session at all). Whatever step
  // stripped it, a public member cannot be treated as an unused-private-member
  // candidate. (`@anchor:search-turn-prompt`) (`@anchor:search-capability`)
  async prepareMessages(config: LLMAdapterConfig, messages: LLMMessage[], tools: LLMTool[]): Promise<LLMMessage[]> {
    const promptCfg = config.prompt;
    const modelProfile = config.modelProfiles?.[config.modelId];
    const coreRules = promptCfg?.coreRulesEnabled === false
      ? ''
      : (modelProfile?.coreRulesText || promptCfg?.coreRulesText || (config.systemPromptRules?.rules || []).join('\n') || config.systemPromptTemplate || '');
    const projectContext = promptCfg?.projectContextEnabled === false
      ? undefined
      : ([config.projectContext, modelProfile?.projectContextText || promptCfg?.projectContextText].filter(Boolean).join('\n\n') || undefined);
    const toolProtocolEnabled = modelProfile?.toolProtocolEnabled ?? promptCfg?.toolProtocolEnabled;
    // The composer owns the channel decision: a prompt-channel provider is
    // taught the text-JSON catalog, a native provider is told to use the
    // function channel instead, and nothing else gets either.
    // (`@anchor:tooling-descriptor`)
    const composed = config.providerProfile
      ? composeToolRequest(config.providerProfile, tools, config.searchEnabled, config.modelId)
      : undefined;
    const nativeChannel = composed?.nativeChannel ?? false;
    const catalogTools = composed?.promptCatalog ?? tools;
    // Search turns state the provider's web capability explicitly. Without it
    // the model reasons from the workspace tool catalog (file / git / terminal /
    // build) and answers "I have no web access" although the request carries
    // search. It is injected on EVERY call (not into the one-shot `tool-rules`
    // part), because a cached system message is frozen for the whole session and
    // the Search toggle can change between turns. (`@anchor:search-capability`)
    const searchTurnRule = config.providerProfile
      ? getSearchTurnRule(config.providerProfile, config.searchEnabled)
      : undefined;
    let toolProtocol = '';
    if (toolProtocolEnabled !== false) {
      if (nativeChannel) {
        // The endpoint has a real function channel: the model must not write a
        // call as text. There is no text catalog to teach.
        toolProtocol = tools.length > 0 ? NATIVE_TOOL_CHANNEL_RULE : '';
      } else if (catalogTools.length > 0) {
        toolProtocol = this.formatToolsForSystemPrompt(catalogTools);
      }
    }
    if (searchTurnRule && toolProtocol && !nativeChannel) {
      // The catalog ends with "do not describe a tool call in prose". On a
      // server/proxy search turn the search is decided outside the function
      // channel, so that sentence is what made the model refuse to answer at
      // all. Scope it to the listed function tools. (`@anchor:search-capability`)
      toolProtocol = `${toolProtocol}\n\nThe rule above applies to the function tools listed here. Web search is separate and needs no function call.`;
    }
    const providerPromptOverrides = config.providerPromptRules?.[config.provider];
    const baseToolRules = providerPromptOverrides?.toolRules
      ?? providerPromptOverrides?.promptRules
      ?? (config.providerProfile
        ? getToolRules(config.providerProfile, tools.length > 0)
        : undefined);
    const toolRules = baseToolRules || undefined;
    const ctx: PromptContext = {
      userPrompt: config.modelId,
      projectContext,
      toolProtocol,
      toolRules,
      coreRules,
      state: config.state,
      useSystemPrompt: true,
      // A fresh conversation (no history) is the first message. A continuation
      // that sends no history is not a first message either — only one user
      // turn travels, but the session already contains the earlier ones.
      isFirstMessage: messages.length <= 1 && this._injectedParts.size === 0,
      toolSetChanged: tools.length > 0,
      domainChanged: false,
      hasError: false,
    };
    // Build PromptConfig based on user settings
    // state-guidance is handled separately (dynamic, injected every call)
    const stableParts = defaultPromptParts.filter(p => p.id !== 'state-guidance');
    const promptConfig: PromptConfig = {
      parts: stableParts.filter(p => {
        if (p.id === 'core-rules') return config.prompt?.coreRulesEnabled ?? true;
        if (p.id === 'project-context') return config.prompt?.projectContextEnabled ?? true;
        if (p.id === 'tool-protocol') return config.prompt?.toolProtocolEnabled ?? true;
        return true;
      })
    };

    // Use assemblePrompt directly to get separate buckets — this lets us
    // inject stable, session, and dynamic parts with appropriate re-injection logic.
    const assembled: AssembledPrompt = assemblePrompt(ctx, promptConfig.parts);
    const systemText = assembled.system;
    // Combine context and firstUser buckets (they both go into the first user message)
    const contextText = [assembled.firstUser, assembled.context]
      .filter((s): s is string => !!s && s.trim().length > 0)
      .join('\n\n') || undefined;
    // Render state-guidance separately (dynamic, injected every call into system message)
    const stateGuidancePart = defaultPromptParts.find(p => p.id === 'state-guidance');
    const stateGuidanceText = stateGuidancePart && stateGuidancePart.include(ctx)
      ? stateGuidancePart.render(ctx)
      : undefined;
    // Copy original messages array for manipulation
    // Trim messages to stay within context length before building prompt
    const out: LLMMessage[] = [...messages];
    const trimmedMessages = await this.trimMessagesToBudget(config.contextLength, out);
    repairToolMessageOrder(trimmedMessages, (note) => this.diag.log(note));
    // Debug: log injection flag status before possible injection
    if (this.diag) {
      this.diag.log(`prepareMessages: systemInjected=${this._systemPromptInjected}, toolProtoInjected=${this._toolProtocolInjected}, state=${config.state || 'none'}, injectedParts=[${Array.from(this._injectedParts).join(',')}]`);
      // Debug: log current message roles for visibility
      this.diag.log(`prepareMessages: current roles = ${trimmedMessages.map((m: LLMMessage)=>m.role).join(',')}`);
      this.diag.log(`prepareMessages: projectContext=${projectContext ? projectContext.substring(0, 80) + '...' : 'undefined'}, isFirstMessage=${ctx.isFirstMessage}, contextText=${contextText ? contextText.substring(0, 80) + '...' : 'undefined'}, stateGuidance=${stateGuidanceText ? stateGuidanceText.substring(0, 60) + '...' : 'none'}, includedParts=[${assembled.includedParts.join(',')}]`);
    }

    // Inject system-level parts (core-rules, tool-rules) — stable/session cache, once
    if (systemText && !this._systemPromptInjected) {
      const existingSystem = trimmedMessages.findIndex(m => m.role === 'system');
      if (existingSystem >= 0) {
        trimmedMessages[existingSystem] = { ...trimmedMessages[existingSystem], content: `${trimmedMessages[existingSystem].content}\n\n${systemText}` };
      } else {
        trimmedMessages.unshift({ role: 'system', content: systemText });
      }
      this._systemPromptInjected = true;
      this._injectedParts.add('core-rules');
      this._injectedParts.add('tool-rules');
    }

    // Inject context-level parts (project-context, tool-protocol) — stable/session cache, once
    if (contextText && !this._injectedParts.has('project-context')) {
      const firstUserIdx = trimmedMessages.findIndex(m => m.role === 'user');
      if (firstUserIdx >= 0) {
        trimmedMessages[firstUserIdx] = { ...trimmedMessages[firstUserIdx], content: `${contextText}\n\n${trimmedMessages[firstUserIdx].content}` };
      } else {
        trimmedMessages.push({ role: 'user', content: contextText });
      }
      this._toolProtocolInjected = true;
      this._injectedParts.add('tool-protocol');
      this._injectedParts.add('project-context');
    }

    // Inject the search-turn capability block (dynamic) — every call, so the
    // Search toggle works mid-session. Any previous copy is stripped first, so
    // the block never accumulates and never survives a Search-off turn.
    // (`@anchor:search-capability`)
    if (searchTurnRule) {
      const searchBlock = wrapSearchTurnRule(searchTurnRule);
      const systemIdx = trimmedMessages.findIndex(m => m.role === 'system');
      if (systemIdx >= 0) {
        const cleaned = stripSearchTurnRule(trimmedMessages[systemIdx].content);
        trimmedMessages[systemIdx] = { ...trimmedMessages[systemIdx], content: `${cleaned}\n\n${searchBlock}` };
      } else {
        trimmedMessages.unshift({ role: 'system', content: searchBlock });
      }
    } else {
      for (let i = 0; i < trimmedMessages.length; i++) {
        if (trimmedMessages[i].role !== 'system') continue;
        const cleaned = stripSearchTurnRule(trimmedMessages[i].content);
        if (cleaned !== trimmedMessages[i].content) {
          trimmedMessages[i] = { ...trimmedMessages[i], content: cleaned };
        }
      }
    }

    // Inject state-guidance (dynamic) — every call, appended to system message.
    // Replace any previous state-guidance section to avoid accumulation.
    if (stateGuidanceText) {
      const systemIdx = trimmedMessages.findIndex(m => m.role === 'system');
      if (systemIdx >= 0) {
        let systemContent = trimmedMessages[systemIdx].content;
        // Remove previous state-guidance section if present
        const guidanceMarker = '## CURRENT PHASE:';
        const markerIdx = systemContent.indexOf(guidanceMarker);
        if (markerIdx >= 0) {
          // Find the end: either the next ## section header at line start, or end of string
          const afterMarker = systemContent.slice(markerIdx);
          const nextHeaderMatch = afterMarker.match(/\n## [A-Z]/);
          if (nextHeaderMatch && nextHeaderMatch.index !== undefined) {
            systemContent = systemContent.slice(0, markerIdx) + systemContent.slice(markerIdx + nextHeaderMatch.index);
          } else {
            systemContent = systemContent.slice(0, markerIdx);
          }
          systemContent = systemContent.trimEnd();
        }
        trimmedMessages[systemIdx] = { ...trimmedMessages[systemIdx], content: `${systemContent}\n\n${stateGuidanceText}` };
      } else {
        // No system message exists — create one with just the state guidance
        trimmedMessages.unshift({ role: 'system', content: stateGuidanceText });
      }
      this._injectedParts.add('state-guidance');
    }

    // Only compact when message count is large to preserve conversation context.
    // Compacting on every call destroys intermediate turns (11→3 messages).
    const MSG_COMPACT_THRESHOLD = 16;
    if (trimmedMessages.length > MSG_COMPACT_THRESHOLD) {
      if (this.skipNextToolCompaction) {
        // Resumed transcript: first call carries the full injected history.
        this.skipNextToolCompaction = false;
        return trimmedMessages;
      }
      const compacted = this.compactToolTurnMessages(trimmedMessages);
      if (compacted === trimmedMessages) {
        // No tool result in play, so tool-turn compaction has nothing to do.
        // A long plain conversation still has to shed its oldest turns, but
        // each surviving answer must keep its own question: a truncated
        // conversation whose first message names an old request is exactly
        // what made the model re-answer that request.
        const system = trimmedMessages.find(m => m.role === 'system');
        const body = trimmedMessages.filter(m => m.role !== 'system');
        const keep = body.slice(-MSG_COMPACT_THRESHOLD);
        while (keep.length > 1 && keep[0].role !== 'user') keep.shift();
        return system ? [system, ...keep] : keep;
      }
      return compacted;
    }
    return trimmedMessages;
  }

  /**
   * When the conversation contains tool results, reduce the outgoing messages to the
   * minimal tool-response turn: system, first user, the assistant message that requested
   * the tool, and only the tool-result messages belonging to that same turn.
   * This prevents re-sending the full chat history (and all prompt parts) after every tool call.
   *
   * CRITICAL: Only the tool results from the MOST RECENT tool-turn are kept.
   * Older tool results from previous iterations are dropped to avoid mixing
   * results from different assistant turns (which confuses the model about
   * which results correspond to which tool calls).
   */
  compactToolTurnMessages(messages: LLMMessage[]): LLMMessage[] {
    const hasToolResult = messages.some(m => m.role === 'tool');
    if (!hasToolResult) return messages;

    // Find the most recent assistant message that contains tool_calls or
    // a tool execution summary (AgentBridge uses "Executed: tool1, tool2" strings)
    const lastAssistantToolCall = [...messages].reverse().find(
      m => m.role === 'assistant' && (
        (Array.isArray((m as any).tool_calls) && (m as any).tool_calls.length > 0) ||
        m.content.startsWith('Executed:')
      )
    );
    if (!lastAssistantToolCall) return messages;

    // Find the index of the last assistant tool-call message in the original array
    const lastAssistantIdx = messages.findIndex(m => m === lastAssistantToolCall);

    // Only keep tool results that come AFTER the last assistant tool-call message
    // (these are the results from the current/most-recent tool turn)
    const currentTurnToolResults = messages.filter(
      (m, i) => m.role === 'tool' && i > lastAssistantIdx
    );

    // If no tool results after the last assistant, nothing to compact
    if (currentTurnToolResults.length === 0) return messages;

    // Find the user message that triggered the assistant tool‑call request (the one just before the assistant)
    let precedingUser: LLMMessage | undefined;
    for (let i = lastAssistantIdx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        precedingUser = messages[i];
        break;
      }
    }

    const compacted: LLMMessage[] = [];
    // Preserve system prompt if it exists (it will be re‑added by prepareMessages if needed)
    const systemMsg = messages.find(m => m.role === 'system');
    if (systemMsg) compacted.push(systemMsg);
    // Anchor: the FIRST non-nudge user turn (the original task), kept alongside
    // the preceding user so compaction never loses the task identity when the
    // preceding user is a later follow-up ping.
    const anchorUser = messages.find(m => m.role === 'user' && !(m as any)._isNudge);
    if (anchorUser && anchorUser !== precedingUser) compacted.push(anchorUser);
    // Preserve the user message that led to the tool call
    if (precedingUser) compacted.push(precedingUser);
    // Preserve the assistant request that contains the tool_calls
    compacted.push(lastAssistantToolCall);
    // Add only the tool results from the current turn (after the last assistant message)
    compacted.push(...currentTurnToolResults);
    // Trailing user messages (the current input on a resumed/follow-up turn)
    // must survive compaction — dropping them left the model answering a
    // stale preceding prompt with orphaned tool results.
    const lastToolIdx = messages.reduce(
      (acc, m, i) => (m.role === 'tool' && i > lastAssistantIdx ? i : acc), -1);
    if (lastToolIdx >= 0) {
      compacted.push(...messages.slice(lastToolIdx + 1).filter(m => m.role === 'user'));
    }

    return compacted;
  }

  // --- Token Estimation ---

  /**
   * Estimate token count for messages using actual LLM-reported prompt tokens
   * as a baseline, plus a delta estimate for new content since the last call.
   */
  estimateTokens(messages: LLMMessage[]): number {
    const baseline = this._lastKnownPromptTokens || 0;
    if (baseline === 0) {
      const msgOverhead = messages.length * LLMAdapter.PER_MESSAGE_OVERHEAD;
      return messages.reduce((sum, msg) => sum + Math.ceil(msg.content.length / 3.5), msgOverhead);
    }

    const currentChars = messages.reduce((sum, msg) => sum + msg.content.length, 0);
    const currentCount = messages.length;
    const newChars = Math.max(0, currentChars - this._lastKnownMessageChars);
    const newMessages = Math.max(0, currentCount - this._lastKnownMessageCount);

    const deltaTokens = Math.ceil(newChars / 3.5) + (newMessages * LLMAdapter.PER_MESSAGE_OVERHEAD);
    return baseline + deltaTokens;
  }

  /**
   * Summarize old conversation messages to reduce token usage.
   */
  async summarizeConversation(messages: LLMMessage[]): Promise<string> {
    if (messages.length === 0) return '';

    const toolCalls = messages
      .filter(m => m.role === 'tool' && typeof m.content === 'string')
      .map(m => {
        const content = m.content as string;
        const fileMatch = content.match(/(?:read|wrote|edited|found)\s+[^\n]+/gi);
        return fileMatch ? fileMatch.slice(0, 3).join('; ') : content.substring(0, 100);
      })
      .filter(Boolean);

    const summary = `Previous conversation covered: ${toolCalls.slice(0, 10).join(' | ')}`;
    this.diag.log(`Conversation summarized: ${toolCalls.length} tool results condensed`);
    return summary;
  }

  /**
   * Trim messages to stay within token budget, summarizing old messages.
   */
  async trimMessagesToBudget(
    contextLength: number,
    messages: LLMMessage[],
    maxTokenPercentage: number = 0.8
  ): Promise<LLMMessage[]> {
    const maxTokens = contextLength * maxTokenPercentage;
    let estimatedTokens = this.estimateTokens(messages);

    if (estimatedTokens <= maxTokens) {
      return messages;
    }

    this.diag.log(`Token warning: ${estimatedTokens} / ${contextLength} (${(estimatedTokens / contextLength * 100).toFixed(1)}%) - trimming conversation`);

    const systemMsg = messages[0];
    const recentMsgs = messages.slice(-8);
    const oldMessages = messages.slice(1, -8);

    if (oldMessages.length === 0) {
      return messages;
    }

    const summary = await this.summarizeConversation(oldMessages);
    const summaryMsg: LLMMessage = { role: 'user', content: `[Previous conversation summary: ${summary}]. Continue from recent messages above.` };

    return [systemMsg, summaryMsg, ...recentMsgs];
  }

  // --- Tool Formatting ---

  /** Format tool definitions for embedding in the system prompt (text-based tool calling) */
  formatToolsForSystemPrompt(tools: LLMTool[]): string {
    // OPTIMIZATION #2: Always use compact format (~200 tokens vs ~600)
    // Saves ~400 tokens per message while maintaining tool call reliability
    return this.formatToolsCompact(tools);
  }

  /** Compact tool format: ~200 tokens vs ~600 tokens for full format */
  private formatToolsCompact(tools: LLMTool[]): string {
    let text = '## AVAILABLE TOOLS (JSON format)\n';
    text += 'Output ONLY: {"name":"tool_name","arguments":{"param":"value"}}\n\n';
    text += '## TOOL CALL FORMAT (STRICT)\n';
    // "Output ONLY" / "No prose" is what stopped a web-fact answer on a search
    // turn from being written at all (the model decided it had no legal way to
    // continue). Keep the JSON shape, drop the absolute wording. (`@anchor:search-capability`)
    text += 'When you call one of these tools, emit exactly ONE JSON object per tool call. No prose, no code fences, no XML/DSML tags.\n';
    text += 'CORRECT: {"name":"read_file","arguments":{"path":"src/main.ts"}}\n';
    text += 'INCORRECT: never use DSML/XML tags around tool calls\n';
    text += 'INCORRECT: {"name":"run_terminal","arguments":{}}  (never emit empty arguments)\n';
    text += 'Every required argument MUST be present and non-empty; otherwise do not call the tool.\n\n';
    text += 'Tools:\n';
    
    for (const tool of tools) {
      const fn = tool.function;
      const params = fn.parameters?.properties || {};
      const required = fn.parameters?.required || [];
      
      // Format: tool_name(param1: type, param2: type=default) - description
      const paramList = Object.entries(params)
        .map(([key, val]: [string, any]) => {
          const type = val.type || 'string';
          const isReq = required.includes(key);
          const defaultVal = val.default !== undefined ? `=${JSON.stringify(val.default)}` : (isReq ? '' : '=optional');
          return `${key}:${type}${defaultVal}`;
        })
        .join(', ');
      
      text += `- ${fn.name}(${paramList}) - ${fn.description || 'No description'}\n`;
    }
    
    text += '\nExamples:\n';
    text += `{"name":"read_file","arguments":{"path":"src/main.kt"}}\n`;
    text += `{"name":"list_directory","arguments":{"path":".","recursive":false}}\n`;
    text += `{"name":"apply_edits","arguments":{"path":"file.kt","edits":[{"search":"old","replace":"new"}]}}\n`;
    
    return text;
  }

  // --- Response Parsing ---

  extractReasoning(text: string): string {
    if (!text) return '';
    const patterns = [
      /reasoning:\s*([\s\S]*?)(?=tool_call:|EOS|$)/i,
      /thinking:\s*([\s\S]*?)(?=tool_call:|EOS|$)/i,
      /plan:\s*([\s\S]*?)(?=tool_call:|EOS|$)/i,
      /<thinking>([\s\S]*?)<\/thinking>/i,
      /<reasoning>([\s\S]*?)<\/reasoning>/i
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1].trim()) {
        return match[1].trim();
      }
    }
    return '';
  }

  extractFinalResponse(text: string): string {
    if (!text) return '';
    text = text.replace(/reasoning:\s*/gi, '');
    text = text.replace(/\bEOS\b/gi, '');
    text = text.replace(/tool_call:\s*\{[\s\S]*?\}(?=\n|$|tool_call:)/g, '');
    text = text.replace(/tool_calls:\s*\[[\s\S]*?\](?=\n|$|tool_call|tool_calls|$)/g, '');
    text = text.replace(/^tool_calls:\s*/gmi, '');
    const blocks = text.split(/\n\n+/).filter(b => b.trim().length > 20);
    if (blocks.length > 1) return blocks.reduce((a, b) => a.length > b.length ? a : b).trim();
    return text.trim();
  }

  // --- Proxy Misbehavior Detection ---

  /**
   * Detect when the model emitted raw call SYNTAX in prose instead of using the
   * structured tool-call channel.
   *
   * Precision matters more than recall: this signal resets the proxy session and
   * discards the conversation, so a correct final report must never match it.
   * A report about tools naturally contains tool names, numbered fix lists and
   * phrases like "I will call …" — those are prose, not syntax, and are ignored.
   * Only unmistakable serialized calls count: a JSON object with both `name` and
   * `arguments`, DSML markup, or an `<invoke name=…>` block.
   */
  detectProxyMisbehavior(text: string): boolean {
    if (!text || text.length < 10) return false;
    // A JSON-shaped call with both keys on a single object (either order within
    // a bounded window, so `{"arguments":{…},"name":"…"}` is caught too).
    const hasJsonToolCall =
      /"name"\s*:\s*"[A-Za-z_][\w-]*"[\s\S]{0,200}?"arguments"\s*:/.test(text) ||
      /"arguments"\s*:\s*\{[\s\S]{0,200}?"name"\s*:\s*"[A-Za-z_][\w-]*"/.test(text);
    const hasCallMarkup =
      /<\｜\｜DSML\｜\｜\s*invoke/i.test(text) ||
      /<invoke\s+name\s*=/i.test(text) ||
      /^\s*calling:\s*[a-z_]\w*\s*\(\s*\{/im.test(text);
    return hasJsonToolCall || hasCallMarkup;
  }
}
