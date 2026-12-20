/**
 * ConversationHistoryManager - Persists agent conversations to JSON files
 *
 * Simple, file-based storage for conversation history.
 * Saves to .vision-ai/history/{tabId}.json
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Chat message in conversation history
 */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: {
    toolName: string;
    args: Record<string, any>;
    result?: string;
  }[];
  reasoning?: string;
  timestamp: number;
}

/**
 * Session state that persists across agent recreation
 */
export interface AgentSessionState {
  visitedPaths: string[];
  searchCache: Array<{
    query: string;
    results: any[];
    timestamp: number;
    workspaceRoot: string;
  }>;
  resolvedDomain?: {
    primaryDomain: string;
    confidence: number;
    suggestedDirectories: string[];
    rationale?: string;
  };
  workingDirectory?: string;
  toolFilter?: 'all' | 'action_only';
  forceActionMode?: boolean;
  failedSearchCount?: number;
  lastSearchPattern?: string;

  /** Provider-specific session state (e.g. 3D LLM proxy session) */
  proxySession?: {
    id: string | null;
    messageCount: number;
    createdAt: number;
    accountId: string | null;
    continuityCounter: number;
    retryAttempts: number;
  };

  /** Last known token usage for context meter restoration */
  lastTokenUsage?: { prompt: number; completion: number; total: number };

  /** Serialized SessionManager state for restoration */
  sessionManagerState?: object;

  /** State-machine phase at save time (e.g. EXPLORING, REASONING, IDLE). */
  agentState?: string;

  /** Key state-machine context counters to restore on resume. */
  stateContext?: {
    consecutiveTextOnly: number;
    consecutiveReasoning: number;
    consecutiveActionViolations: number;
    explorationTurns: number;
    iteration: number;
    intentType?: string;
    taskDescription?: string;
    inSearchLoop?: boolean;
  };
}

/**
 * Time-bucket key used to group conversations in the history list.
 */
export type HistoryGroupKey = 'today' | 'yesterday' | 'lastWeek' | 'older';

/**
 * Lightweight summary of a saved conversation (no messages payload).
 */
export interface ConversationSummary {
  id: string;
  contextTitle: string;
  layer: string;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  group: HistoryGroupKey;
}

/**
 * A named bucket of conversations for rendering grouped history.
 */
