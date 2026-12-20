/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentTabManager - Manages agent tabs in the VSCode webview
 */

import * as vscode from 'vscode';
import { getProviderProfile, getSearchBackend, getSearchExecutor, parseModelProfiles, PROVIDER_PROFILES } from '../providers/ProviderProfile';
import * as path from 'path';
import * as fs from 'fs';
import {AgentBridge, ToolCall} from './AgentBridge';
import {LocalAgentProvider} from './LocalAgentProvider';
import {LocalI2VisionAgent, VslfcLayer} from './LocalI2VisionAgent';
import {AgentSessionState, ChatMessage, ConversationHistoryManager, HistoryGroup, HistoryGroupKey} from './ConversationHistoryManager';
import {AgentSettingsManager} from './AgentSettings';
import {ContextMeter} from './ContextMeter';
import {TaskTracker} from './TaskTracker'; // @anchor:task-tracker

/**
 * Display labels for the agent-tab provider picker. Falls back to the bare
 * profile id for any provider without an entry, so adding a provider never
 * needs an HTML or switch edit. (`@anchor:provider-list`)
 */
const AGENT_TAB_PROVIDER_LABELS: Record<string, string> = {
  ollama: 'Ollama',
  deepseek: 'DeepSeek (official)',
  'free-deepseek': 'FreeDeepSeek',
  '3dllm': '3D LLM',
  mistral: 'Mistral',
  inception: 'Inception',
  openai: 'OpenAI',
  atria: 'Atria (Dawn)',
  openrouter: 'OpenRouter',
  kilo: 'Kilo Gateway',
};

/**
 * Historical spellings persisted in agent configs (e.g. `3d-llm`) that must
 * preselect the matching profile id. (`@anchor:provider-list`)
 */
const AGENT_TAB_PROVIDER_KEYS: Record<string, string> = {
  '3d-llm': '3dllm',
};

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render the `<option>` list for the agent-tab provider picker. The inventory
 * is `PROVIDER_PROFILES`, so a provider added there appears in the picker
 * without an HTML edit; `selectedProvider` must already be a profile id
 * (see `AGENT_TAB_PROVIDER_KEYS`). (`@anchor:provider-list`)
 */
