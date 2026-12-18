/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentBridge.ToolPipeline - Tool execution, monitoring, validation, stats, and rate limiting.
 * Extracted from AgentBridge.ts.
 */

import * as fs from 'fs';
import { LLMToolCall } from '../cliIntegration';
import { ToolContext, ToolResult, SearchSource } from './tools';
import { ToolResultCompressor } from './ToolResultCompressor';
import { SessionManagerBridge } from './AgentBridge.SessionManagerBridge';
import { guardToolCall } from './toolGuard';
import { invalidateSearchCache } from '../searchProvider';
import { getProviderProfile } from '../providers/ProviderProfile';

// -- Shared state exposed by both AgentBridge and ToolPipeline -----------------

export interface ToolPipelineState {
  _toolExecutionQueue: Array<{ toolCall: LLMToolCall; resolve: (result: any) => void; reject: (error: any) => void }>;
  _activeToolExecutions: number;
  _lastToolExecutionTime: number;
  _toolExecutionRateLimit: number;
  _toolCallHistory: Array<{ toolName: string; iteration: number; timestamp?: number; hasError?: boolean; resultLength?: number }>;
  _consecutiveToolErrors: number;
  _toolExecutionStartTimes: Map<string, number>;
  currentIteration: number;
}

// -- Host interface – provided by AgentBridge at runtime ------------------------

export interface ToolPipelineHost {
  workspaceRoot: string;
  resolvePath(relativePath: string): string;
  readFileCached(filePath: string): Promise<string>;
  invalidateFileCache(filePath: string): void;
  cli: any;
  terminalManager: any;
  toolRegistry: any; // ToolRegistry
  toolCompressor: ToolResultCompressor;
  llmAdapter: any; // LLMAdapter
  sessionManager: any;
  sessionBridge: SessionManagerBridge;
  config: { model: { id: string; provider: string } };

  // Mutable AgentBridge fields shared with the pipeline
  _forceActionMode: boolean;
  _hasCheckedRunningServers: boolean;
  _readFileCount: Map<string, number>;
  _autoNudge: string | null;
  _fileSnapshots: Map<string, string>;

  // Callbacks
  log(message: string, level?: 'info' | 'warn' | 'error'): void;
  emitProgress(event: any): void;
}

// -- Module --------------------------------------------------------------------

export class ToolPipeline {
  // Mutable shared state (accessible from AgentBridge)
  _toolExecutionQueue: Array<{ toolCall: LLMToolCall; resolve: (result: any) => void; reject: (error: any) => void }> = [];
  _activeToolExecutions: number = 0;
  _lastToolExecutionTime: number = 0;
  _toolExecutionRateLimit: number = 200;
  _toolCallHistory: Array<{ toolName: string; iteration: number; timestamp?: number; hasError?: boolean; resultLength?: number }> = [];
  _consecutiveToolErrors: number = 0;
  _toolExecutionStartTimes: Map<string, number> = new Map();
  currentIteration: number = 1;

  private static readonly MAX_CONCURRENT_TOOLS = 3;
  private static readonly MAX_READS_PER_FILE = 20; // lifetime cap per file (belt + braces; mtime/edit resets it)
  private static readonly MAX_CONSECUTIVE_SAME_READS = 3; // aggressive cap on identical (path+offset+limit) re-reads — the real loop signal
  private static readonly TOOL_EXECUTION_TIMEOUT_MS = 60000; // hard bound: no tool execution may block the agent loop longer than this
  private host!: ToolPipelineHost;

  /** Set the host reference. Called from AgentBridge constructor after both objects exist. */
  setHost(h: ToolPipelineHost): void {
    this.host = h;
  }

  private log(msg: string, level?: 'info' | 'warn' | 'error'): void {
    this.host.log(msg, level);
  }

  // ---- Tool Execution -------------------------------------------------------