export interface HistoryGroup {
  key: HistoryGroupKey;
  label: string;
  conversations: ConversationSummary[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Classify a timestamp into a history group.
 * - today: since local midnight today
 * - yesterday: the previous calendar day
 * - lastWeek: within the last 7 days (excluding today/yesterday)
 * - older: anything older
 */
export function classifyHistoryGroup(timestamp: number, now: number = Date.now()): HistoryGroupKey {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - DAY_MS;
  const weekMs = todayMs - 6 * DAY_MS;
  if (timestamp >= todayMs) return 'today';
  if (timestamp >= yesterdayMs) return 'yesterday';
  if (timestamp >= weekMs) return 'lastWeek';
  return 'older';
}

export const HISTORY_GROUP_LABELS: Record<HistoryGroupKey, string> = {
  today: 'Last day',
  yesterday: 'Previous day',
  lastWeek: 'Last week',
  older: 'Older'
};

const HISTORY_GROUP_ORDER: HistoryGroupKey[] = ['today', 'yesterday', 'lastWeek', 'older'];

/**
 * Saved conversation data structure
 */
export interface SavedConversation {
  id: string;
  workspace: string;
  layer: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  contextTitle?: string;
  sessionState?: AgentSessionState;
}

/**
 * Manages conversation persistence to JSON files
 */
export class ConversationHistoryManager {
  private storageDir: string;
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.storageDir = path.join(workspaceRoot, '.vision-ai', 'history');
    if (!fs.existsSync(this.storageDir)) {
      fs.mkdirSync(this.storageDir, { recursive: true });
    }
  }

  /**
   * Save conversation to JSON file
   */
  async save(tabId: string, messages: ChatMessage[], layer: string, sessionState?: AgentSessionState): Promise<void> {
    const contextTitle = this.extractContextTitle(messages);
    const filePath = path.join(this.storageDir, `${tabId}.json`);
    const data: SavedConversation = {
      id: tabId,
      // Absolute workspace path (not just the folder name) so a resumed
      // conversation can be validated against the active workspace; storing
      // only the name let history/sessionState leak across projects.
      workspace: this.workspaceRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || 'unknown',
      layer,
      messages,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      contextTitle,
      sessionState
    };
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  }

  /**
   * Extract context title from first user message
   */
  private extractContextTitle(messages: ChatMessage[]): string {
    const firstUserMessage = messages.find(m => m.role === 'user');
    if (!firstUserMessage?.content) return 'Untitled';
    const content = firstUserMessage.content.trim();
    // Take first 50 characters or first line, whichever is shorter
    const title = content.split('\n')[0].substring(0, 50);
    return title.length > 50 ? title + '...' : title;
  }

  /**
   * Load conversation from JSON file
   */
  async load(tabId: string): Promise<SavedConversation | null> {
    const filePath = path.join(this.storageDir, `${tabId}.json`);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const content = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(content) as SavedConversation;
  }

  /**
   * List all saved conversation IDs
   */
  async list(): Promise<string[]> {
    if (!fs.existsSync(this.storageDir)) {
      return [];
    }
    return fs.readdirSync(this.storageDir)
      .filter(file => file.endsWith('.json'))
      .map(file => file.replace('.json', ''));
  }

  /**
   * Delete a conversation
   */
  async delete(tabId: string): Promise<void> {
    const filePath = path.join(this.storageDir, `${tabId}.json`);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  /**
   * Bulk delete conversations by id. Returns the number of files removed.
   */
  async deleteMany(tabIds: string[]): Promise<number> {
    let removed = 0;
    for (const tabId of tabIds) {
      const filePath = path.join(this.storageDir, `${tabId}.json`);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Delete every conversation belonging to a history group. Returns count removed.
   */
  async deleteGroup(group: HistoryGroupKey): Promise<number> {
    const summaries = this.listSummaries();
    const ids = summaries.filter(s => s.group === group).map(s => s.id);
    return this.deleteMany(ids);
  }

  /**
   * Load lightweight summaries for all saved conversations, newest first.
   */
  listSummaries(): ConversationSummary[] {
    if (!fs.existsSync(this.storageDir)) return [];
    const now = Date.now();
    const summaries: ConversationSummary[] = [];
    for (const file of fs.readdirSync(this.storageDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = fs.readFileSync(path.join(this.storageDir, file), 'utf-8');
        const data = JSON.parse(raw) as SavedConversation;
        const updatedAt = data.updatedAt || data.createdAt || 0;
        summaries.push({
          id: data.id || file.replace('.json', ''),
          contextTitle: data.contextTitle || this.extractContextTitle(data.messages || []),
          layer: data.layer || 'unknown',
          messageCount: (data.messages || []).length,
          createdAt: data.createdAt || updatedAt,
          updatedAt,
          group: classifyHistoryGroup(updatedAt, now)
        });
      } catch {
        // Skip malformed files rather than breaking the whole list.
      }
    }
    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  }

  /**
   * Group a set of summaries into ordered time buckets.
   */
  static groupSummaries(summaries: ConversationSummary[]): HistoryGroup[] {
    const buckets = new Map<HistoryGroupKey, ConversationSummary[]>();
    for (const s of summaries) {
      const arr = buckets.get(s.group) || [];
      arr.push(s);
      buckets.set(s.group, arr);
    }
    return HISTORY_GROUP_ORDER
      .filter(key => (buckets.get(key) || []).length > 0)
      .map(key => ({
        key,
        label: HISTORY_GROUP_LABELS[key],
        conversations: buckets.get(key) as ConversationSummary[]
      }));
  }

  /**
   * Convenience: list all conversations grouped by last day / prev. day / last week / older.
   */
  listGrouped(): HistoryGroup[] {
    return ConversationHistoryManager.groupSummaries(this.listSummaries());
  }
}
