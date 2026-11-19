/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import * as vscode from 'vscode';
import {SettingsStore} from '../model/SettingsStore';
import {ProviderRulesStore} from '../model/ProviderRulesStore';
import {AgentSettings} from '../../AgentSettings';
import type {SettingsSchema} from '../model/SettingsSchema';
import {PROVIDERS_CATEGORY_ID, SettingsRegistry} from '../registry/SettingsRegistry';
// (BUILTIN_SETTING_DESCRIPTORS import removed: builtins are loaded by SettingsRegistry)
import {CustomSettingsLoader} from '../registry/customSettingsLoader';
import {SettingSectionViewModel} from './SettingSectionViewModel';
import {SettingItemViewModel} from './SettingItemViewModel';
import type {ProviderRules} from '../model/ProviderRules';
import type {ProviderRule} from '../model/ProviderRule';
import {PROVIDER_PROFILES, parseModelProfiles} from '../../../providers/ProviderProfile';

export interface SettingsState {
  /** Provider ids offered by the UI, sorted. Derived from PROVIDER_PROFILES. */
  availableProviders: string[];
  /** Currently selected provider in the UI */
  selectedProvider: string;
  schema: SettingsSchema;
  values: Record<string, unknown>;
  isDirty: boolean;
  isSaving: boolean;
  validationErrors: Record<string, string[]>;
  /** Expanded/collapsed state for each section (by id) */
  expandedSections: Record<string, boolean>;
  /**
   * Section node whose options the right pane shows (tree selection).
   * `providers` when nothing else is selected.
   */
  selectedSectionId: string;
}


export class SettingsViewModel {
  private readonly store: SettingsStore;
  private readonly rulesStore: ProviderRulesStore;
  private readonly registry: SettingsRegistry;
  private readonly sections: SettingSectionViewModel[];
  private readonly schema: SettingsSchema;
  private readonly onDidChangeEmitter = new vscode.EventEmitter<SettingsState>();
  // Keep a reference to the extension context for persisting UI state
  private readonly context: vscode.ExtensionContext;
  private readonly onDidSaveEmitter = new vscode.EventEmitter<void>();
  private readonly onDidValidationChangeEmitter = new vscode.EventEmitter<Record<string, string[]>>();
  private readonly onRulesChangedEmitter = new vscode.EventEmitter<ProviderRules>();
  private readonly onProviderChangedEmitter = new vscode.EventEmitter<string>();
  /**
   * The one provider inventory the Settings view renders. Kept on the view
   * model so the view never reaches for `PROVIDER_PROFILES` itself. (`@anchor:provider-list`)
   */
  private readonly availableProviders: string[];
  private selectedProvider: string = '';
  /** Tree selection rendered in the right pane. */
  private selectedSectionId: string = PROVIDERS_CATEGORY_ID;
  private disposables: vscode.Disposable[] = [];

  readonly onDidChange = this.onDidChangeEmitter.event;
  readonly onDidSave = this.onDidSaveEmitter.event;
  readonly onDidValidationChange = this.onDidValidationChangeEmitter.event;
  readonly onRulesChanged = this.onRulesChangedEmitter.event;
  readonly onProviderChanged = this.onProviderChangedEmitter.event;

