/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import type {SettingsSection} from '../model/SettingsSchema';
import * as vscode from 'vscode';
import {SettingItemViewModel} from './SettingItemViewModel';

export class SettingSectionViewModel {
  // Expand/collapse state for UI
  private isExpandedFlag: boolean = true;
  private readonly onDidToggleEmitter = new vscode.EventEmitter<string>();
  /** Event emitted when this section's expanded state toggles */
  public readonly onDidToggle = this.onDidToggleEmitter.event;

  /** Get current expanded state */
  public get isExpanded(): boolean {
    return this.isExpandedFlag;
  }

  /** Toggle expanded state and notify listeners */
  public toggle(): void {
    this.isExpandedFlag = !this.isExpandedFlag;
    this.onDidToggleEmitter.fire(this.id);
  }

  readonly id: string;
  readonly title: string;
  readonly items: SettingItemViewModel[];
  readonly children: SettingSectionViewModel[];

  constructor(section: SettingsSection, values: Record<string, unknown>) {
    this.id = section.id;
    this.title = section.title;
    this.items = section.settings.map((descriptor) => {
      const initialValue = values[descriptor.key] ?? descriptor.defaultValue;
      return new SettingItemViewModel(descriptor, initialValue);
    });
    // Recursively build child section view models if any
    this.children = (section.children ?? []).map((child) => new SettingSectionViewModel(child, values));
  }
}