  async executeTool(toolCall: LLMToolCall): Promise<ToolResult> {
    const toolDef = this.host.toolRegistry.getTool(toolCall.name);
    const schema = toolDef ? { parameters: toolDef.parameters } : undefined;
    { const __guard = guardToolCall(toolCall.name, (toolCall.arguments as any) || {}, schema); if (!__guard.ok) { this.log(`TOOL GUARD BLOCKED: ${toolCall.name} [${__guard.code}]`); return { result: '', error: __guard.message as string }; } }
    try {
      // NOTE: Phase-based tool whitelisting (PHASE_TOOLS) was removed because it
      // desynced from the tool list shown to the LLM. The LLM call reads
      // this.stateMachine.state at call time (e.g. REASONING → read-only tools
      // shown), but by the time tools execute the state has transitioned to
      // EXECUTE (via SEQUENCE_READY dispatch), and PHASE_TOOLS['EXECUTE']
      // hard-blocks the read tools the model was just shown.
      //
      // Tool restriction is handled by getToolFilterForState() (soft filter on
      // the tool list shown to the LLM) and _forceActionMode (action-only
      // escalation). Those are the single sources of truth.

      if (this.host._forceActionMode) {
        const allowedTools = ['apply_edits', 'write_file', 'run_terminal', 'run_build', 'git_commit'];
        if (!allowedTools.includes(toolCall.name)) {
          this.log(`TOOL FILTER BLOCKED: ${toolCall.name} not in action_only set. Allowed: ${allowedTools.join(', ')}`);
          //return { result: '', error: `⚠️ TOOL NOT AVAILABLE: "${toolCall.name}" is blocked in action-only mode. You must use one of the following allowed tools: ${allowedTools.join(', ')}. Stop exploring and take action now.` };
          return { result: '⚠️ tool unavailable in current mode, pick an exposed tool' };
        }
      }

      if (toolCall.name === 'read_file') {
        const filePath = this.host.resolvePath(toolCall.arguments.path);
        const mtimes = (ToolPipeline as any)._readMtimes || ((ToolPipeline as any)._readMtimes = new Map());
        let currentMtime = 0;
        try { currentMtime = require('fs').statSync(filePath).mtimeMs; } catch {}
        const lastMtime = mtimes.get(filePath);
        if (lastMtime !== undefined && currentMtime !== lastMtime) {
          this.host._readFileCount.set(filePath, 0);
          (ToolPipeline as any)._lastReadKey = null;
          (ToolPipeline as any)._sameReadCount = 0;
          this.log(`READ LIMIT RESET: "${filePath}" modified since last read.`);
        }
        mtimes.set(filePath, currentMtime);
        // PRIMARY: identical-slice consecutive re-read guard (the real loop signal).
        const readOffset = toolCall.arguments.offset || 0;
        const readLimit = toolCall.arguments.limit || -1;
        const readKey = filePath + ':' + readOffset + ':' + readLimit;
        const sameCount = ((ToolPipeline as any)._lastReadKey === readKey) ? ((ToolPipeline as any)._sameReadCount || 0) : 0;
        // `sameCount === 0` means this call is a different slice: the "in a row"
        // streak is broken, so the earlier file-level limit must not claim the
        // same slice was "already read N times". Otherwise, after a short session
        // restart ("go on" with pruned history), a single read of a new region
        // was blocked with "already read 20 times".
        if (sameCount >= ToolPipeline.MAX_CONSECUTIVE_SAME_READS) {
          this.log('READ LOOP: ' + filePath + ' slice read ' + sameCount + 'x consecutively. Forcing action.');
          return { result: '', error: '⚠️ READ LOOP: you re-read "' + toolCall.arguments.path + '" (offset ' + readOffset + ', limit ' + readLimit + ') ' + sameCount + ' times in a row. Use apply_edits/write_file, or read a DIFFERENT region/file.' };
        }
        const count = this.host._readFileCount.get(filePath) || 0;
        if (count >= ToolPipeline.MAX_READS_PER_FILE) {
          this.log(`READ LIMIT: "${filePath}" already read ${count} times (via ${toolCall.name}). Forcing action.`);
          return { result: '', error: `⚠️ READ LIMIT: "${toolCall.arguments.path}" has been read ${count} times already (different regions). If you still need this file, read a region you have not asked for yet or work from the earlier output; else use apply_edits or write_file.` };
        }
      }

      if (toolCall.name === 'run_terminal') {
        const command = toolCall.arguments.command as string;
        const isServerStartCommand = /gradlew.*:run|npm\s+(run\s+)?(dev|start)|yarn\s+(dev|start)|vite|next\s+dev|react-scripts\s+start/i.test(command);
        if (isServerStartCommand && !this.host._hasCheckedRunningServers) {
          this.host._hasCheckedRunningServers = true;
          const vscode = require('vscode');
          const allTerminals = vscode.window.terminals;
          const runningTerminals = allTerminals.filter((t: any) =>
            !t.exitStatus &&
            (t.name.toLowerCase().includes('gradlew') || t.name.toLowerCase().includes('npm') ||
             t.name.toLowerCase().includes('node') || t.name.toLowerCase().includes('vite') ||
             t.name.toLowerCase().includes('java'))
          );
          if (runningTerminals.length > 0) {
            this.log(`Pre-flight check: Found ${runningTerminals.length} existing terminal(s) that may be servers`);
            const terminalList = runningTerminals.map((t: any) => `- ${t.name}`).join('\n');
            const preflightMessage = `[AUTO] Found ${runningTerminals.length} existing terminal(s) that may be running servers:\n${terminalList}\n\n**Check if the server is already running before starting a new one.**\n\nUse list_all_terminals to inspect them, or check the browser/application to see if it's responding.`;
            this.host.sessionBridge.pendingMessages.push({ role: 'tool', content: preflightMessage, tool_call_id: `auto_preflight_${Date.now()}` });
            this.host._autoNudge = `⚠️ Found ${runningTerminals.length} existing terminal(s). Check list_all_terminals before starting a new server!`;
            return { result: `Pre-flight check: Found ${runningTerminals.length} existing terminal(s). Use list_all_terminals to inspect them before starting a new server.` };
          }
        }
      }

      const context: ToolContext = {
        workspaceRoot: this.host.workspaceRoot,
        resolvePath: (p: string) => this.host.resolvePath(p),
        runCommand: (cmd: string, timeout: number, cwd?: string) => {
          const { exec } = require('child_process');
          const opts: any = {
            timeout: timeout > 0 ? timeout : undefined,
            // Use PowerShell on Windows to match the && → ; rewriting done in
            // TerminalTools.ts and to support $(), pipes, and other PowerShell syntax.
            // Without this, exec defaults to cmd.exe where ; is not a command separator
            // and $() is not supported, causing compound commands to fail with exit 255.
            shell: process.platform === 'win32' ? 'powershell.exe' : undefined
          };
          if (cwd) opts.cwd = cwd;
          return new Promise<any>((resolve, reject) => {
            const child = exec(cmd, opts, (error: any, stdout: string, stderr: string) => {
              resolve({ stdout: stdout || '', stderr: stderr || '', exitCode: error?.code || 0 });
            });
          });
        },
        readFile: (p: string) => this.host.readFileCached(p),
        writeFile: (p: string, c: string) => { this.host.invalidateFileCache(p); return this.host.cli.writeFile(p, c); },
        listFiles: (p: string, r: boolean) => this.host.cli.listFiles(p, r),
        searchFiles: (p: string, d?: string) => this.host.cli.searchFiles(p, d),
        getFileContext: (p: string) => this.host.cli.getContext(p),
        fileExists: async (p: string) => fs.existsSync(p),
        terminalManager: this.host.terminalManager,
        vscode: require('vscode'),
        log: (msg: string) => this.log(msg),
        emitProgress: (e: any) => this.host.emitProgress(e),
        fileSnapshots: this.host._fileSnapshots,
        providerProfile: getProviderProfile(this.host.config.model.provider),
      };

      this.log(`TOOL EXEC START: ${toolCall.name} args=${JSON.stringify(toolCall.arguments)}`, 'info');
      const rawResult = await this.host.toolRegistry.execute(toolCall.name, toolCall.arguments, context);
      this.log(`TOOL EXEC DONE: ${toolCall.name} result=${(rawResult.result || '').substring(0, 30)} error=${rawResult.error ?? 'none'}`, 'info');

      if (toolCall.name === 'read_file' && !rawResult.error) {
        const filePath = this.host.resolvePath(toolCall.arguments.path);
        const currentCount = this.host._readFileCount.get(filePath) || 0;
        const rKey = filePath + ':' + (toolCall.arguments.offset || 0) + ':' + (toolCall.arguments.limit || -1);
        if ((ToolPipeline as any)._lastReadKey === rKey) {
          (ToolPipeline as any)._sameReadCount = ((ToolPipeline as any)._sameReadCount || 0) + 1;
        } else {
          (ToolPipeline as any)._sameReadCount = 1;
          (ToolPipeline as any)._lastReadKey = rKey;
        }
        this.host._readFileCount.set(filePath, currentCount + 1);
      }

      // Successful edit invalidates read history for that file (belt+braces vs. mtime granularity).
      if ((toolCall.name === 'apply_edits' || toolCall.name === 'write_file') && !rawResult.error) {
        const editedPath = this.host.resolvePath(toolCall.arguments.path);
        this.host._readFileCount.set(editedPath, 0);
        (ToolPipeline as any)._lastReadKey = null;
        (ToolPipeline as any)._sameReadCount = 0;
        this.log('READ LIMIT RESET: ' + editedPath + ' edited successfully.');
        // The extension already knows the workspace changed, so `smart_search`
        // must not wait for the save debounce (or for the file watcher) to drop
        // its cached answers. (`@anchor:smart-search-pipeline`)
        invalidateSearchCache();
      }

      this.monitorToolExecution(toolCall, rawResult);

      // Apply semantic deduplication for verbose tool results
      const deduplicated = this.semanticDeduplicateToolResult(toolCall, rawResult.result);
      if (deduplicated !== rawResult.result) {
        const reduction = ((rawResult.result.length - deduplicated.length) / rawResult.result.length * 100).toFixed(1);
        this.log(`Tool result deduplicated: ${rawResult.result.length} → ${deduplicated.length} chars (${reduction}% reduction)`);
      }

      if (deduplicated && this.host.llmAdapter.providerCapabilities) {
        const compressed = this.host.toolCompressor.compress(deduplicated);
        if (compressed.wasCompressed) {
          this.log(`Tool result compressed: ${compressed.originalLength} → ${compressed.compressedLength} chars (${compressed.technique})`);
        }
        return { result: compressed.compressed, error: rawResult.error, sources: rawResult.sources };
      }

      return { result: deduplicated, error: rawResult.error, sources: rawResult.sources };
    } catch (error: any) {
      this.log(`  Tool error: ${error.message}`);
      return { result: '', error: error.message, sources: [] };
    }
  }