  /**
   * @param overrides Test hook: state that must not depend on
   *   `globalState` (e.g. `selectedSectionId`).
   */
  constructor(context: vscode.ExtensionContext, overrides: { selectedSectionId?: string } = {}) {
    this.context = context;
    this.availableProviders = Object.keys(PROVIDER_PROFILES).sort();
    this.registry = new SettingsRegistry();
    // NOTE: BUILTIN_SETTING_DESCRIPTORS are already loaded by the SettingsRegistry
    // constructor. Re-registering them here duplicated every builtin setting
    // (e.g. "Enable Streaming") in the UI.

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const customLoader = new CustomSettingsLoader();
    this.registry.registerMany(customLoader.load(workspaceRoot));

    this.store = new SettingsStore(context);
    this.rulesStore = new ProviderRulesStore(context);
    
    // Wire up store change events for auto-reload when JSON file changes externally
    this.disposables.push(
      this.store.onDidChange(() => {
        // Reload all setting values from updated store
        this.reloadFromStore();
        this.emitChange();
      })
    );
    
    // Wire up rules store change events
    this.disposables.push(
      this.rulesStore.onDidChange((rules) => {
        this.onRulesChangedEmitter.fire(rules);
      })
    );
    
    this.schema = this.registry.getHierarchicalSchema();
    const initialValues = this.store.getAll();
    
    // Patch model enum values from modelProfiles in JSON if available
    this.patchModelEnumFromProfiles(initialValues as unknown as Record<string, unknown>);
    
    // `model.defaultProvider` is the persisted intent (it is the `3d-llm`
    // spelling, not the profile id, so try both before falling back). The view
    // must show the selected provider instead of hard-selecting the first
    // option. (`@anchor:provider-list`)
    const storedProvider = String((initialValues as any)?.model?.defaultProvider ?? '');
    this.selectedProvider = this.resolveProvider(storedProvider);

    // Load persisted expanded state if any
    const persisted = this.context.globalState.get<Record<string, boolean>>('settingsExpandedSections');
    const expandedMap = persisted ?? {};
    this.sections = this.schema.sections.map(
      (section) => {
        const vm = new SettingSectionViewModel(section, initialValues as unknown as Record<string, unknown>);
        // Apply persisted expanded flag; default to true if not stored
        (vm as any).isExpandedFlag = expandedMap[section.id] ?? true;
        return vm;
      }
    );

    // Remember the last opened section across reloads; an id that no longer
    // exists falls back to the Providers category.
    const storedSection = overrides.selectedSectionId
      ?? this.context.globalState.get<string>('settingsSelectedSection');
    this.selectedSectionId = this.resolveSectionId(storedSection);
  }

  /** All node ids of the schema tree (both categories and sections). */
  private allNodeIds(): string[] {
    const ids: string[] = [];
    const walk = (node: any) => {
      ids.push(node.id);
      for (const child of node.children ?? []) walk(child);
    };
    for (const category of this.schema.sections) walk(category);
    return ids;
  }

  /** Map a stored/requested selection onto an existing node. */
  private resolveSectionId(id: string | undefined): string {
    const wanted = (id ?? '').trim();
    if (wanted && this.allNodeIds().includes(wanted)) {
      return wanted;
    }
    return PROVIDERS_CATEGORY_ID;
  }

  /** Set the section whose options the right pane shows. */
  setSelectedSection(sectionId: string): void {
    const resolved = this.resolveSectionId(sectionId);
    if (resolved === this.selectedSectionId) {
      return;
    }
    this.selectedSectionId = resolved;
    this.emitChange();
  }

  // Provider rule helpers
  /** Get all rule blocks for a provider */
  getProviderRules(providerId: string): ProviderRule[] | undefined {
    return this.rulesStore.getRulesForProvider(providerId);
  }

  /** Replace rule blocks for a provider */
  async setProviderRules(providerId: string, rules: ProviderRule[]): Promise<void> {
    await this.rulesStore.setRulesForProvider(providerId, rules);
  }
  
  /** Add a single rule */
  async addProviderRule(providerId: string, rule: ProviderRule): Promise<void> {
    await this.rulesStore.addRule(providerId, rule);
  }
  
  /** Update an existing rule */
  async updateProviderRule(providerId: string, ruleId: string, rule: ProviderRule): Promise<void> {
    await this.rulesStore.updateRule(providerId, ruleId, rule);
  }
  
  /** Delete a rule */
  async deleteProviderRule(providerId: string, ruleId: string): Promise<void> {
    await this.rulesStore.deleteRule(providerId, ruleId);
  }
  
  /** Notify that provider has changed - triggers prompt rebuild */
  notifyProviderChanged(providerId: string): void {
    this.onProviderChangedEmitter.fire(providerId);
  }