export function buildProviderOptions(selectedProvider: string): string {
  return Object.keys(PROVIDER_PROFILES).sort()
    .map((id) => {
      const label = AGENT_TAB_PROVIDER_LABELS[id] ?? id;
      const isSelected = id === selectedProvider;
      return `<option value="${escapeHtml(id)}"${isSelected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
}

/**
 * Flag map for the agent-tab thinking/search toggles, keyed by profile id.
 * A toggle is only offered for a provider whose profile accepts that request
 * option, so the UI matches what the provider actually honours.
 * Now derives from `profile.capabilities.reasoning.supported` and
 * `profile.search.executor` instead of deprecated `supportsThinking`.
 * Also reports whether reasoning effort levels are supported (for providers
 * with effort dropdown) vs boolean-only on/off. (`@anchor:provider-list`)
 */
export function buildToggleSupport(): Record<string, { thinking: boolean; search: boolean; reasoningEffortSupported: boolean }> {
  const map: Record<string, { thinking: boolean; search: boolean; reasoningEffortSupported: boolean }> = {};
  for (const id of Object.keys(PROVIDER_PROFILES)) {
    // Merged view: a YAML capability overlay may override `capabilities`.
    const profile = getProviderProfile(id);
    const caps = profile.capabilities;
    const effortSupported = Array.isArray(caps?.reasoning?.allowedEfforts) && caps.reasoning.allowedEfforts.length > 0;
    map[id] = { 
      thinking: caps?.reasoning?.supported === true, 
      search: caps?.search?.executor !== 'none' && caps?.search?.executor !== undefined,
      reasoningEffortSupported: effortSupported
    };
  }
  return map;
}

interface AgentTabState {
  tabId: string;
  agent: LocalI2VisionAgent;
  layer: string;
  history: ChatMessage[];
  accumulatedToolCalls: ToolCall[];
  /** FIFO of arguments from `tool_call_started` chunks, paired back
   *  onto completion so persisted calls keep their real arguments. */
  pendingToolArgs?: Map<string, Array<Record<string, any>>>;
  isActive: boolean;
  createdAt: number;
  lastActivityAt: number;
  lastAutoSaveAt?: number;
  workspaceRoot: string; // Persist workspace path to prevent context loss on resume
  sessionState?: AgentSessionState; // Persist session state across agent recreation
  contextMeter: ContextMeter; // Comprehensive context usage tracking
  isFirstUserInput?: boolean; // Track if this is the first user input after tab creation
}

export class AgentTabManager {
  private context: vscode.ExtensionContext;
  private outputChannel: vscode.OutputChannel;
  private agentProvider: LocalAgentProvider;
  private settingsManager: AgentSettingsManager;
  private historyManager: ConversationHistoryManager | null = null;
  private tabs: Map<string, AgentTabState> = new Map();
  private activeTabId: string | null = null;
  private webviewPanel: vscode.WebviewPanel | null = null;
  private currentAgentBridge: AgentBridge | null = null;
  private isProcessing: boolean = false;
  private cancelTokenSource: vscode.CancellationTokenSource | null = null;
  private autoSaveTimer: NodeJS.Timeout | null = null;
  private proxyHealthTimer: NodeJS.Timeout | null = null;
  private loadedConversationTimeout: NodeJS.Timeout | null = null;
  private readonly AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000;
  private readonly PROXY_HEALTH_INTERVAL_MS = 10 * 1000;
  /** Disk-backed source of truth for the tasks panel. @anchor:task-tracker */
  private taskTracker: TaskTracker | null = null;
  /** Live activity overlay keyed by task id (tool/progress during a turn). @anchor:task-tracker */
  private liveActivity: Map<string, { tool?: string; progress?: number; startedAt: number }> = new Map();
  /** Id of the task currently bound to this session, if any. @anchor:task-tracker */
  private activeTaskId: string | null = null;
  /** True once a synthetic web_search card was emitted this turn. @anchor:server-side-search */
  private _syntheticSearchCardSent: boolean = false;

  constructor(context: vscode.ExtensionContext, outputChannel: vscode.OutputChannel, agentProvider: LocalAgentProvider) {
    this.context = context;
    this.outputChannel = outputChannel;
    this.agentProvider = agentProvider;
    this.settingsManager = AgentSettingsManager.getInstance(context);
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    this.log('Creating tab with workspaceRoot=' + workspaceRoot);
    if (workspaceRoot) {
      this.historyManager = new ConversationHistoryManager(workspaceRoot);
    }
    // @anchor:task-tracker — disk-backed tracker is the source of truth; the old in-memory
    // `agentTasks` array is kept as a legacy fallback during the transition.
    try {
      this.taskTracker = new TaskTracker(workspaceRoot || undefined);
      this.taskTracker.onDidChange(() => this.broadcastTasks());
      void this.taskTracker.init().catch((err) => this.log('TaskTracker init failed: ' + err));
    } catch (err) {
      this.log('TaskTracker unavailable: ' + err);
      this.taskTracker = null;
    }
    this.log('AgentTabManager initialized (task tracker: ' + (this.taskTracker ? 'disk-backed' : 'unavailable') + ')');
  }

  async initialize(): Promise<void> {
    await this.agentProvider.initialize();
    this.startProxyHealthTimer();
    // await this.loadLastConversation(); // DISABLED: new chat should start fresh
    this.log('AgentTabManager initialization complete');
  }

  /**
   * @anchor:task-tracker — Broadcast the current task list (tracked + candidates + live
   * activity overlay) to the webview. This is the single source for the
   * Agent Tasks panel; it reads from the disk-backed TaskTracker, not from
   * an in-memory turn log.
   */
  private broadcastTasks(): void {
    const tracker = this.taskTracker;
    const live: Record<string, { tool?: string; progress?: number; startedAt: number }> = {};
    this.liveActivity.forEach((v, k) => { live[k] = v; });
    if (!tracker) {
      this.sendToWebview({ command: 'tasks_list', tracked: [], candidates: [], live, currentTaskId: this.activeTaskId });
      return;
    }
    const tracked = tracker.listActive().map((t) => ({
      id: t.id, title: t.title, type: t.type, priority: t.priority,
      status: t.status, progress: t.progress,
      created: t.created, updated: t.updated, filePath: t.filePath,
      // @task:T51 — detail is the newest `## Log` entry, not a repeat of the
      // status badge; falls back to the status only when the log is empty.
      detail: t.log.length ? this.truncateForLog(t.log[t.log.length - 1], 100) : t.status,
      startedAt: Date.parse(t.created) || undefined,
    }));
    const candidates = tracker.listCandidates().map((t) => ({
      id: t.id, title: t.title, type: t.type, priority: t.priority,
      status: t.status, progress: t.progress,
      created: t.created, updated: t.updated, filePath: t.filePath,
      detail: 'candidate',
    }));
    this.sendToWebview({
      command: 'tasks_list',
      tracked,
      candidates,
      live,
      currentTaskId: this.activeTaskId,
    });
  }

  /**
   * @anchor:task-tracker — Decide how this user message binds to a task.
   *
   * Messages NEVER create tasks, candidates or task-list rows on their own.
   * A turn binds to an existing task only when:
   *   1. the prompt / active file carries an explicit @task:TNNN anchor, or
   *   2. an already-active task is still fresh (sticky TTL) or the message
   *      reads like a continuation of it.
   * Everything else runs under a synthetic live id and leaves the tracker and
   * the task panel untouched. Candidates are created explicitly via
   * `i2vision.tasks.newCandidate` or the panel action — never per message.
   * Returns the id used to tag live activity.
   */
  private async bindTaskForTurn(userInput: string, currentFile?: string): Promise<string> {
    // Sticky window: an active task keeps absorbing messages for 15 minutes.
    const STICKY_TTL_MS = 15 * 60 * 1000;
    const tracker = this.taskTracker;
    const syntheticId = `live-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    // Default: this turn is live-only. Nothing is written to the tracker and the
    // task panel gains no row just because the user said something.
    this.liveActivity.set(syntheticId, { startedAt: Date.now() });
    if (!tracker) {
      return syntheticId;
    }
    try {
      // 1. Explicit @task:TNNN anchor in the prompt or active file wins.
      const anchor = TaskTracker.extractAnchor(userInput) || (currentFile ? TaskTracker.extractAnchorFromFile(currentFile) : undefined);
      if (anchor) {
        const t = tracker.get(anchor);
        if (t && !t.isDone) {
          this.bindToTask(t.id, syntheticId);
          await tracker.appendLog(t.id, `User: ${this.truncateForLog(userInput)}`);
          return t.id;
        }
      }

      // 2. Sticky active task: keep appending to it while it is fresh (TTL) or
      // when the message reads like a continuation. No candidate, no new row.
      if (this.activeTaskId) {
        const t = tracker.get(this.activeTaskId);
        if (t && !t.isDone) {
          const boundAt = this.liveActivity.get(t.id)?.startedAt ?? 0;
          const sticky = boundAt > 0 && Date.now() - boundAt < STICKY_TTL_MS;
          if (sticky || TaskTracker.looksLikeContinuation(userInput)) {
            this.bindToTask(t.id, syntheticId);
            await tracker.appendLog(t.id, `User: ${this.truncateForLog(userInput)}`);
            return t.id;
          }
        } else {
          this.activeTaskId = null;
        }
      }

      // 3. No binding: live-only turn. Candidate creation is explicit
      // (i2vision.tasks.newCandidate / panel action) — never automatic.
      return syntheticId;
    } catch (err) {
      this.log('bindTaskForTurn failed: ' + err);
      return syntheticId;
    }
  }

  /** Move the live marker from a synthetic turn id onto a real task id. */
  private bindToTask(taskId: string, syntheticId: string): void {
    this.liveActivity.delete(syntheticId);
    this.activeTaskId = taskId;
    this.liveActivity.set(taskId, { startedAt: Date.now() });
  }

  private titleFromMessage(userInput: string): string {
    const line = userInput.split(/\r?\n/).find((l) => l.trim().length > 0) || userInput;
    return this.truncateForLog(line.trim(), 80);
  }

  private truncateForLog(s: string, n: number = 120): string {
    const oneLine = s.replace(/\s+/g, ' ').trim();
    return oneLine.length > n ? oneLine.slice(0, n - 1) + '…' : oneLine;
  }

  private async loadLastConversation(): Promise<void> {
    // DISABLED: new chat should start fresh. Conversations must be explicitly resumed.
    // This method intentionally does nothing to prevent auto-loading old sessions.
    this.log('loadLastConversation: disabled - new chats start fresh');
  }

  private startProxyHealthTimer(): void {
    if (this.proxyHealthTimer) clearInterval(this.proxyHealthTimer);
    this.proxyHealthTimer = setInterval(() => this.updateProxyDashboard(), this.PROXY_HEALTH_INTERVAL_MS);
    this.log('Proxy health timer started (interval: ' + (this.PROXY_HEALTH_INTERVAL_MS / 1000) + 's)');
  }

  private stopProxyHealthTimer(): void {
    if (this.proxyHealthTimer) {
      clearInterval(this.proxyHealthTimer);
      this.proxyHealthTimer = null;
      this.log('Proxy health timer stopped');
    }
  }

  /**
   * Poll proxy health and session status, send dashboard update to webview.
   */
  private async updateProxyDashboard(): Promise<void> {
    if (!this.activeTabId) return;
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) return;

    const bridge = this.currentAgentBridge;
    if (!bridge) return;

    // The dashboard is driven by the session manager, not the provider name:
    // only a stateful proxy session (3dllm / free-deepseek) has health and
    // session data to show, whichever provider id selected it.
    const sessionMgr = bridge.getSessionManager?.();
    if (!sessionMgr || sessionMgr.name === 'Null') return;

    try {
      const health = await sessionMgr.checkHealth();
      const sessionState = sessionMgr.getSessionState();
      const contextStatus = tabState.contextMeter.getUsageSummary();

      this.sendToWebview({
        command: 'proxy_dashboard',
        health: { healthy: health.healthy, status: health.diagnostics.status || 'unknown', agents: health.diagnostics.agents || 0 },
        session: sessionState,
        contextStatus,
        warnings: health.warnings,
        timestamp: Date.now(),
      });
    } catch (error: any) {
      this.log(`Proxy dashboard update failed: ${error.message}`);
      this.sendToWebview({
        command: 'proxy_dashboard',
        error: 'Proxy unreachable',
        timestamp: Date.now(),
      });
    }
  }

  /**
   * Save the current active tab's conversation immediately.
   * Called after every assistant response and on deactivate.
   */
  private async saveActiveTab(): Promise<void> {
    if (!this.historyManager || !this.activeTabId) return;
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState || tabState.history.length === 0) return;
    try {
      await this.historyManager.save(this.activeTabId, tabState.history, tabState.layer, tabState.sessionState);
    } catch (error: any) {
      this.log('Save failed for ' + this.activeTabId + ': ' + error.message);
    }
  }

  /**
   * Dispose the tab manager — save all tabs and stop timers.
   * Called from extension deactivate().
   */
  async dispose(): Promise<void> {
    this.log('Disposing AgentTabManager — saving all tabs...');
    this.stopProxyHealthTimer();
    if (this.historyManager) {
      for (const [tabId, tabState] of this.tabs.entries()) {
        if (tabState.history.length > 0) {
          try {
            await this.historyManager.save(tabId, tabState.history, tabState.layer, tabState.sessionState);
            this.log('Saved tab ' + tabId + ' (' + tabState.history.length + ' messages)');
          } catch (error: any) {
            this.log('Dispose save failed for ' + tabId + ': ' + error.message);
          }
        }
      }
    }
    this.log('AgentTabManager disposed');
  }

  private async enforceHistoryLimit(): Promise<void> {
    if (!this.historyManager) return;
    const settings = this.settingsManager.getSettings();
    const limit = settings.agent.conversationHistoryLimit;
    try {
      const conversations = await this.historyManager.list();
      if (conversations.length <= limit) return;
      const convWithMeta = await Promise.all(conversations.map(async (id) => {
        const saved = await this.historyManager!.load(id);
        return { id, updatedAt: saved?.updatedAt || 0 };
      }));
      convWithMeta.sort((a, b) => a.updatedAt - b.updatedAt);
      const toDelete = convWithMeta.slice(0, convWithMeta.length - limit);
      await Promise.all(toDelete.map(c => this.historyManager!.delete(c.id)));
      this.log('Pruned ' + toDelete.length + ' old conversation(s) (limit: ' + limit + ')');
    } catch (error: any) {
      this.log('Failed to enforce history limit: ' + error.message);
    }
  }

  private log(message: string): void {
    const timestamp = new Date().toLocaleTimeString();
    const formatted = '[' + timestamp + '] [AgentTabManager] ' + message;
    this.outputChannel.appendLine(formatted);
    console.log(formatted);
  }

  async createTab(layer: string, conversationId?: string): Promise<string> {
    // Always start from a fresh webview. This is the single choke point for all
    // tab creation (new chat, resume, command palette) and prevents the previous
    // conversation DOM from persisting when the new HTML is byte-identical.
    this.disposeWebview();

    // Reset processing state so a new tab never inherits a stuck flag or a
    // stale cancellation token from a prior (possibly interruped) session.
    this.isProcessing = false;
    if (this.cancelTokenSource) {
      this.cancelTokenSource.cancel();
      this.cancelTokenSource.dispose();
      this.cancelTokenSource = null;
    }

    // HARDCODED: Until VSLFC layer support is fully implemented, all agent sessions
    // use only the CODE layer with .vision-ai/code-agent.yaml.
    const effectiveLayer = 'code';
    this.log('Creating ' + effectiveLayer + ' agent tab (hardcoded — CODE layer only at current implementation stage)...');
    const layerEnum = effectiveLayer.toUpperCase() as VslfcLayer;
    const agent = await this.agentProvider.createAgent(layerEnum);
    const tabId = conversationId || 'tab-' + Date.now() + '-' + Math.random().toString(36).substr(2, 4);
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    const config = agent.getConfig();

    // Initialize context meter for this tab
    const contextMeter = new ContextMeter();
const contextLength = getProviderProfile(config.model.provider)?.maxContextLength ?? config.model.contextLength;
    contextMeter.configure(
      config.model.provider,
      config.model.id,
      contextLength
    );

    const tabState: AgentTabState = { 
      tabId, agent, layer: effectiveLayer, 
      history: [], 
      accumulatedToolCalls: [], 
      pendingToolArgs: new Map(),
      isActive: true, 
      createdAt: Date.now(), 
      lastActivityAt: Date.now(), 
      lastAutoSaveAt: undefined, 
      workspaceRoot, 
      contextMeter,
      isFirstUserInput: true // Track if this is the first user input after creation
    };
    this.tabs.set(tabId, tabState);
    this.activeTabId = tabId;
    // Use the stable tab/conversation id as the AgentBridge session key, NOT the
    // randomly-generated agent.id. agent.id changes on every resume, which would
    // orphan the proxy's sticky session and prevent restarting an existing session.
    this.currentAgentBridge = new AgentBridge(config, this.outputChannel, this.context.extensionPath, workspaceRoot, this.settingsManager, tabId);
    await this.currentAgentBridge.initialize();
    this.log('Created ' + effectiveLayer + ' agent tab: ' + tabId);
    this.log('   Agent ID: ' + agent.id);
    this.log('   Provider: ' + config.model.provider + ', Model: ' + config.model.id);
    if (conversationId && this.historyManager) {
      await this.loadConversationData(tabId);
      this.showWebview(true);
    } else {
      this.showWebview(false);
    }
    return tabId;
  }

  private async loadConversationData(tabId: string): Promise<void> {
    if (!this.historyManager) { this.log('History manager not available'); return; }
    const saved = await this.historyManager.load(tabId);
    if (!saved) { this.log('No saved conversation found for ' + tabId); return; }
    const tabState = this.tabs.get(tabId);
    if (!tabState) { this.log('Tab ' + tabId + ' not found for loading conversation'); return; }
    // Workspace guard: never restore a conversation that belongs to a different
    // project. Without this, history + sessionState (visitedPaths, searchCache,
    // resolvedDomain, proxySession) leak across workspaces when a tab is resumed
    // while another folder is active.
    const savedWorkspace = saved.workspace;
    const isAbsoluteSaved = !!savedWorkspace && path.isAbsolute(savedWorkspace);
    if (isAbsoluteSaved && savedWorkspace !== tabState.workspaceRoot) {
      this.log('Skipping conversation ' + tabId + ': saved workspace=' + savedWorkspace + ' != active=' + tabState.workspaceRoot);
      return;
    }
    tabState.history = saved.messages;
    tabState.sessionState = saved.sessionState; // Restore session state
    if (tabState.sessionState) {
      // Filter cross-workspace searchCache entries, and when the saved
      // workspace could not be verified (legacy name-only record), drop the
      // proxy sticky-session so the LLM does not continue another project's
      // server-side history.
      const current = tabState.workspaceRoot;
      const cache = tabState.sessionState.searchCache || [];
      tabState.sessionState.searchCache = cache.filter(e => !e.workspaceRoot || e.workspaceRoot === current);
      if (!isAbsoluteSaved || savedWorkspace !== current) {
        delete (tabState.sessionState as any).proxySession;
        delete (tabState.sessionState as any).sessionManagerState;
      }
    }
    tabState.lastActivityAt = saved.updatedAt;
    tabState.lastAutoSaveAt = saved.updatedAt;
    // A resumed conversation is NOT a new chat — the first user input must not
    // trigger forceFreshSession, otherwise the proxy session gets reset and the
    // conversation context the user is resuming is lost.
    if (saved.messages.length > 0) {
      tabState.isFirstUserInput = false;
    }
    this.log('Loaded conversation data with ' + saved.messages.length + ' messages from workspaceRoot=' + tabState.workspaceRoot);
    if (saved.sessionState) {
      this.log('Restored session state: ' + JSON.stringify({
        visitedPaths: saved.sessionState.visitedPaths?.length || 0,
        searchCache: saved.sessionState.searchCache?.length || 0,
        domain: saved.sessionState.resolvedDomain?.primaryDomain || 'none'
      }));
    }
  }

  private async sendLoadedConversation(tabId: string): Promise<void> {
    const tabState = this.tabs.get(tabId);
    if (!tabState || tabState.history.length === 0) return;
    this.log('Sending loaded conversation with ' + tabState.history.length + ' messages to webview');
    // Extract context title from first user message
    const firstUserMessage = tabState.history.find(m => m.role === 'user');
    const contextTitle = firstUserMessage?.content ? firstUserMessage.content.trim().split('\n')[0].substring(0, 50) : 'Untitled';
    this.sendToWebview({ command: 'context_title', contextTitle });
    for (const msg of tabState.history) {
      // Include `reasoning` so the webview can restore the reasoning card above the result.
      this.sendToWebview({ command: msg.role === 'user' ? 'user_message' : 'restored_message', content: msg.content, reasoning: msg.reasoning, toolCalls: msg.toolCalls, timestamp: msg.timestamp });
    }
    
    // Initialize context meter with estimated token count from loaded messages
    if (this.currentAgentBridge) {
      const contextLength = this.currentAgentBridge.getConfig().model.contextLength;
      const estimatedTokens = this.estimateTokensFromMessages(tabState.history);
      this.sendToWebview({ 
        command: 'token_usage', 
        tokenUsage: { prompt: estimatedTokens, completion: 0, total: estimatedTokens }, 
        contextLength,
        timestamp: Date.now() 
      });
    }
  }
  
  /**
   * Estimate token count from messages (rough approximation: 1 token ≈ 4 characters for code)
   * Uses more conservative estimate to avoid inflated numbers
   */
  private estimateTokensFromMessages(messages: ChatMessage[]): number {
    const totalChars = messages.reduce((sum, msg) => {
      let msgChars = msg.content.length;
      if (msg.toolCalls) {
        msgChars += msg.toolCalls.reduce((s, tc) => s + JSON.stringify(tc).length, 0);
      }
      return sum + msgChars;
    }, 0);
    // Conservative estimate: 1 token ≈ 6 characters for code (includes whitespace, brackets, etc.)
    return Math.round(totalChars / 6);
  }

  getActiveTabId(): string | null { return this.activeTabId; }
  getTabState(tabId: string): AgentTabState | undefined { return this.tabs.get(tabId); }
  clearConfigCache(): void { this.agentProvider.clearConfigCache(); this.log('Config cache cleared'); }

  async stopAgent(): Promise<void> {
    if (!this.isProcessing) { this.log('No active processing to stop'); return; }
    this.log('Stopping agent processing...');
    if (this.cancelTokenSource) this.cancelTokenSource.cancel();
    this.sendToWebview({ command: 'stopped', timestamp: Date.now() });
    this.isProcessing = false;
    this.log('Agent stopped');
  }

  async processUserInput(userInput: string, currentFile?: string): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab. Create one first.'); return; }
    if (this.isProcessing) { vscode.window.showErrorMessage('Agent is already processing a request.'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found.'); return; }
    if (!this.currentAgentBridge) { vscode.window.showErrorMessage('Agent bridge not initialized.'); return; }
    this.isProcessing = true;
    tabState.lastActivityAt = Date.now();
    const settings = this.settingsManager.getSettings();
    const streamingEnabled = settings.streaming.enabled;
    const showThinking = settings.streaming.showThinkingIndicator;
    let accumulatedReasoning = '';
    const userMessage: ChatMessage = { role: 'user', content: userInput, timestamp: Date.now() };
    // Capture prior turns before appending the current input. processStreaming
    // injects the live userInput itself, so passing the full history would
    // duplicate the current message (roles=[...,user,user]).
    const priorHistory = [...tabState.history];
    tabState.history.push(userMessage);
    this.sendToWebview({ command: 'user_message', content: userInput, timestamp: Date.now() });
    // @anchor:task-tracker — classify the message instead of unconditionally creating a task.
    // continuation / new / trivial are determined by the configured policy; see
    // TaskTracker.readContinuationPolicy(). Explicit @task:TNNN anchors always win.
    const taskId = await this.bindTaskForTurn(userInput, currentFile);
    // Declared outside the try so the catch block can preserve any partially
    // streamed answer when persisting turn state after an unhandled exception.
    let responseText = '';
    try {
      tabState.accumulatedToolCalls = [];
      tabState.pendingToolArgs = new Map();
      this._syntheticSearchCardSent = false;
      this.cancelTokenSource = new vscode.CancellationTokenSource();
      this.currentAgentBridge.setCancellationTokenSource(this.cancelTokenSource);
      // @task:T23 — characters already forwarded to the webview as
      // `streaming_text`. When every character was streamed, `assistant_response`
      // must not carry `content` again: the card already exists and a second
      // payload appended a duplicate run of the same answer.
      let streamedChars = 0;
      let hasAgentError = false;
      let startTime = Date.now();
      let _lastReasoningLogTime = 0; // Batch reasoning-token logs ~100ms
      if (showThinking) this.sendToWebview({ command: 'thinking', message: 'Agent is thinking...', timestamp: Date.now() });
      // Force fresh session for new chats to prevent session reuse
      // Use the first input flag to distinguish truly new chats from continuations
      // Check the flag FIRST before considering history, as webview may add current message to history
      const isFirstUserInput = tabState.isFirstUserInput === true;
      const isNewChat = isFirstUserInput || tabState.history.length === 0;
      const forceFreshSession = isNewChat;
      
      // Clear the flag after first use
      if (tabState.isFirstUserInput === true) {
        tabState.isFirstUserInput = false;
      }
      
      this.log(`Processing user input - ${forceFreshSession ? 'NEW CHAT' : 'continuing'} (history: ${tabState.history.length} messages) from workspaceRoot=${tabState.workspaceRoot}`);
      
      const streamGenerator = this.currentAgentBridge.processStreaming(
        userInput, 
        currentFile,
        priorHistory,  // Pass prior turns only — current input injected by processStreaming
        tabState.sessionState,  // Pass session state
        forceFreshSession  // Force fresh session for new chats
      );
      for await (const chunk of streamGenerator) {
        if (this.cancelTokenSource && this.cancelTokenSource.token.isCancellationRequested) {
          this.log('Processing cancelled by user');
          this.sendToWebview({ command: 'stopped', timestamp: Date.now() });
          break;
        }
        // this.log(`[chunk] type=${chunk.type} ` +
        //   (chunk.type === 'reasoning' ? `rlen=${chunk.reasoning?.length} preview=${JSON.stringify((chunk.reasoning||'').slice(0,40))}` :
        //    chunk.type === 'thinking'  ? `msg=${JSON.stringify((chunk.message||'').slice(0,60))}` :
        //    chunk.type === 'text'      ? `tlen=${chunk.text?.length} preview=${JSON.stringify((chunk.text||'').slice(0,40))}` : ''));
        switch (chunk.type) {
          case 'reasoning':
            this.sendToWebview({ command: 'reasoning', reasoning: chunk.reasoning, timestamp: chunk.timestamp });
            accumulatedReasoning += chunk.reasoning;
            // Batch reasoning-token logs ~100ms to reduce per-token volume
            const now = Date.now();
            if (now - _lastReasoningLogTime >= 100) {
              //this.log(`[reasoning] +${chunk.reasoning.length} -> total=${accumulatedReasoning.length}`);
              _lastReasoningLogTime = now;
            }
            break;
        case 'tool_call_started':
          if (chunk.synthetic && chunk.toolName === 'web_search') this._syntheticSearchCardSent = true;
          // Stash the started args (FIFO per tool). Completion
          // chunks historically carried no args, so every persisted call was
          // recorded with args:{} — resumed history then re-emitted "{}" for
          // all prior calls and the model imitated name-only tool calls.
          if (!tabState.pendingToolArgs) tabState.pendingToolArgs = new Map();
          const pendingForTool = tabState.pendingToolArgs.get(chunk.toolName) || [];
          pendingForTool.push(chunk.args || {});
          tabState.pendingToolArgs.set(chunk.toolName, pendingForTool);
          try {
            this.sendToWebview({ command: 'tool_start', toolName: chunk.toolName, args: chunk.args, timestamp: chunk.timestamp });
          } catch (e) {
            this.log('Failed to send tool_start to webview: ' + (e instanceof Error ? e.message : String(e)));
          }
          // @anchor:agent-tasks-registry — surface the running tool in the card.
          this.updateTask(taskId, { tool: chunk.toolName, detail: `Running ${chunk.toolName}`, progress: 50 });
          break;
        case 'tool_call_completed': {
          // Prefer args now carried on the completion chunk; fall
          // back to the paired started-chunk stash. Never hardcode {}.
          const pendingArgs = tabState.pendingToolArgs?.get(chunk.toolName);
          const stashedArgs = pendingArgs && pendingArgs.length > 0 ? pendingArgs.shift() : undefined;
          const toolCall: ToolCall = { toolName: chunk.toolName, args: (chunk as any).args ?? stashedArgs ?? {}, result: chunk.result, error: chunk.error, durationMs: chunk.durationMs };
          tabState.accumulatedToolCalls.push(toolCall);
          try {
            this.sendToWebview({ command: 'tool_complete', toolName: chunk.toolName, args: toolCall.args, result: chunk.result, sources: chunk.sources, error: chunk.error, durationMs: chunk.durationMs, timestamp: chunk.timestamp });
          } catch (e) {
            this.log('Failed to send tool_complete to webview: ' + (e instanceof Error ? e.message : String(e)));
          }
          break;
        }
          case 'text':
            responseText += chunk.text;
            if (streamingEnabled) {
              this.sendToWebview({ command: 'streaming_text', text: chunk.text, timestamp: chunk.timestamp });
              streamedChars += chunk.text.length;
            }
            break;
          case 'token_usage':
            {
              // Update context meter after each LLM response (not just at end)
              const tu = chunk.tokenUsage;
              tabState.contextMeter.recordTokenUsage({ prompt: tu.prompt, completion: tu.completion, total: tu.total });

              const summary = tabState.contextMeter.getUsageSummary();
              const totalTokens = tu.prompt + tu.completion;
              const contextLength = this.currentAgentBridge.getConfig().model.contextLength;
              const percentage = ((totalTokens / contextLength) * 100).toFixed(1);
              this.log(`Token usage (step): ${totalTokens.toLocaleString()} / ${contextLength.toLocaleString()} (${percentage}%)`);
              if (summary.warnings.length > 0) {
                this.log(`Context warnings: ${summary.warnings.join('; ')}`);
              }

              this.sendToWebview({ command: 'token_usage', tokenUsage: tu, contextLength, timestamp: chunk.timestamp });
              this.sendToWebview({ command: 'context_meter_update', summary, timestamp: chunk.timestamp });
            }
            break;
          case 'done':
            if (chunk.outcome === 'error') {
              // Agent completed with an error — the preceding 'error' chunk handles webview notification
              this.log(`Agent completed with error outcome`);
              hasAgentError = true;
              break;
            }
            // Synthetic web_search card: the proxy performs search server-side, so
            // there is no discrete tool call. Surface the returned citations as a
            // web_search tool_start/tool_complete pair (rendered as a search card).
            // Only emitted as a fallback — when streaming already forwarded the
            // synthetic pair per chunk (with the same sources), the card exists.
            if (chunk.sources && Array.isArray(chunk.sources) && chunk.sources.length > 0
                && !this._syntheticSearchCardSent) {
              const wsQuery = (tabState.history.filter(m => m.role === 'user').pop() || ({} as any)).content || '';
              this.sendToWebview({ command: 'tool_start', toolName: 'web_search', args: { query: wsQuery }, timestamp: chunk.timestamp });
              this.sendToWebview({ command: 'tool_complete', toolName: 'web_search', result: chunk.sources, timestamp: chunk.timestamp });
              tabState.accumulatedToolCalls.push({ toolName: 'web_search', args: { query: wsQuery }, result: JSON.stringify(chunk.sources) } as any);
            }
            if (chunk.tokenUsage) {
              // Fallback: if token_usage wasn't emitted, update on done
              tabState.contextMeter.recordTokenUsage({
                prompt: chunk.tokenUsage.prompt,
                completion: chunk.tokenUsage.completion,
                total: chunk.tokenUsage.total,
              });

              const summary = tabState.contextMeter.getUsageSummary();
              const totalTokens = chunk.tokenUsage.prompt + chunk.tokenUsage.completion;
              const contextLength = this.currentAgentBridge.getConfig().model.contextLength;
              const percentage = ((totalTokens / contextLength) * 100).toFixed(1);
              this.log(`Token usage (done): ${totalTokens.toLocaleString()} / ${contextLength.toLocaleString()} (${percentage}%) - prompt: ${chunk.tokenUsage.prompt.toLocaleString()}, completion: ${chunk.tokenUsage.completion.toLocaleString()}`);
              if (summary.warnings.length > 0) {
                this.log(`Context warnings: ${summary.warnings.join('; ')}`);
              }

              this.sendToWebview({ command: 'token_usage', tokenUsage: chunk.tokenUsage, contextLength, timestamp: chunk.timestamp });
              this.sendToWebview({ command: 'context_meter_update', summary, timestamp: chunk.timestamp });
            } else {
              this.log('Response complete (no token usage data)');
            }
            break;
          case 'error':
            this.log(`Agent error: ${chunk.error}`);
            vscode.window.showErrorMessage('Agent error: ' + chunk.error);
            this.sendToWebview({ command: 'error', error: chunk.error, timestamp: chunk.timestamp });
            hasAgentError = true;
            break;
          case 'thinking':
            // Status/progress messages are UI-only. They must NOT be mixed into
            // accumulatedReasoning, which is persisted as the assistant's
            // `reasoning` and replayed via appendReasoningCard. Doing so produced
            // the "Understanding task: defaultProcessing... (step N)..." blob.
            const smState = this.currentAgentBridge.getState();
            this.sendToWebview({ 
              command: 'thinking', 
              message: chunk.message, 
              iteration: chunk.iteration, 
              timestamp: chunk.timestamp,
              state: smState.state,
              consecutiveTextOnly: smState.context.consecutiveTextOnly,
              consecutiveActionViolations: smState.context.consecutiveActionViolations,
              consecutiveReasoning: smState.context.consecutiveReasoning,
              consecutivePlanning: smState.context.consecutivePlanning,
              intentType: smState.context.intentType,
            });
            break;
        }
      }
      if (!this.cancelTokenSource?.token.isCancellationRequested && !hasAgentError) {
        const cleanedResponse = this.cleanResponseText(responseText);
        // Fallback: if model produced no text but did work (reasoning/tool calls),
        // synthesize a minimal summary so the turn is visible on resume.
        let assistantContent = cleanedResponse;
        if (!assistantContent && (accumulatedReasoning.trim() || tabState.accumulatedToolCalls.length > 0)) {
          const toolNames = tabState.accumulatedToolCalls.map(tc => tc.toolName).join(', ');
          assistantContent = `Completed ${tabState.accumulatedToolCalls.length} tool call(s)${toolNames ? `: ${toolNames}` : ''}.`;
        }
        const assistantMessage: ChatMessage = { role: 'assistant', content: assistantContent, reasoning: accumulatedReasoning.trim() || undefined, toolCalls: tabState.accumulatedToolCalls.map(tc => ({ toolName: tc.toolName, args: tc.args, result: tc.result })), timestamp: Date.now() };
        tabState.history.push(assistantMessage);
      this.saveActiveTab(); // Persist immediately after each assistant response
        
        // Update session state from agent bridge
        tabState.sessionState = this.currentAgentBridge.getSessionState();
        
        if (settings.agent.autoSaveConversation && this.historyManager) {
        await this.historyManager.save(this.activeTabId!, tabState.history, tabState.layer, tabState.sessionState);
      }
        const durationMs = Date.now() - startTime;
        this.log(`[turn-end] reasoningLen=${accumulatedReasoning.length} textLen=${responseText.length} tools=${tabState.accumulatedToolCalls.length}`);
        this.log(`[turn-end] reasoningPreview=${JSON.stringify(accumulatedReasoning.slice(0,120))}`);
        this.sendToWebview({ command: 'thinking_done' });
        // @task:T23 — `assistant_response` is the turn-completion signal, not a
        // second render pass. When the answer was already forwarded as
        // `streaming_text`, sending `content` again appended a duplicate card
        // (and, after the longest-paragraph heuristic, a *partial* one).
        const fullyStreamed = streamingEnabled && streamedChars > 0 && streamedChars === responseText.length;
        this.sendToWebview({
          command: 'assistant_response',
          content: fullyStreamed ? undefined : cleanedResponse,
          reasoning: accumulatedReasoning.trim() || undefined,
          durationMs,
          streamed: fullyStreamed,
          timestamp: Date.now(),
        });
        this.log('Complete: ' + tabState.accumulatedToolCalls.length + ' tools, ' + (Date.now() - tabState.lastActivityAt) + 'ms');
        // @anchor:agent-tasks-registry — mark the execution task complete.
        this.updateTask(taskId, { status: 'completed', detail: `Completed with ${tabState.accumulatedToolCalls.length} tool call(s)`, progress: 100 });
      } else if (hasAgentError && !this.cancelTokenSource?.token.isCancellationRequested) {
        // Add the error as an assistant message to history so the user sees it on resume.
        // Preserve accumulated reasoning and tool calls so a resumed session
        // ("continue") sees what was already explored and does not restart
        // project exploration from scratch. (Previously this path dropped both,
        // so a hard-stopped turn — e.g. the exploration-cap error — left the
        // model with no tool-call record on resume.)
        const errorContent = responseText || 'Agent encountered an error.';
        const assistantMessage: ChatMessage = {
          role: 'assistant',
          content: `⚠️ ${errorContent}`,
          reasoning: accumulatedReasoning.trim() || undefined,
          toolCalls: tabState.accumulatedToolCalls.map(tc => ({ toolName: tc.toolName, args: tc.args, result: tc.result })),
          timestamp: Date.now(),
        };
        tabState.history.push(assistantMessage);
        // @anchor:agent-tasks-registry — mark the execution task as failed.
        this.updateTask(taskId, { status: 'failed', detail: 'Agent encountered an error', progress: 100 });
        // Save session state even on error so resumed conversations preserve context
        try {
          tabState.sessionState = this.currentAgentBridge.getSessionState();
          this.saveActiveTab();
          if (settings.agent.autoSaveConversation && this.historyManager) {
            await this.historyManager.save(this.activeTabId!, tabState.history, tabState.layer, tabState.sessionState);
          }
          this.log('Saved session state after agent error for resume continuity');
        } catch (saveErr) {
          this.log('Failed to save session state after error: ' + (saveErr as Error).message);
        }
      } else if (this.cancelTokenSource?.token.isCancellationRequested) {
        // Processing was cancelled by the user (stop_agent). Persist the
        // accumulated state (partial response, reasoning, tool calls) as an
        // assistant message so the turn is visible on resume instead of
        // leaving only the user message in history.
        const cleanedResponse = this.cleanResponseText(responseText);
        if (cleanedResponse || accumulatedReasoning.trim() || tabState.accumulatedToolCalls.length > 0) {
          const assistantMessage: ChatMessage = { role: 'assistant', content: cleanedResponse, reasoning: accumulatedReasoning.trim() || undefined, toolCalls: tabState.accumulatedToolCalls.map(tc => ({ toolName: tc.toolName, args: tc.args, result: tc.result })), timestamp: Date.now() };
          tabState.history.push(assistantMessage);
          try {
            tabState.sessionState = this.currentAgentBridge.getSessionState();
            await this.saveActiveTab();
            if (settings.agent.autoSaveConversation && this.historyManager) {
              await this.historyManager.save(this.activeTabId!, tabState.history, tabState.layer, tabState.sessionState);
            }
            this.log('Saved cancelled turn state for resume continuity (' + tabState.accumulatedToolCalls.length + ' tool call(s))');
          } catch (saveErr) {
            this.log('Failed to save cancelled turn state: ' + (saveErr as Error).message);
          }
        }
      }
    } catch (error: any) {
      if (error.name !== 'CancellationError' && !this.cancelTokenSource?.token.isCancellationRequested) {
        this.log('Error processing input: ' + error.message);
        vscode.window.showErrorMessage('Agent error: ' + error.message);
        this.sendToWebview({ command: 'error', error: error.message, timestamp: Date.now() });
        // @anchor:agent-tasks-registry — record the failure in the task registry.
        this.updateTask(taskId, { status: 'failed', detail: error.message, progress: 100 });
        // Preserve accumulated reasoning and tool calls so a resumed session
        // ("continue") sees what was already explored and does not restart
        // project exploration from scratch. (Previously an unhandled exception
        // left only the user message in history with no record of tool calls or
        // reasoning.)
        const assistantMessage: ChatMessage = {
          role: 'assistant',
          content: `⚠️ ${error.message || 'An unexpected error occurred.'}`,
          reasoning: accumulatedReasoning.trim() || undefined,
          toolCalls: tabState.accumulatedToolCalls.map(tc => ({ toolName: tc.toolName, args: tc.args, result: tc.result })),
          timestamp: Date.now(),
        };
        tabState.history.push(assistantMessage);
        try {
          tabState.sessionState = this.currentAgentBridge.getSessionState();
          this.saveActiveTab();
          if (settings.agent.autoSaveConversation && this.historyManager) {
            await this.historyManager.save(this.activeTabId!, tabState.history, tabState.layer, tabState.sessionState);
          }
        } catch (saveErr) {
          this.log('Failed to save history after exception: ' + (saveErr as Error).message);
        }
      } else {
        // @anchor:agent-tasks-registry — record cancellation.
        this.updateTask(taskId, { status: 'cancelled', detail: 'Cancelled by user', progress: 100 });
      }
    } finally {
      this.isProcessing = false;
      // Fix B: guarantee the webview's spinner is dismissed on EVERY exit path
      // (early return, silent error, stream hang, future bug). Idempotent.
      this.sendToWebview({ command: 'processing_done', timestamp: Date.now() });
      if (this.cancelTokenSource) { this.cancelTokenSource.dispose(); this.cancelTokenSource = null; }
    }
  }

  private cleanResponseText(text: string): string {
    if (!text) return '';
    text = text.replace(/reasoning:\s*[\s\S]*?(?=\n\n|\n|EOS|[A-Z][a-z])/gi, '');
    text = text.replace(/^reasoning:.*$/gim, '');
    text = text.replace(/\bEOS\b\s*/g, '');
    text = text.replace(/tool_call:\s*\{[\s\S]*?\}(?=\n|$|tool_call:)/g, '');
    // @task:T23 — do NOT reduce a multi-paragraph answer to its longest
    // paragraph, and do not let the reasoning-strip regex consume the
    // concluding answer: the `[A-Z][a-z]` lookahead / single `\n` boundary
    // must stop at the reasoning block end, not eat body text after it
    // (that left result cards truncated to e.g. "into T41.").
    return text.trim();
  }

  /**
   * Dispose the current webview panel (if any) so the next showWebview() creates a
   * brand-new panel. This is required on new chat / resume because reassigning
   * webview.html with identical markup (same provider/model/settings) is treated as
   * a no-op by VS Code, leaving the previous conversation DOM intact.
   */
  private disposeWebview(): void {
    if (this.webviewPanel) {
      this.webviewPanel.dispose();
      this.webviewPanel = null;
    }
  }

  private showWebview(loadConversation: boolean = false): void {
    if (this.webviewPanel) {
      this.webviewPanel.webview.html = this.getWebviewContent();
      this.webviewPanel.reveal(vscode.ViewColumn.One);
      // @anchor:agent-tasks-registry — HTML reassignment rebuilds the webview
      // DOM, so the task list must be re-pushed or the panel renders empty.
      void this.sendTasksToWebview();
      if (loadConversation && this.activeTabId) {
        this.loadedConversationTimeout = setTimeout(() => { if (this.activeTabId) this.sendLoadedConversation(this.activeTabId); }, 500);
      }
      return;
    }
    this.webviewPanel = vscode.window.createWebviewPanel('i2visionAgent', 'i2-Vision Agent', vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.file(path.join(this.context.extensionPath, 'media'))]
    });
    // Attach message handler BEFORE setting HTML to avoid race condition where
    // webview sends messages (e.g., fetch_models on load) before handler is ready.
    this.webviewPanel.webview.onDidReceiveMessage(async (message) => {
      this.log('Webview message received: ' + message.command);
      switch (message.command) {
        case 'user_input':
          const currentFile = vscode.window.activeTextEditor?.document.uri.fsPath;
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          const relativePath = currentFile && workspaceRoot ? path.relative(workspaceRoot, currentFile) : undefined;
          await this.processUserInput(message.content, relativePath);
          break;
        case 'apply_changes': await this.handleApplyChanges(message.content); break;
        case 'copy_response': vscode.env.clipboard.writeText(message.content); vscode.window.showInformationMessage('Response copied to clipboard'); break;
        case 'stop_agent': await this.stopAgent(); break;
        case 'change_provider': await this.changeProvider(message.provider); break;
        case 'change_model': await this.changeModel(message.model); break;
        case 'change_thinking': await this.changeThinking(message.enabled); break;
        case 'change_search': await this.changeSearch(message.enabled); break;
        case 'change_reasoning_effort': await this.changeReasoningEffort(message.effort); break;
        case 'change_vision': await this.changeVision(message.enabled); break;
        case 'change_experimental_tools': await this.changeExperimentalTools(message.enabled); break;
        case 'fetch_models': await this.fetchAndSendModels(); break;
        case 'open_settings':
          try {
            this.log('Opening settings panel from webview...');
            const success = await vscode.commands.executeCommand('i2vision.settings');
            this.log('Settings command executed, result: ' + success);
          } catch (error: any) {
            this.log('Error opening settings: ' + error.message);
            vscode.window.showErrorMessage('Failed to open settings: ' + error.message);
          }
          break;
        case 'open_file':
          const viewColumn = message.viewColumn === 'beside' 
            ? vscode.ViewColumn.Beside 
            : vscode.ViewColumn.Active;
          try {
            let filePath = message.filePath;
            // Convert relative path to absolute if needed
            if (!path.isAbsolute(filePath)) {
              const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
              if (workspaceRoot) {
                filePath = path.join(workspaceRoot, filePath);
              }
            }
            const doc = await vscode.workspace.openTextDocument(filePath);
            await vscode.window.showTextDocument(doc, viewColumn);
          } catch (error: any) {
            this.log('Error opening file: ' + error.message);
            vscode.window.showErrorMessage('Failed to open file: ' + error.message);
          }
          break;
        case 'fetch_history': await this.sendHistoryToWebview(); break;
        // @anchor:task-tracker — tasks are loaded from disk; `fetch_tasks` triggers a reload.
        case 'fetch_tasks': {
          if (this.taskTracker) { await this.taskTracker.reload(); }
          this.broadcastTasks();
          break;
        }
        // Retained for backward compatibility with the old webview; rows are now
        // filtered by real frontmatter status, so this just re-broadcasts.
        case 'clear_completed_tasks': this.broadcastTasks(); break;
        case 'task_action': await this.handleTaskAction(message.action, message.taskId); break;
        case 'resume_conversation': await this.resumeConversationFromWebview(message.conversationId); break;
        case 'new_chat':
          const confirmNew = await vscode.window.showWarningMessage(
            'Start New Chat',
            { modal: true, detail: 'Starting a new chat will close the current conversation. Make sure it is saved.' },
            'New Chat',
            'Cancel'
          );
          if (confirmNew === 'New Chat') {
            // Cancel any pending loaded conversation timeout from old session
            if (this.loadedConversationTimeout) {
              clearTimeout(this.loadedConversationTimeout);
              this.loadedConversationTimeout = null;
            }
            if (this.isProcessing) {
              await this.stopAgent();
            }
            if (this.activeTabId) {
              await this.closeTab(this.activeTabId);
            }
            await this.createTab('code');
          }
          break;
        case 'confirm_delete':
          const result = await vscode.window.showWarningMessage(
            'Delete Conversation',
            { modal: true, detail: 'Are you sure you want to delete this conversation? This action cannot be undone.' },
            'Delete',
            'Cancel'
          );
          if (result === 'Delete') {
            await this.deleteConversationFromWebview(message.conversationId);
          }
          break;
        case 'delete_conversation': await this.deleteConversationFromWebview(message.conversationId); break;
        case 'bulk_delete_conversations': {
          const ids: string[] = Array.isArray(message.conversationIds) ? message.conversationIds : [];
          if (ids.length === 0) { break; }
          const confirm = await vscode.window.showWarningMessage(
            `Delete ${ids.length} Conversation${ids.length === 1 ? '' : 's'}`,
            { modal: true, detail: 'Are you sure you want to delete the selected conversations? This action cannot be undone.' },
            'Delete',
            'Cancel'
          );
          if (confirm === 'Delete' && this.historyManager) {
            const removed = await this.historyManager.deleteMany(ids);
            this.log(`Bulk deleted ${removed}/${ids.length} conversations`);
            await this.sendHistoryToWebview();
          }
          break;
        }
        default: this.log('Unknown message command: ' + message.command);
      }
    }, null, this.context.subscriptions);
    this.webviewPanel.webview.html = this.getWebviewContent();
    // @anchor:agent-tasks-registry — push the current registry into the fresh
    // panel so 'Agent Tasks' is populated immediately, not after a manual refresh.
    void this.sendTasksToWebview();
    if (loadConversation && this.activeTabId) {
      this.loadedConversationTimeout = setTimeout(() => { if (this.activeTabId) this.sendLoadedConversation(this.activeTabId); }, 500);
    }
    this.webviewPanel.onDidDispose(() => { this.webviewPanel = null; this.log('Webview panel disposed'); }, null, this.context.subscriptions);
  }

  // @anchor:task-tracker — the in-memory `agentTasks` registry has been removed. The Agent
  // Tasks panel is now a view over the disk-backed TaskTracker, with a live
  // activity overlay for the currently-running turn. See broadcastTasks().

  /**
   * Patch live activity for a bound task (tool/progress during a turn).
   * For real (disk-backed) task ids the change is also appended to the task
   * log; for synthetic `live-*` ids it stays in memory only. // @anchor:task-tracker
   */
  private updateTask(id: string, patch: { status?: string; tool?: string; progress?: number; detail?: string }): void {
    const { status, tool, progress, detail } = patch;
    const existing = this.liveActivity.get(id) ?? { startedAt: Date.now() };
    this.liveActivity.set(id, { ...existing, tool: tool ?? existing.tool, progress: progress ?? existing.progress });
    // Best-effort log to disk if this is a real task.
    if (this.taskTracker && !id.startsWith('live-')) {
      const t = this.taskTracker.get(id);
      if (t) {
        if (tool) {
          void this.taskTracker.appendLog(id, `[tool] ${tool}`).catch(() => {});
        }
        if (detail) {
          void this.taskTracker.appendLog(id, detail).catch(() => {});
        }
        if (typeof progress === 'number') {
          void this.taskTracker.setProgress(id, progress).catch(() => {});
        }
        if (status) {
          // Turn-level status (failed/cancelled/running) is an activity signal,
          // not a durable task status; only map terminal states to the tracker.
          if (status === 'done' || status === 'completed' || status === 'blocked') {
            void this.taskTracker.setStatus(id, status as any).catch(() => {});
          }
        }
      }
    }
    // Clear live activity for terminal states.
    if (status === 'failed' || status === 'cancelled' || status === 'completed' || status === 'done') {
      this.liveActivity.delete(id);
    }
    this.broadcastTasks();
  }

  /** @anchor:task-tracker — panel actions now act on the real tracker, not a log row. */
  private async handleTaskAction(action: string, taskId: string): Promise<void> {
    const tracker = this.taskTracker;
    if (!tracker) {
      await this.stopAgent();
      return;
    }
    switch (action) {
      case 'focus': {
        const t = tracker.get(taskId);
        if (t) {
          try {
            const doc = await vscode.workspace.openTextDocument(t.filePath);
            await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
          } catch (err: any) {
            this.log('open task failed: ' + err.message);
          }
        }
        break;
      }
      case 'promote':
        try { await tracker.promote(taskId); this.activeTaskId = taskId; } catch (err: any) { this.log('promote failed: ' + err.message); }
        break;
      case 'close':
        try { await tracker.close(taskId); if (this.activeTaskId === taskId) this.activeTaskId = null; } catch (err: any) { this.log('close failed: ' + err.message); }
        break;
      case 'cancel':
        await this.stopAgent();
        break;
      case 'refresh':
        await tracker.reload();
        break;
      default:
        break;
    }
    this.broadcastTasks();
  }

  private async sendTasksToWebview(): Promise<void> {
    try {
      this.broadcastTasks();
    } catch (error: any) {
      this.log('Error sending tasks: ' + error.message);
    }
  }

  // ---- Public task commands (wired to i2vision.tasks.* in extension.ts) @anchor:task-tracker ----

  /** Reload the task tracker from disk and refresh the panel. */
  public async refreshTasks(): Promise<void> {
    if (this.taskTracker) {
      await this.taskTracker.reload();
    }
    this.broadcastTasks();
  }

  /** Manually create a task candidate from a user prompt (title + optional why). */
  public async createTaskCandidate(): Promise<void> {
    if (!this.taskTracker) {
      vscode.window.showErrorMessage('Task tracker is not available in this workspace.');
      return;
    }
    const title = await vscode.window.showInputBox({
      prompt: 'Task candidate title',
      placeHolder: 'e.g. Add disk-backed task tracker',
      ignoreFocusOut: true,
    });
    if (!title || title.trim().length === 0) {
      return;
    }
    const why = await vscode.window.showInputBox({
      prompt: 'Why does this matter? (optional)',
      placeHolder: 'Short rationale recorded in the candidate markdown',
      ignoreFocusOut: true,
    });
    try {
      const candidate = await this.taskTracker.createCandidate({ title: title.trim(), why: why?.trim() });
      vscode.window.showInformationMessage(`Created task candidate ${candidate.id}.`);
      this.broadcastTasks();
    } catch (err: any) {
      vscode.window.showErrorMessage('Failed to create candidate: ' + err.message);
    }
  }

  /** Close a task: pick an active task and move it to tasks/done/. */
  public async closeTask(): Promise<void> {
    if (!this.taskTracker) {
      vscode.window.showErrorMessage('Task tracker is not available in this workspace.');
      return;
    }
    const active = this.taskTracker.listActive();
    if (active.length === 0) {
      vscode.window.showInformationMessage('No active tasks to close.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      active.map((t) => ({ label: `${t.id} — ${t.title}`, description: t.status, detail: t.filePath, id: t.id })),
      { placeHolder: 'Select a task to close (move to tasks/done/)' }
    );
    if (!picked) {
      return;
    }
    try {
      await this.taskTracker.close(picked.id);
      vscode.window.showInformationMessage(`Closed ${picked.id}.`);
      this.broadcastTasks();
    } catch (err: any) {
      vscode.window.showErrorMessage('Failed to close task: ' + err.message);
    }
  }

  /** Expose the tracker for command wiring (focus/promote). */
  public getTaskTracker() {
    return this.taskTracker;
  }

  private async sendHistoryToWebview(): Promise<void> {
    if (!this.historyManager) { this.sendToWebview({ command: 'history_list', conversations: [], groups: [] }); return; }
    try {
      const summaries = this.historyManager.listSummaries();
      const groups = ConversationHistoryManager.groupSummaries(summaries);
      const conversations = summaries.map(s => ({
        id: s.id,
        layer: s.layer,
        contextTitle: s.contextTitle,
        messageCount: s.messageCount,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        group: s.group
      }));
      this.sendToWebview({ command: 'history_list', conversations, groups });
    } catch (error: any) {
      this.log('Error fetching history: ' + error.message);
      this.sendToWebview({ command: 'history_list', conversations: [], groups: [], error: error.message });
    }
  }

  private async resumeConversationFromWebview(conversationId: string): Promise<void> {
    try {
      this.log('Resuming conversation: ' + conversationId);
      if (this.isProcessing) {
        await this.stopAgent();
      }
      if (this.activeTabId) {
        await this.closeTab(this.activeTabId);
      }
      // Create new tab with saved conversation
      await this.resumeConversation(conversationId);
      // Get context title from saved conversation
      const saved = await this.historyManager?.load(conversationId);
      const contextTitle = saved?.contextTitle || 'Untitled';
      // Send loaded conversation after a delay to ensure webview is ready
      this.loadedConversationTimeout = setTimeout(() => {
        if (this.activeTabId) {
          this.sendLoadedConversation(this.activeTabId);
          this.sendToWebview({ command: 'conversation_resumed', conversationId, contextTitle });
        }
      }, 500);
    } catch (error: any) {
      this.log('Error resuming conversation: ' + error.message);
      this.sendToWebview({ command: 'error', error: 'Failed to resume conversation: ' + error.message });
    }
  }

  private async deleteConversationFromWebview(conversationId: string): Promise<void> {
    try {
      if (!this.historyManager) throw new Error('History manager not available');
      await this.historyManager.delete(conversationId);
      this.log('Deleted conversation: ' + conversationId);
      await this.sendHistoryToWebview();
      this.sendToWebview({ command: 'conversation_deleted', conversationId });
    } catch (error: any) {
      this.log('Error deleting conversation: ' + error.message);
      this.sendToWebview({ command: 'error', error: 'Failed to delete conversation: ' + error.message });
    }
  }

  private async changeProvider(provider: string): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing provider to ' + provider + ' for ' + tabState.layer + ' agent...');
    try {
      this.agentProvider.clearConfigCache();
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.provider = provider;
      // First model the provider offers — the same list the dropdown shows, so
      // the picker and the agent never disagree about the current model.
      // (`@anchor:selected-model-routing`)
      const offered = await this.fetchProviderModels(provider);
      const profileDefault = getProviderProfile(provider).defaultModel;
      const defaultModel = offered.length === 0
        ? profileDefault
        : (offered.includes(profileDefault) ? profileDefault : offered[0]);
      agentConfig.model.id = defaultModel;
      await this.agentProvider.updateConfig(tabState.layer, { provider, model: defaultModel });

      // The bridge holds the same config object, but its cached capabilities,
      // rate limiter and session manager belong to the previous provider.
      // (`@anchor:selected-model-routing`)
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ provider, id: defaultModel });
        this.currentAgentBridge.reload();
        this.log('AgentBridge config updated: provider=' + provider + ', model=' + defaultModel);
      }

      // Reconfigure context meter for new provider
tabState.contextMeter.configure(provider, defaultModel, getProviderProfile(provider)?.maxContextLength ?? agentConfig.model.contextLength);
      this.log('Context meter reconfigured for ' + provider + ' / ' + defaultModel);

      // The session manager is (re)built per provider. Switched providers get a
      // manager for the new URL; going back to ollama clears it so the bridge
      // falls back to its local default. (`@anchor:provider-list`)
      {
        const { createSessionManager, resolveProviderBaseUrl } = require('./SessionManager');
        const extension = vscode.extensions.getExtension('i2vision') as any;
        const settings = AgentSettingsManager.getInstance(extension?.extensionContext).getSettings();

        // Only providers whose profile declares server-side sessions get a
        // session manager, and it is pointed at the URL that provider actually
        // uses — no provider-name ladder here. (`@anchor:session-manager-routing`)
        const providerUrl = resolveProviderBaseUrl(provider, settings);
        const newSessionMgr = createSessionManager(provider, providerUrl);
        if (this.currentAgentBridge) {
          this.currentAgentBridge.setSessionManager(newSessionMgr);
        }
        this.log('Session manager reconfigured: ' + newSessionMgr.name);
      }

      this.log('Provider changed to ' + provider);
      vscode.window.showInformationMessage('Provider changed to ' + provider);
      const profile = getProviderProfile(provider);
      this.sendToWebview({ 
        command: 'provider_changed', 
        provider, 
        model: defaultModel,
        thinkingEnabled: agentConfig.model.thinkingEnabled ?? false,
        searchEnabled: agentConfig.model.searchEnabled ?? false,
        reasoningEffort: agentConfig.model.reasoningEffort ?? 'high',
        visionEnabled: agentConfig.model.vision ?? false,
        experimentalToolsEnabled: agentConfig.model.experimentalToolsEnabled ?? true,
        capabilities: profile.capabilities
      });
    } catch (error: any) {
      this.log('Error changing provider: ' + error.message);
      vscode.window.showErrorMessage('Failed to change provider: ' + error.message);
    }
  }

  private async changeModel(model: string): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing model to ' + model + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.id = model;
      await this.agentProvider.updateConfig(tabState.layer, { provider: agentConfig.model.provider, model });
      // The running bridge is the one that issues the next LLM call; without
      // this push it keeps the model it was created with.
      // (`@anchor:selected-model-routing`)
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ id: model });
        this.currentAgentBridge.reload();
      }
tabState.contextMeter.configure(agentConfig.model.provider, model, getProviderProfile(agentConfig.model.provider)?.maxContextLength ?? agentConfig.model.contextLength);
      this.log('Model changed to ' + model);
      // Re-send the list so the dropdown's current entry is the one the agent
      // actually uses (the picker also re-adds an unlisted id under a label).
      // (`@anchor:selected-model-routing`)
      await this.fetchAndSendModels();
      this.sendToWebview({ command: 'model_changed', model });
    } catch (error: any) {
      this.log('Error changing model: ' + error.message);
      vscode.window.showErrorMessage('Failed to change model: ' + error.message);
    }
  }

  /**
   * Persist a provider model setting to the JSON settings store so it survives
   * session resume. loadConfigForLayer applies JSON overrides on top of YAML,
   * so without this a stale JSON value can clobber a UI toggle.
   */
  private async persistProviderModelSetting(providerId: string, updates: Record<string, any>): Promise<void> {
    await this.settingsManager.updateSettings({
      providers: { [providerId]: { model: updates } }
    } as any);
  }

  private async changeThinking(enabled: boolean): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing reasoning enabled to ' + enabled + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.thinkingEnabled = enabled;
      await this.agentProvider.updateConfig(tabState.layer, { thinkingEnabled: enabled });
      await this.persistProviderModelSetting(agentConfig.model.provider, { thinkingEnabled: enabled });
      if (this.currentAgentBridge) {
        // A user toggle is authoritative from now on — carry that alongside
        // the value, otherwise the provider's default can win again.
        this.currentAgentBridge.updateConfig({ thinkingEnabled: enabled, thinkingExplicit: true });
      }
      this.sendToWebview({ command: 'thinking_changed', enabled });
    } catch (error: any) {
      this.log('Error changing reasoning: ' + error.message);
    }
  }

  private async changeSearch(enabled: boolean): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    // Guard: only allow enabling search when the provider has a usable search backend.
    // `client` executor (kilo) renders web_search via the real tool loop; `server`/`proxy`
    // handle it server-side; `none` / undefined means no search at all. Enabling the
    // toggle for a provider without a backend produces synthetic cards with the user's
    // message as the query instead of real search results.
    if (enabled) {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      const profile = getProviderProfile(agentConfig.model.provider);
      if (getSearchExecutor(profile) === 'none') {
        vscode.window.showErrorMessage('Web search is not available for this provider.');
        return;
      }
    }
    this.log('Changing search_enabled to ' + enabled + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.searchEnabled = enabled;
      agentConfig.model.searchExplicit = true;
      await this.agentProvider.updateConfig(tabState.layer, { searchEnabled: enabled });
      await this.persistProviderModelSetting(agentConfig.model.provider, { searchEnabled: enabled });
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ searchEnabled: enabled, searchExplicit: true });
      }
      this.sendToWebview({ command: 'search_changed', enabled });
    } catch (error: any) {
      this.log('Error changing search: ' + error.message);
    }
  }

  private async changeReasoningEffort(effort: string): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing reasoning_effort to ' + effort + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.reasoningEffort = effort;
      agentConfig.model.reasoningEffortExplicit = true;
      await this.agentProvider.updateConfig(tabState.layer, { reasoningEffort: effort });
      await this.persistProviderModelSetting(agentConfig.model.provider, { reasoningEffort: effort });
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ reasoningEffort: effort, reasoningEffortExplicit: true });
      }
      this.sendToWebview({ command: 'reasoning_effort_changed', effort });
    } catch (error: any) {
      this.log('Error changing reasoning effort: ' + error.message);
    }
  }

  private async changeVision(enabled: boolean): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing vision to ' + enabled + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.vision = enabled;
      agentConfig.model.visionExplicit = true;
      await this.agentProvider.updateConfig(tabState.layer, { vision: enabled });
      await this.persistProviderModelSetting(agentConfig.model.provider, { visionEnabled: enabled });
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ vision: enabled, visionExplicit: true });
      }
      this.sendToWebview({ command: 'vision_changed', enabled });
    } catch (error: any) {
      this.log('Error changing vision: ' + error.message);
    }
  }

  private async changeExperimentalTools(enabled: boolean): Promise<void> {
    if (!this.activeTabId) { vscode.window.showErrorMessage('No active agent tab'); return; }
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) { vscode.window.showErrorMessage('Active tab not found'); return; }
    this.log('Changing experimental_supported_tools enforcement to ' + enabled + ' for ' + tabState.layer + ' agent...');
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      agentConfig.model.experimentalToolsEnabled = enabled;
      await this.agentProvider.updateConfig(tabState.layer, { experimentalToolsEnabled: enabled });
      await this.persistProviderModelSetting(agentConfig.model.provider, { experimentalToolsEnabled: enabled });
      if (this.currentAgentBridge) {
        this.currentAgentBridge.updateConfig({ experimentalToolsEnabled: enabled } as any);
      }
      this.sendToWebview({ command: 'experimental_tools_changed', enabled });
    } catch (error: any) {
      this.log('Error changing experimental_supported_tools: ' + error.message);
    }
  }

  private async fetchAndSendModels(): Promise<void> {
    if (!this.activeTabId) return;
    const tabState = this.tabs.get(this.activeTabId);
    if (!tabState) return;
    try {
      const agentConfig = this.agentProvider.getConfig(tabState.layer);
      const providerId = agentConfig.model.provider;
      let models = await this.fetchProviderModels(providerId);
      const profile = getProviderProfile(providerId);
      this.sendToWebview({ 
        command: 'models_list', 
        models, 
        currentModel: agentConfig.model.id, 
        currentProvider: providerId,
        reasoningEffort: agentConfig.model.reasoningEffort ?? 'high',
        visionEnabled: agentConfig.model.vision ?? false,
        searchEnabled: agentConfig.model.searchEnabled ?? false,
        experimentalToolsEnabled: agentConfig.model.experimentalToolsEnabled ?? true,
        capabilities: profile.capabilities
      });
    } catch (error: any) {
      this.log('Error fetching models: ' + error.message);
      this.sendToWebview({ command: 'models_list', models: [], currentModel: '', currentProvider: '', error: error.message });
    }
  }

  /**
   * Model ids for the picker. A provider's settings JSON wins: every
   * `modelProfiles` entry becomes one picker entry, identified by its `id`
   * (falling back to its `model`). The profile id — not the wire model — is the
   * identity, because several profiles may send the same wire model to
   * different endpoints/gateways. A provider with no `modelProfiles` uses its
   * profile's fixed `models` list; a profile without one discovers its models
   * at runtime (Ollama, the 3dllm proxy). An explicitly empty list means no
   * picker. (`@anchor:provider-list`) (`@anchor:selected-model-routing`)
   */
  private async fetchProviderModels(providerId: string): Promise<string[]> {
    const profile = getProviderProfile(providerId);

    // First, use the profiles the settings JSON declares for this provider.
    // `modelProfiles` is an array in the file and a JSON string in the panel,
    // so both forms are parsed the same way the Settings view parses them.
    // (`@anchor:provider-list`)
    const declared: string[] = [];
    let hasDeclaredProfiles = false;
    try {
      const providerConfig = (this.settingsManager.getSettings().providers as any)?.[providerId];
      if (providerConfig?.modelProfiles !== undefined) {
        hasDeclaredProfiles = true;
        const ids = new Set<string>();
        for (const entry of parseModelProfiles(providerConfig.modelProfiles)) {
          const id = [entry.id, entry.model].find(
            (value): value is string => typeof value === 'string' && value.trim().length > 0
          );
          if (id) {
            ids.add(id.trim());
          }
        }
        declared.push(...ids);
      }
    } catch (error) {
      // If settings access fails, fall through to profile.models
      this.log('Warning: Failed to load model profiles from settings: ' + (error instanceof Error ? error.message : String(error)));
    }

    if (declared.length > 0) {
      return declared;
    }
    if (hasDeclaredProfiles) {
      // Never let an unreadable/malformed `modelProfiles` masquerade as "no
      // profiles declared": say why the hardcoded list is used instead.
      this.log(`modelProfiles for ${providerId} declared no model ids; using the provider profile list`);
    }

    // Fallback to hardcoded profile.models
    if (profile.models) {
      return [...profile.models];
    }
    switch (profile.id) {
      case 'ollama':
        return this.fetchOllamaModels();
      case '3dllm':
        return this.fetchThreeDLlmModels();
      default:
        return [];
    }
  }

  private async fetchOllamaModels(): Promise<string[]> {
    return new Promise<string[]>((resolve, reject) => {
      const http = require('http');
      const req = http.get('http://localhost:11434/api/tags', (res: any) => {
        let data = '';
        res.on('data', (chunk: string) => data += chunk);
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            resolve((parsed.models || []).map((m: any) => m.name));
          } catch (e) { reject(new Error('Failed to parse Ollama response')); }
        });
      });
      req.on('error', (e: any) => reject(e));
      req.setTimeout(5000, () => { req.destroy(); reject(new Error('Ollama timeout')); });
    });
  }

  private async fetchThreeDLlmModels(): Promise<string[]> {
    try {
      const extension = vscode.extensions.getExtension('i2vision') as any;
      const settings = AgentSettingsManager.getInstance(extension?.extensionContext).getSettings();
      const url = settings.proxy.baseUrl;
      const response = await fetch(`${url}/v1/models`);
      if (!response.ok) {
        this.log(`3D LLM models fetch failed: ${response.status}`);
        return ['deepseek-chat'];
      }
      const data = await response.json() as any;
      if (data.data && Array.isArray(data.data)) {
        const models = data.data.map((m: any) => m.id).filter((id: string) => typeof id === 'string');
        this.log(`Fetched ${models.length} 3D LLM models: ${models.join(', ')}`);
        return models.length > 0 ? models : ['deepseek-chat'];
      }
      return ['deepseek-chat'];
    } catch (error: any) {
      this.log(`3D LLM models fetch error: ${error.message}`);
      return ['deepseek-chat'];
    }
  }

  private sendToWebview(message: any): void {
    if (this.webviewPanel) this.webviewPanel.webview.postMessage(message);
  }

  private getWebviewContent(): string {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'Unknown';
    const workspaceName = path.basename(workspaceRoot);

    let currentProvider = 'ollama';
    let currentModel = 'llama3.2:3b';
    let thinkingEnabled = false;
    let searchEnabled = false;
    let reasoningEffort = 'high';
    let visionEnabled = false;
    if (this.activeTabId) {
      const tabState = this.tabs.get(this.activeTabId);
      if (tabState) {
        const config = this.agentProvider.getConfig(tabState.layer);
        currentProvider = config.model.provider;
        currentModel = config.model.id;
        thinkingEnabled = config.model.thinkingEnabled ?? false;
        searchEnabled = config.model.searchEnabled ?? false;
        reasoningEffort = config.model.reasoningEffort ?? 'high';
        visionEnabled = config.model.vision ?? false;
      }
    }
    const settings = this.settingsManager.getSettings();
    const streamingEnabled = settings.streaming.enabled;
    const showThinking = settings.streaming.showThinkingIndicator;
    // The provider picker is generated from the provider inventory instead of
    // being a static option list, so every supported provider (including the
    // official DeepSeek API) appears without touching the HTML.
    // (`@anchor:provider-list`)
    const currentProviderKey = AGENT_TAB_PROVIDER_KEYS[currentProvider] ?? currentProvider;
    const providerOptions = buildProviderOptions(currentProviderKey);
    // Only offer the toggles the active provider can honour (`@anchor:provider-list`).
    const toggleSupport = JSON.stringify(buildToggleSupport());

    // Read HTML template from file
    const templatePath = path.join(this.context.extensionPath, 'resources', 'agent-tab.html');
    let html = fs.readFileSync(templatePath, 'utf8');

    // Replace placeholders
    html = html.replace(/{workspaceName}/g, workspaceName);
    html = html.replace(/{workspacePath}/g, workspaceRoot);
    html = html.replace(/{currentProvider}/g, currentProvider);
    html = html.replace(/{currentModel}/g, currentModel);
    html = html.replace(/{providerOptions}/g, providerOptions);
    html = html.replace(/{streamingEnabled}/g, String(streamingEnabled));
    html = html.replace(/{showThinking}/g, String(showThinking));
    html = html.replace(/{thinkingChecked}/g, thinkingEnabled ? 'checked' : '');
    html = html.replace(/{searchChecked}/g, searchEnabled ? 'checked' : '');
    // Reasoning effort dropdown selected options
    html = html.replace(/{reasoningEffortLow}/g, reasoningEffort === 'low' ? 'selected' : '');
    html = html.replace(/{reasoningEffortHigh}/g, reasoningEffort === 'high' ? 'selected' : '');
    html = html.replace(/{reasoningEffortMax}/g, reasoningEffort === 'max' ? 'selected' : '');
    html = html.replace(/{visionChecked}/g, visionEnabled ? 'checked' : '');
    // Must be replaced LAST and after every other substitution: an unreplaced
    // `{placeholder}` inside the script block is a JS syntax error that kills
    // every handler in the webview (Send button included).
    // (`@anchor:provider-list`)
    html = html.replace(/{toggleSupport}/g, toggleSupport);

    return html;
  }

  private async handleApplyChanges(content: string): Promise<void> {
    vscode.window.showInformationMessage('Apply changes not yet implemented');
  }

  async closeTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (tab) {
      if (this.historyManager && tab.history.length > 0) {
        await this.historyManager.save(tabId, tab.history, tab.layer, tab.sessionState);
        this.log('Saved conversation history for ' + tabId + ' (' + tab.history.length + ' messages)');
      }
      tab.agent.dispose();
      this.tabs.delete(tabId);
      if (this.activeTabId === tabId) this.activeTabId = null;
      this.log('Closed tab ' + tabId);
    }
  }

  async resumeConversation(conversationId: string): Promise<string> {
    this.log('Resuming conversation: ' + conversationId);
    return await this.createTab('vision', conversationId);
  }

  async listConversations(): Promise<string[]> {
    if (!this.historyManager) return [];
    return this.historyManager.list();
    await this.enforceHistoryLimit();
  }
}