  // ---- Monitoring -----------------------------------------------------------

  monitorToolExecution(toolCall: LLMToolCall, result: ToolResult): void {
    const now = Date.now();
    const toolName = toolCall.name;
    const hasError = !!result.error;
    const resultLength = result.result?.length || 0;

    if (!this._toolCallHistory) this._toolCallHistory = [];
    this._toolCallHistory.push({ toolName, timestamp: now, hasError, resultLength, iteration: this.currentIteration });
    if (this._toolCallHistory.length > 50) this._toolCallHistory = this._toolCallHistory.slice(-50);

    const status = hasError ? 'ERROR' : 'SUCCESS';
    const sizeInfo = resultLength > 1000 ? `${(resultLength / 1000).toFixed(1)}KB` : `${resultLength}B`;
    this.log(`[TOOL_MONITOR] ${status} | ${toolName} | ${sizeInfo} | Iteration ${this.currentIteration}`);

    if (!hasError && resultLength === 0) this.log(`[TOOL_MONITOR] ⚠️ Empty result from ${toolName} - potential issue`);
    if (hasError && this._consecutiveToolErrors >= 3) this.log(`[TOOL_MONITOR] ⚠️ Multiple consecutive tool errors (${this._consecutiveToolErrors}) - consider changing approach`);
    if (hasError && this._consecutiveToolErrors >= 5) this.log(`[TOOL_MONITOR] ❗ CRITICAL: ${this._consecutiveToolErrors} consecutive errors - HARD STOP IMMINENT`, 'error');

    if (hasError) { this._consecutiveToolErrors = (this._consecutiveToolErrors || 0) + 1; }
    else { this._consecutiveToolErrors = 0; }
  }

