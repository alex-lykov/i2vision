/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * SettingsPanel - VSCode webview panel for agent settings
 * 
 * Provides a UI for configuring agent options:
 * - Streaming settings
 * - Terminal behavior
 * - Build configuration
 * - UI preferences
 * - Agent behavior
 * - Model settings
 */

import * as vscode from 'vscode';
import { AgentSettingsManager, AgentSettings, validateSettings } from './AgentSettings';

export class SettingsPanel {
  private static currentPanel: SettingsPanel | undefined;
  private static readonly viewType = 'i2visionSettings';
  
  private readonly panel: vscode.WebviewPanel;
  private readonly context: vscode.ExtensionContext;
  private readonly settingsManager: AgentSettingsManager;
  private disposables: vscode.Disposable[] = [];
  
  private constructor(context: vscode.ExtensionContext, settingsManager: AgentSettingsManager) {
    this.context = context;
    this.settingsManager = settingsManager;
    
    this.panel = vscode.window.createWebviewPanel(
      SettingsPanel.viewType,
      'i2-Vision Agent Settings',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.file(context.extensionPath)
        ]
      }
    );
    
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(async (message) => {
      switch (message.type) {
        case 'saveSettings':
          await this.handleSaveSettings(message.settings);
          break;
          
        case 'resetSettings':
          await this.handleResetSettings();
          break;
          
        case 'exportSettings':
          this.handleExportSettings();
          break;
          
        case 'importSettings':
          this.handleImportSettings(message.settings);
          break;
          
        case 'requestImportSettings':
          await this.handleRequestImportSettings();
          break;
          
        case 'closePanel':
          this.dispose();
          break;
      }
    }, null, this.disposables);
    this.updateWebview();
  }
  
  /**
   * Show settings panel
   */
  public static show(context: vscode.ExtensionContext): void {
    const settingsManager = AgentSettingsManager.getInstance(context);
    
    if (SettingsPanel.currentPanel) {
      SettingsPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      return;
    }
    
    SettingsPanel.currentPanel = new SettingsPanel(context, settingsManager);
  }
  
  /**
   * Update webview content
   */
  private updateWebview(): void {
    const settings = this.settingsManager.getSettings();
    
    this.panel.webview.html = this.getHtmlContent(settings);
  }
  
  /**
   * Handle save settings
   */
  private async handleSaveSettings(newSettings: Partial<AgentSettings>): Promise<void> {
    // Validate settings
    const validation = validateSettings(newSettings);
    
    if (!validation.valid) {
      vscode.window.showErrorMessage(`Invalid settings: ${validation.errors.join(', ')}`);
      return;
    }
    
    await this.settingsManager.updateSettings(newSettings);
    vscode.window.showInformationMessage('i2-Vision settings saved successfully');
  }
  
  /**
   * Handle reset settings
   */
  private async handleResetSettings(): Promise<void> {
    const confirm = await vscode.window.showWarningMessage(
      'Reset all settings to defaults?',
      { modal: true },
      'Reset'
    );
    
    if (confirm === 'Reset') {
      await this.settingsManager.resetToDefaults();
      this.updateWebview();
    }
  }
  
  /**
   * Handle export settings
   */
  private handleExportSettings(): void {
    const settings = this.settingsManager.getSettings();
    const settingsJson = JSON.stringify(settings, null, 2);
    
    vscode.env.clipboard.writeText(settingsJson);
    vscode.window.showInformationMessage('Settings copied to clipboard');
  }
  
  /**
   * Handle import settings
   */
  private handleImportSettings(newSettings: AgentSettings): void {
    const validation = validateSettings(newSettings);
    
    if (!validation.valid) {
      vscode.window.showErrorMessage(`Invalid settings: ${validation.errors.join(', ')}`);
      return;
    }
    
    this.settingsManager.updateSettings(newSettings);
    this.updateWebview();
  }
  
  /**
   * Handle request to import settings (shows input box on extension host)
   */
  private async handleRequestImportSettings(): Promise<void> {
    const input = await vscode.window.showInputBox({
      prompt: 'Paste settings JSON',
      placeHolder: '{"streaming": {...}}'
    });
    
    if (input) {
      try {
        const settings = JSON.parse(input);
        this.handleImportSettings(settings);
      } catch (e) {
        vscode.window.showErrorMessage('Invalid JSON');
      }
    }
  }
  
  /**
   * Get HTML content for webview
   */
  private getHtmlContent(settings: AgentSettings): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>i2-Vision Agent Settings</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      padding: 0;
      line-height: 1.6;
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    
    .settings-sidebar {
      position: fixed;
      right: 0;
      top: 0;
      bottom: 0;
      width: 450px;
      background: var(--vscode-sideBar-background);
      border-left: 1px solid var(--vscode-sideBar-border);
      transform: translateX(0);
      transition: transform 0.2s ease;
      z-index: 100;
      display: flex;
      flex-direction: column;
      box-shadow: -2px 0 8px rgba(0,0,0,0.3);
    }
    
    .settings-header {
      padding: 12px 16px;
      border-bottom: 1px solid var(--vscode-sideBar-border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: var(--vscode-sideBarSectionHeader-background);
      flex: 0 0 auto;
    }
    
    .settings-title {
      font-weight: 600;
      font-size: 0.95em;
      color: var(--vscode-sideBarSectionHeader-foreground);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    
    .settings-close-btn {
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 4px;
      cursor: pointer;
      color: var(--vscode-foreground);
      transition: all 0.2s ease;
      font-size: 1.2em;
    }
    
    .settings-close-btn:hover {
      background: var(--vscode-toolbar-hoverBackground);
      border-color: var(--vscode-input-border);
    }
    
    .settings-content {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
    }
    
    .settings-footer {
      padding: 12px 16px;
      border-top: 1px solid var(--vscode-sideBar-border);
      background: var(--vscode-sideBarSectionHeader-background);
      flex: 0 0 auto;
    }
    
    h1 {
      font-size: 1.3em;
      margin-bottom: 16px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--vscode-editorWidget-border);
    }
    
    h2 {
      font-size: 1.1em;
      margin: 16px 0 10px 0;
      color: var(--vscode-foreground);
      font-weight: 600;
    }
    
    h2:first-child {
      margin-top: 0;
    }
    
    .section {
      background-color: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-editorWidget-border);
      border-radius: 6px;
      padding: 12px;
      margin-bottom: 12px;
    }
    
    .setting-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 0;
      border-bottom: 1px solid var(--vscode-editorWidget-border);
    }
    
    .setting-row:last-child {
      border-bottom: none;
    }
    
    .setting-label {
      flex: 1;
    }
    
    .setting-description {
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      margin-top: 2px;
    }
    
    .setting-control {
      flex: 0 0 180px;
    }
    
    input[type="text"],
    input[type="number"],
    select {
      width: 100%;
      padding: 5px 8px;
      border: 1px solid var(--vscode-input-border);
      border-radius: 4px;
      background-color: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      font-family: var(--vscode-font-family);
      font-size: 0.85em;
    }
    
    input[type="checkbox"] {
      width: 16px;
      height: 16px;
      cursor: pointer;
    }
    
    input[type="range"] {
      width: 100%;
      cursor: pointer;
    }
    
    .range-value {
      text-align: right;
      font-size: 0.75em;
      color: var(--vscode-descriptionForeground);
      margin-top: 2px;
    }
    
    .button-row {
      display: flex;
      gap: 8px;
      justify-content: flex-end;
    }
    
    .btn {
      padding: 6px 14px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-family: var(--vscode-font-family);
      font-size: 0.85em;
      font-weight: 500;
      transition: all 0.2s ease;
    }
    
    .btn-primary {
      background-color: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    
    .btn-primary:hover {
      background-color: var(--vscode-button-hoverBackground);
    }
    
    .btn-secondary {
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    
    .btn-secondary:hover {
      opacity: 0.9;
    }
    
    .btn-danger {
      background-color: var(--vscode-errorForeground);
      color: white;
    }
    
    .btn-danger:hover {
      opacity: 0.9;
    }
    
    .toast {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      padding: 10px 20px;
      background-color: var(--vscode-notifications-background);
      color: var(--vscode-notifications-foreground);
      border-radius: 6px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
      z-index: 1000;
      animation: slideIn 0.3s ease;
      font-size: 0.85em;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    
    @keyframes slideIn {
      from {
        transform: translateX(-50%) translateY(100%);
        opacity: 0;
      }
      to {
        transform: translateX(-50%) translateY(0);
        opacity: 1;
      }
    }
  </style>
</head>
<body>
  <div class="settings-sidebar">
    <div class="settings-header">
      <span class="settings-title">
        <span>&#9881;</span> i2-Vision Agent Settings
      </span>
      <button class="settings-close-btn" onclick="closeSettings()" title="Close">&#10005;</button>
    </div>
    <div class="settings-content">
  
  <div class="settings-footer">
    <div class="button-row">
      <button class="btn btn-primary" onclick="saveSettings()">💾 Save</button>
      <button class="btn btn-secondary" onclick="exportSettings()">📤 Export</button>
      <button class="btn btn-secondary" onclick="importSettings()">📥 Import</button>
      <button class="btn btn-danger" onclick="resetSettings()">🔄 Reset</button>
    </div>
  </div>
</div>
  
  <script>
    const vscode = acquireVsCodeApi();
    
    // Update range value displays
    document.querySelectorAll('input[type="range"]').forEach(input => {
      input.addEventListener('input', (e) => {
        const valueDisplay = e.target.nextElementSibling;
        if (valueDisplay && valueDisplay.classList.contains('range-value')) {
          const value = e.target.value;
          if (e.target.id.includes('DelayMs')) {
            valueDisplay.textContent = \`\${value / 1000}s\`;
          } else if (e.target.id.includes('timeoutSeconds')) {
            valueDisplay.textContent = \`\${value}s\`;
          } else {
            valueDisplay.textContent = value;
          }
        }
      });
    });
    
    function saveSettings() {
      const settings = {
        streaming: {
          enabled: document.getElementById('streaming.enabled').checked,
          chunkSize: parseInt(document.getElementById('streaming.chunkSize').value),
          chunkDelayMs: parseInt(document.getElementById('streaming.chunkDelayMs').value),
          showThinkingIndicator: document.getElementById('streaming.showThinkingIndicator').checked
        },
        terminal: {
          showOutputInWebview: document.getElementById('terminal.showOutputInWebview').checked,
          autoCloseDelayMs: parseInt(document.getElementById('terminal.autoCloseDelayMs').value),
          preserveTerminals: document.getElementById('terminal.preserveTerminals').checked,
          maxTerminalHistory: parseInt(document.getElementById('terminal.maxTerminalHistory').value),
          mode: document.getElementById('terminal.mode').value
        },
        build: {
          timeoutSeconds: parseInt(document.getElementById('build.timeoutSeconds').value),
          captureOutput: document.getElementById('build.captureOutput').checked,
          showErrorsProminently: document.getElementById('build.showErrorsProminently').checked,
          extractFileReferences: document.getElementById('build.extractFileReferences').checked
        },
        ui: {
          showTokenUsage: document.getElementById('ui.showTokenUsage').checked,
          showDuration: document.getElementById('ui.showDuration').checked,
          showToolCards: document.getElementById('ui.showToolCards').checked,
          collapseOldToolCards: document.getElementById('ui.collapseOldToolCards').checked,
          maxVisibleToolCards: parseInt(document.getElementById('ui.maxVisibleToolCards').value),
          theme: document.getElementById('ui.theme').value
        },
        agent: {
          maxIterations: parseInt(document.getElementById('agent.maxIterations').value),
          maxConsecutiveToolCalls: parseInt(document.getElementById('agent.maxConsecutiveToolCalls').value),
          enableLoopDetection: document.getElementById('agent.enableLoopDetection').checked,
          autoSaveConversation: document.getElementById('agent.autoSaveConversation').checked,
          conversationHistoryLimit: parseInt(document.getElementById('agent.conversationHistoryLimit').value)
        },
        model: {
          defaultProvider: document.getElementById('model.defaultProvider').value,
          defaultModel: document.getElementById('model.defaultModel').value,
          contextLength: parseInt(document.getElementById('model.contextLength').value),
          maxOutputTokens: parseInt(document.getElementById('model.maxOutputTokens').value),
          temperature: parseFloat(document.getElementById('model.temperature').value),
          topP: parseFloat(document.getElementById('model.topP').value)
        },
        advanced: {
          debugLogging: document.getElementById('advanced.debugLogging').checked,
          logToolCalls: document.getElementById('advanced.logToolCalls').checked,
          logLLMRequests: document.getElementById('advanced.logLLMRequests').checked,
          enableExperimentalFeatures: document.getElementById('advanced.enableExperimentalFeatures').checked
        },
        prompt: {
          coreRulesEnabled: document.getElementById('prompt.coreRulesEnabled').checked,
          projectContextEnabled: document.getElementById('prompt.projectContextEnabled').checked,
          toolProtocolEnabled: document.getElementById('prompt.toolProtocolEnabled').checked,
          coreRulesText: document.getElementById('prompt.coreRulesText').value,
          projectContextText: document.getElementById('prompt.projectContextText').value
        }
      };
      
      vscode.postMessage({ type: 'saveSettings', settings });
      showToast('Settings saved!');
    }
    
    function resetSettings() {
      vscode.postMessage({ type: 'resetSettings' });
    }
    
    function exportSettings() {
      vscode.postMessage({ type: 'exportSettings' });
    }
    
    function importSettings() {
      vscode.postMessage({ type: 'requestImportSettings' });
    }
    
    function closeSettings() {
      vscode.postMessage({ type: 'closePanel' });
    }
    
    function showToast(message) {
      const toast = document.createElement('div');
      toast.className = 'toast';
      toast.textContent = message;
      document.body.appendChild(toast);
      
      setTimeout(() => {
        toast.remove();
      }, 3000);
    }
    
    window.addEventListener('message', (event) => {
      const message = event.data;
      if (message.type === 'settingsUpdated') {
        showToast('Settings updated');
      }
    });
  </script>
</body>
</html>`;
  }
  
  /**
   * Dispose panel
   */
  public dispose(): void {
    SettingsPanel.currentPanel = undefined;
    this.panel.dispose();
    
    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}