  /**
   * Patch model enum values from modelProfiles in JSON.
   * If a provider has modelProfiles array, use those model IDs instead of
   * the hardcoded profile.models list.
   */
  private patchModelEnumFromProfiles(settings: Record<string, unknown>): void {
    const providers = (settings as any)?.providers;

    // Walk through all descriptors and update model enums
    for (const section of this.schema.sections) {
      const walk = (node: any) => {
        for (const descriptor of node.settings ?? []) {
          // Match pattern: providers.<provider>.model.model
          const match = descriptor.key.match(/^providers\.([^.]+)\.model\.model$/);
          if (match) {
            const providerId = match[1];
            const providerConfig = providers && typeof providers === 'object' ? (providers as any)[providerId] : undefined;

            // Start from what the profile serves; the patch runs again on
            // every reload, so it must not append to a previous result.
            const profile = PROVIDER_PROFILES[providerId as keyof typeof PROVIDER_PROFILES];
            descriptor.enumValues = profile?.models?.length
              ? profile.models.map((m: string) => ({ value: m, label: m }))
              : descriptor.enumValues;

            // `modelProfiles` is an array in the JSON and a JSON string in the
            // panel; both feed the enum. (`@anchor:provider-settings-reconcile`)
            const modelIds = new Set<string>();
            for (const profileEntry of parseModelProfiles(providerConfig?.modelProfiles)) {
              if (profileEntry.model && typeof profileEntry.model === 'string') {
                modelIds.add(profileEntry.model);
              }
            }

            // Update enum values if we found any models
            if (modelIds.size > 0) {
              descriptor.enumValues = Array.from(modelIds).map((m: string) => ({
                value: m,
                label: m
              }));
            }

            // The select must be able to show the stored model even when the
            // profile no longer offers it, otherwise the pane shows the first
            // option while the value still names another id.
            const storedValue = providerConfig?.model?.model;
            if (typeof storedValue === 'string' && storedValue && descriptor.enumValues
              && !descriptor.enumValues.some((option: any) => option.value === storedValue)) {
              descriptor.enumValues = [...descriptor.enumValues, { value: storedValue, label: `${storedValue} (not served)` }];
            }
          }
        }
        for (const child of node.children ?? []) {
          walk(child);
        }
      };
      walk(section);
    }
  }

  /** Reload all setting values from the store (used when JSON file changes externally) */
  private reloadFromStore(): void {
    const updatedValues = this.store.getAll();
    const flatValues = flatten(updatedValues as unknown as Record<string, unknown>);

    // The model enum follows `modelProfiles`, so it is rebuilt from the new
    // values before the items are refreshed. (`@anchor:provider-settings-reconcile`)
    this.patchModelEnumFromProfiles(updatedValues as unknown as Record<string, unknown>);

    // Update each setting item with new value from store
    for (const [key, value] of Object.entries(flatValues)) {
      const item = this.findItem(key);
      if (item && item.value.value !== value) {
        // Update without marking as dirty
        (item as any).value.value = value;
        (item as any).value.isDirty = false;
        // Re-validate
        (item as any).validate();
      }
    }
  }


  /** Set the selected provider from UI */
  setSelectedProvider(providerId: string): void {
    const resolved = this.resolveProvider(providerId);
    if (resolved === this.selectedProvider) {
      return;
    }
    this.selectedProvider = resolved;
    this.emitChange();
  }

  /**
   * Map a stored/UI provider spelling onto an available provider id. Accepts
   * both spellings used in the codebase (`3dllm` profile id and `3d-llm`
   * setting/enum value) and falls back to the first available provider so the
   * view never renders an empty or mismatched selection. (`@anchor:provider-list`)
   */
  private resolveProvider(providerId: string): string {
    const normalise = (id: string) => id.trim().toLowerCase().replace(/-/g, '');
    const wanted = normalise(providerId || '');
    if (wanted) {
      const match = this.availableProviders.find((id) => normalise(id) === wanted);
      if (match) {
        return match;
      }
    }
    return this.availableProviders[0] ?? '';
  }

  getState(): SettingsState {
    return {
      availableProviders: this.availableProviders,
      selectedProvider: this.selectedProvider,
      schema: this.schema,
      values: this.toValueRecord(),
      isDirty: this.sections.some((section) =>
        allItems(section).some((item) => item.value.isDirty)
      ),
      isSaving: false,
      validationErrors: this.toValidationRecord(),
      expandedSections: this.sections.reduce((acc, sec) => {
        acc[sec.id] = (sec as any).isExpanded ?? true;
        const walk = (s: any) => {
          for (const c of s.children || []) {
            acc[c.id] = c.isExpanded ?? true;
            walk(c);
          }
        };
        walk(sec);
        return acc;
      }, {} as Record<string, boolean>),
      selectedSectionId: this.selectedSectionId
    };
  }

