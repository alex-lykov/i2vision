/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// SettingsStore - MVVM store for agent settings
// Provides loading, persistence, and reactive updates.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {AgentSettings, DEFAULT_SETTINGS} from '../../AgentSettings';
import {reconcileProviderSettings} from '../../../providers/ProviderProfile';

export class SettingsStore {
  private settings: AgentSettings;
  private settingsPath: string;
  private onDidChangeEmitter: vscode.EventEmitter<Partial<AgentSettings>>;
  private watcher: vscode.FileSystemWatcher | undefined;
  private reloadDebounceTimer: NodeJS.Timeout | undefined;

  constructor(context: vscode.ExtensionContext) {
    this.settingsPath = this.getSettingsPath(context);
    this.onDidChangeEmitter = new vscode.EventEmitter<Partial<AgentSettings>>();
    this.settings = { ...DEFAULT_SETTINGS };
    this.load();
    this.setupFileWatcher();
  }

  /** Event for external listeners */
  get onDidChange(): vscode.Event<Partial<AgentSettings>> {
    return this.onDidChangeEmitter.event;
  }

  private getSettingsPath(context: vscode.ExtensionContext): string {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      return path.join(context.storagePath || context.extensionPath, 'i2-vision-settings.json');
    }
    return path.join(workspaceRoot, '.vscode', 'i2-vision-settings.json');
  }

  private load(): void {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const content = fs.readFileSync(this.settingsPath, 'utf-8');
        const user = JSON.parse(content);
        this.settings = this.reconcile(this.deepMerge(this.settings, user));
      }
    } catch (e: any) {
      console.error('SettingsStore load error:', e.message);
    }
  }

  /**
   * Align `providers.<id>` with what `PROVIDER_PROFILES` declares and persist
   * the result. The settings JSON is the second place a provider's model is
   * declared; without this a model id the profile retired (or an alias the
   * proxy only still accepts as deprecated) survives in the file and in the
   * Settings panel. (`@anchor:provider-settings-reconcile`)
   */
  private reconcile(settings: AgentSettings): AgentSettings {
    try {
      const result = reconcileProviderSettings(settings as unknown as Record<string, unknown>);
      if (result.changedProviders.length === 0) {
        return settings;
      }
      console.log(`Settings reconciled for: ${result.changedProviders.join(', ')}`);
      this.settings = result.settings as unknown as AgentSettings;
      this.save();
      return this.settings;
    } catch (e: any) {
      console.error('SettingsStore reconcile error:', e.message);
      return settings;
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.settingsPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf-8');
    } catch (e: any) {
      console.error('SettingsStore save error:', e.message);
    }
  }

  /** Deep merge helper */
  private deepMerge<T extends object>(target: T, source: Partial<T>): T {
    const result = { ...target } as any;
    for (const key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        const srcVal = (source as any)[key];
        const tgtVal = result[key];
        if (srcVal && typeof srcVal === 'object' && !Array.isArray(srcVal) && tgtVal && typeof tgtVal === 'object' && !Array.isArray(tgtVal)) {
          result[key] = this.deepMerge(tgtVal, srcVal);
        } else {
          result[key] = srcVal;
        }
      }
    }
    return result as T;
  }

  /** Get a shallow copy of all settings */
  getAll(): AgentSettings {
    return { ...this.settings };
  }

  /** Update partial settings */
  async update(partial: Partial<AgentSettings>): Promise<void> {
    this.settings = this.deepMerge(this.settings, partial);
    this.save();
    this.onDidChangeEmitter.fire(partial);
  }

  /** Reset to defaults */
  async reset(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS };
    this.save();
    this.onDidChangeEmitter.fire(this.settings);
  }

  /** Set up file system watcher for external changes */
  private setupFileWatcher(): void {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      return;
    }

    const pattern = new vscode.RelativePattern(workspaceFolder, '.vscode/i2-vision-settings.json');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern, false, false, false);

    // Debounce rapid changes
    this.watcher.onDidChange(() => {
      if (this.reloadDebounceTimer) {
        clearTimeout(this.reloadDebounceTimer);
      }
      this.reloadDebounceTimer = setTimeout(() => {
        this.reloadFromDisk();
      }, 300);
    });

    this.watcher.onDidDelete(() => {
      console.log('Settings file deleted, resetting to defaults');
      this.settings = { ...DEFAULT_SETTINGS };
      this.onDidChangeEmitter.fire(this.settings);
    });
  }

  /** Reload settings from disk when file changes externally */
  private reloadFromDisk(): void {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const content = fs.readFileSync(this.settingsPath, 'utf-8');
        const user = JSON.parse(content);
        const oldSettings = JSON.stringify(this.settings);
        
        // Deep merge with defaults to ensure structure is valid
        this.settings = this.reconcile(this.deepMerge({ ...DEFAULT_SETTINGS }, user));
        
        // Only fire event if settings actually changed
        const newSettings = JSON.stringify(this.settings);
        if (oldSettings !== newSettings) {
          console.log('Settings reloaded from disk');
          this.onDidChangeEmitter.fire(this.settings);
        }
      }
    } catch (e: any) {
      console.error('SettingsStore reload error:', e.message);
    }
  }

  /** Clean up resources */
  dispose(): void {
    if (this.reloadDebounceTimer) {
      clearTimeout(this.reloadDebounceTimer);
    }
    this.watcher?.dispose();
  }
}