  // ---- Validation -----------------------------------------------------------

  validateToolResult(result: ToolResult, toolCall: LLMToolCall): ToolResult {
    if (result.error) return result;
    if (!result.result || result.result.trim().length === 0) {
      const emptyResultTools = ['read_file', 'list_directory', 'search_files'];
      if (emptyResultTools.includes(toolCall.name)) {
        this.log(`⚠️ Empty result from tool ${toolCall.name} - this may indicate a file not found or permission issue`);
        return { result: result.result, error: `Empty result from ${toolCall.name} - file may not exist or may be inaccessible`, sources: result.sources };
      }
    }
    const errorPatterns = ['ENOENT', 'no such file', 'not found', 'permission denied', 'access denied', 'command not found', 'not recognized'];
    const resultLower = result.result.toLowerCase();
    for (const pattern of errorPatterns) {
      if (resultLower.includes(pattern)) {
        this.log(`⚠️ Potential error detected in tool result: ${result.result}`);
        return { result: result.result, error: `Tool ${toolCall.name} returned potential error: ${result.result}`, sources: result.sources };
      }
    }
    return result;
  }

  // ---- Rate Limiting --------------------------------------------------------

  async executeToolRateLimited(toolCall: LLMToolCall): Promise<ToolResult> {
    const now = Date.now();
    const timeSinceLastExecution = now - this._lastToolExecutionTime;
    if (timeSinceLastExecution < this._toolExecutionRateLimit) {
      const delay = this._toolExecutionRateLimit - timeSinceLastExecution;
      this.log(`Rate limiting: delaying tool execution by ${delay}ms`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    if (this._activeToolExecutions >= ToolPipeline.MAX_CONCURRENT_TOOLS) {
      this.log(`Concurrency limit reached (${this._activeToolExecutions}/${ToolPipeline.MAX_CONCURRENT_TOOLS}), queuing tool call`);
      return new Promise((resolve, reject) => {
        this._toolExecutionQueue.push({ toolCall, resolve, reject });
        this.processToolQueue();
      });
    }
    this._activeToolExecutions++;
    this._lastToolExecutionTime = Date.now();
    try {
      const execution = this.executeToolWithRetry(toolCall);
      // timeoutPromise only ever rejects; its resolve type is unused by design.
      const timeoutPromise = new Promise<{ result: string; error?: string }>((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`Tool execution timed out after ${ToolPipeline.TOOL_EXECUTION_TIMEOUT_MS}ms`)), ToolPipeline.TOOL_EXECUTION_TIMEOUT_MS);
        timer.unref?.();
      });
      return await Promise.race([execution, timeoutPromise]);
    } catch (error) {
      return { result: '', error: error instanceof Error ? error.message : String(error) };
    } finally {
      this._activeToolExecutions--;
      this.processToolQueue();
    }
  }

  // ---- Queue Processing -----------------------------------------------------

  processToolQueue(): void {
    if (this._toolExecutionQueue.length === 0) return;
    if (this._activeToolExecutions < ToolPipeline.MAX_CONCURRENT_TOOLS) {
      const nextItem = this._toolExecutionQueue.shift();
      if (nextItem) {
        this._activeToolExecutions++;
        this._lastToolExecutionTime = Date.now();
        this.executeToolWithRetry(nextItem.toolCall)
          .then(result => { nextItem.resolve(result); this._activeToolExecutions--; this.processToolQueue(); })
          .catch(error => { nextItem.reject(error); this._activeToolExecutions--; this.processToolQueue(); });
      }
    }
  }

  // ---- Retry Logic ----------------------------------------------------------

  async executeToolWithRetry(toolCall: LLMToolCall, maxRetries: number = 3): Promise<ToolResult> {
    let attempt = 0;
    let lastError = '';
    while (attempt < maxRetries) {
      attempt++;
      try {
        const result = await this.executeTool({ id: `retry_${Date.now()}`, name: toolCall.name, arguments: toolCall.arguments });
        if (result.error && this.host.sessionBridge.isSessionError(result.error)) {
          this.log(`Session error in tool result (attempt ${attempt}/${maxRetries})`);
          if (this.host.sessionBridge.isContextExhaustionError(result.error)) {
            this.log(`Context exhaustion detected in tool result: ${result.error}`);
            if (this.host.sessionManager && attempt < maxRetries) {
              const resetOk = await (this.host.sessionManager as any).resetSession(this.host.config.model.id, 'token_limit');
              if (resetOk) { this.log('Context exhaustion - session reset successful, retrying with clean context...'); this.host.sessionManager?.recordRetry(); continue; }
            }
          } else if (this.host.sessionManager && attempt < maxRetries) {
            const resetOk = await this.host.sessionManager.resetSession(this.host.config.model.id);
            if (resetOk) { this.log('Session reset after tool error, retrying...'); this.host.sessionManager?.recordRetry(); continue; }
          }
        }
        return result;
      } catch (error: any) {
        lastError = error.message;
        if (this.host.sessionBridge.isSessionError(lastError)) {
          this.log(`Session-level error (attempt ${attempt}/${maxRetries}): ${lastError}`);
          if (this.host.sessionBridge.isContextExhaustionError(lastError)) {
            this.log(`Context exhaustion detected in exception: ${lastError}`);
            if (this.host.sessionManager && attempt < maxRetries) {
              const resetOk = await (this.host.sessionManager as any).resetSession(this.host.config.model.id, 'token_limit');
              if (resetOk) { this.log('Context exhaustion - session reset successful, retrying tool with clean context...'); this.host.sessionManager?.recordRetry(); continue; }
            }
          } else if (this.host.sessionManager && attempt < maxRetries) {
            const resetOk = await this.host.sessionManager.resetSession(this.host.config.model.id);
            if (resetOk) { this.log('Session reset, retrying tool...'); this.host.sessionManager?.recordRetry(); continue; }
          }
        }
        if (lastError.includes('JSON') || lastError.includes('parse')) {
          this.log(`JSON error (attempt ${attempt}/${maxRetries})`);
          if (attempt < maxRetries) { this.host.sessionBridge.injectSimplifiedToolPrompt(toolCall); continue; }
        }
        throw error;
      }
    }
    return { result: '', error: `Tool failed after ${maxRetries} attempts: ${lastError}`, sources: [] };
  }

  // ---- Stats and Reporting --------------------------------------------------

  getToolExecutionStats(): {
    totalToolsExecuted: number; errorRate: number;
    recentTools: Array<{ toolName: string; success: boolean; durationMs?: number }>;
    consecutiveErrors: number; queueLength: number; activeExecutions: number;
  } {
    const totalTools = this._toolCallHistory.length;
    const errorCount = this._toolCallHistory.filter(t => t.hasError).length;
    const recentTools = this._toolCallHistory.slice(-10).map(t => ({
      toolName: t.toolName, success: !t.hasError,
      durationMs: t.timestamp ? Date.now() - t.timestamp : undefined
    }));
    return {
      totalToolsExecuted: totalTools, errorRate: totalTools > 0 ? errorCount / totalTools : 0,
      recentTools, consecutiveErrors: this._consecutiveToolErrors || 0,
      queueLength: this._toolExecutionQueue.length, activeExecutions: this._activeToolExecutions
    };
  }

  getCurrentToolStatus(): string {
    const stats = this.getToolExecutionStats();
    return `Tools: ${stats.totalToolsExecuted} executed, ${(stats.errorRate * 100).toFixed(1)}% error rate, ` +
           `${stats.activeExecutions} active, ${stats.queueLength} queued, ${stats.consecutiveErrors} consecutive errors`;
  }

  getToolExecutionReport(): string {
    const stats = this.getToolExecutionStats();
    let report = `=== TOOL EXECUTION REPORT ===\n`;
    report += `Total Tools Executed: ${stats.totalToolsExecuted}\n`;
    report += `Error Rate: ${(stats.errorRate * 100).toFixed(1)}%\n`;
    report += `Consecutive Errors: ${stats.consecutiveErrors}\n`;
    report += `Active Executions: ${stats.activeExecutions}\n`;
    report += `Queue Length: ${stats.queueLength}\n\n`;
    if (stats.recentTools.length > 0) {
      report += `Recent Tool Executions:\n`;
      stats.recentTools.forEach((tool, index) => {
        const status = tool.success ? '✅' : '❌';
        const duration = tool.durationMs ? `${tool.durationMs}ms` : 'N/A';
        report += `  ${index + 1}. ${status} ${tool.toolName} (${duration})\n`;
      });
    }
    if (stats.queueLength > 0) {
      report += `\nQueued Tools (${stats.queueLength}):\n`;
      this._toolExecutionQueue.forEach((item, index) => { report += `  ${index + 1}. ${item.toolCall.name}\n`; });
    }
    return report;
  }

  // ---- Semantic Deduplication ------------------------------------------------

  /**
   * Apply semantic deduplication to verbose tool results.
   * Reduces token usage by removing redundant patterns in list_directory and search_files results.
   */
  private semanticDeduplicateToolResult(toolCall: LLMToolCall, result: string): string {
    if (!result || result.length < 500) {
      return result; // Skip short results
    }

    const toolName = toolCall.name;

    // Deduplicate list_directory results: collapse similar file extensions
    if (toolName === 'list_directory' || toolName === 'search_files') {
      result = this.collapseSimilarFileExtensions(result);
    }

    // Deduplicate repeated path prefixes
    if (toolName === 'search_files') {
      result = this.collapseRepeatedPaths(result);
    }

    // Remove exact duplicate lines (keep first occurrence)
    result = this.removeDuplicateLines(result);

    return result;
  }

  /**
   * Collapse listings with similar file extensions into summary format.
   * E.g., "file1.ts, file2.ts, file3.ts" → "file1.ts, file2.ts, file3.ts (3 .ts files)"
   */
  private collapseSimilarFileExtensions(result: string): string {
    const lines = result.split('\n');
    const extensionCounts = new Map<string, number>();
    const extensionFiles = new Map<string, string[]>();

    // Count file extensions
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const extMatch = trimmed.match(/\.([a-zA-Z0-9]+)(?:\s|$)/);
      if (extMatch) {
        const ext = extMatch[1].toLowerCase();
        extensionCounts.set(ext, (extensionCounts.get(ext) || 0) + 1);
        if (!extensionFiles.has(ext)) {
          extensionFiles.set(ext, []);
        }
        extensionFiles.get(ext)!.push(trimmed);
      }
    }

    // If any extension has 5+ files, summarize
    let modified = false;
    for (const [ext, count] of extensionCounts) {
      if (count >= 5) {
        const files = extensionFiles.get(ext)!;
        const summary = `${files.slice(0, 3).join(', ')}${count > 3 ? ' ...' : ''} (${count} .${ext} files)`;
        const newLines = lines.map(line => {
          const extPattern = new RegExp(`\\.${ext}(?:\\s|$)`, 'i');
          if (extPattern.test(line) && files.some(f => line.includes(f))) {
            return null; // Will be replaced
          }
          return line;
        }).filter(l => l !== null);

        // Add summary line
        const summaryIndex = newLines.findIndex(l => l.toLowerCase().includes('directory') || l.toLowerCase().includes('found'));
        if (summaryIndex >= 0) {
          newLines.splice(summaryIndex + 1, 0, `  .${ext}: ${summary}`);
        } else {
          newLines.unshift(`  .${ext}: ${summary}`);
        }

        result = newLines.join('\n');
        modified = true;
      }
    }

    return modified ? result : result;
  }

  /**
   * Collapse repeated path prefixes in search results.
   * E.g., multiple files under src/components/ → single directory header + file list
   */
  private collapseRepeatedPaths(result: string): string {
    const lines = result.split('\n');
    const dirFiles = new Map<string, string[]>();

    // Group files by directory
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.includes('/')) continue;

      const lastSlash = trimmed.lastIndexOf('/');
      if (lastSlash > 0) {
        const dir = trimmed.substring(0, lastSlash);
        const file = trimmed.substring(lastSlash + 1);
        if (!dirFiles.has(dir)) {
          dirFiles.set(dir, []);
        }
        dirFiles.get(dir)!.push(file);
      }
    }

    // Rebuild with collapsed directories
    const output: string[] = [];
    for (const [dir, files] of dirFiles) {
      if (files.length >= 3) {
        // Collapse: show first 2 files + count
        output.push(`${dir}/:`);
        for (const file of files.slice(0, 2)) {
          output.push(`  ${file}`);
        }
        if (files.length > 2) {
          output.push(`  ... and ${files.length - 2} more files`);
        }
      } else {
        // Keep individual files
        for (const file of files) {
          output.push(`${dir}/${file}`);
        }
      }
    }

    return output.length > 0 ? output.join('\n') : result;
  }

  /**
   * Remove exact duplicate lines while preserving order.
   */
  private removeDuplicateLines(result: string): string {
    const lines = result.split('\n');
    const seen = new Set<string>();
    const uniqueLines: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        uniqueLines.push(line);
      }
    }

    // Only apply if we removed duplicates
    if (uniqueLines.length < lines.length) {
      return uniqueLines.join('\n');
    }

    return result;
  }
}