  /** Recursively find a setting item by key */
  private findItem(key: string): SettingItemViewModel | undefined {
    const search = (section: SettingSectionViewModel): SettingItemViewModel | undefined => {
      const direct = section.items.find((item) => item.value.key === key);
      if (direct) return direct;
      for (const child of section.children || []) {
        const found = search(child);
        if (found) return found;
      }
      return undefined;
    };
    for (const section of this.sections) {
      const result = search(section);
      if (result) return result;
    }
    return undefined;
  }
  private findSection(id: string): SettingSectionViewModel | undefined {
    const search = (section: SettingSectionViewModel): SettingSectionViewModel | undefined => {
      if (section.id === id) return section;
      for (const child of (section as any).children || []) {
        const found = search(child);
        if (found) return found;
      }
      return undefined;
    };
    for (const section of this.sections) {
      const result = search(section);
      if (result) return result;
    }
    return undefined;
  }

  /** Toggle a section's expanded state by id */
  toggleSection(sectionId: string): void {
    const sec = this.findSection(sectionId);
    if (sec && (sec as any).toggle) {
      (sec as any).toggle();
      this.emitChange();
    }
  }


  getValue(key: string): unknown {
    const item = this.findItem(key);
    return item ? item.value.value : undefined;
  }

  setValue(key: string, value: unknown): void {
    const item = this.findItem(key);
    if (item) {
      item.update(value);
    }
    this.emitChange();
  }

  resetGroup(groupId: string): void {
    const section = this.sections.find((candidate) => candidate.id === groupId);
    if (!section) {
      return;
    }

    for (const item of allItems(section)) {
      item.reset();
    }

    this.emitChange();
  }

  resetAll(): void {
    for (const section of this.sections) {
      for (const item of allItems(section)) {
        item.reset();
      }
    }

    this.emitChange();
  }

  async save(): Promise<boolean> {
    const errors = this.toValidationRecord();
    if (Object.keys(errors).length > 0) {
      this.onDidValidationChangeEmitter.fire(errors);
      return false;
    }

    await this.store.update(this.toSettingsRecord());

    for (const section of this.sections) {
      for (const item of allItems(section)) {
        item.value.isDirty = false;
      }
    }

    this.emitChange();
    this.onDidSaveEmitter.fire();
    return true;
  }

  exportJson(): string {
    return JSON.stringify(this.toValueRecord(), null, 2);
  }

  importJson(json: string): void {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const flatValues = flatten(parsed);

    for (const [key, value] of Object.entries(flatValues)) {
      this.setValue(key, value);
    }
  }

  private emitChange(): void {
    const state = this.getState();
    this.onDidChangeEmitter.fire(state);
    this.onDidValidationChangeEmitter.fire(this.toValidationRecord());
    // Persist expanded sections for the workspace
    if (this.context) {
      this.context.globalState.update('settingsExpandedSections', state.expandedSections);
      this.context.globalState.update('settingsSelectedSection', state.selectedSectionId);
    }
  }

  /**
   * Flat `dotted.key -> value` record of every setting. Every item lives in a
   * section node, so the schema is walked recursively; the key stays flat so
   * the view looks a value up with `values[descriptor.key]`.
   */
  private toValueRecord(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const walk = (section: any) => {
      for (const item of section.items ?? []) {
        result[item.value.key] = item.value.value;
      }
      for (const child of section.children ?? []) walk(child);
    };
    for (const section of this.sections) walk(section);
    return result;
  }

  /**
   * Apply a flat `dotted.key -> value` record to the store-backed settings
   * shape (nested objects). `ollama.rateLimit.delayMs` becomes
   * `{ollama: {rateLimit: {delayMs}}}`, which the provider profiles expect.
   */
  private toSettingsRecord(): Partial<AgentSettings> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.toValueRecord())) {
      const parts = key.split('.');
      let target = result;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!(part in target) || typeof target[part] !== 'object') {
          target[part] = {};
        }
        target = target[part] as Record<string, unknown>;
      }
      target[parts[parts.length - 1]] = value;
    }
    return result as Partial<AgentSettings>;
  }

  private toValidationRecord(): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    for (const section of this.sections) {
      for (const item of allItems(section)) {
        if (!item.value.isValid) {
          result[item.value.key] = item.value.validationErrors;
        }
      }
    }
    return result;
  }
  
  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    // Dispose the store to clean up file watcher
    if ((this.store as any).dispose) {
      (this.store as any).dispose();
    }
  }
}

/** Items of a section and of all its descendants. */
function allItems(section: SettingSectionViewModel): SettingItemViewModel[] {
  const items = [...section.items];
  for (const child of section.children ?? []) {
    items.push(...allItems(child));
  }
  return items;
}

function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      flatten(child, fullKey, out);
    }
    return out;
  }

  out[prefix] = value;
  return out;
}
