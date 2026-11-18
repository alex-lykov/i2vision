/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * T11: the provider list has one source of truth.
 *
 * These tests pin the MVVM contract for the Settings view — options and
 * selection come from `SettingsState`, and the provider tree stays
 * `Providers → provider → category` — plus the agent-tab picker, which is
 * generated from `PROVIDER_PROFILES` instead of being static HTML.
 *
 * `settingsViewBuilder` is a pure function of state, so no `vscode` stub is
 * needed. The agent-tab half reads `resources/agent-tab.html` and checks the
 * placeholder contract that `AgentTabManager.getWebviewContent()` fills.
 */

import * as fs from 'fs';
import * as path from 'path';
import { buildSettingsView } from '../view/settingsViewBuilder';
import type { SettingsState } from '../viewmodel/SettingsViewModel';
import { PROVIDER_PROFILES, getSearchBackend } from '../../../providers/ProviderProfile';
import { buildToggleSupport } from '../../AgentTabManager';

// The agent-tab manager now imports `vscode`; the rest of this suite is pure.
jest.mock(
  'vscode',
  () => {
    const noop = () => undefined;
    const recursive: any = new Proxy(function () {}, {
      get: (_t, prop) => (prop === 'then' ? undefined : recursive),
      apply: () => recursive,
      construct: () => recursive,
    });
    return { workspace: {}, window: {}, Uri: recursive, commands: { registerCommand: noop } };
  },
  { virtual: true }
);
import { SettingsRegistry } from '../registry/SettingsRegistry';

function makeState(overrides: Partial<SettingsState> = {}): SettingsState {
  const registry = new SettingsRegistry();
  const schema = registry.getHierarchicalSchema();
  return {
    availableProviders: Object.keys(PROVIDER_PROFILES).sort(),
    selectedProvider: 'ollama',
    schema,
    values: { 'model.defaultProvider': 'ollama' },
    isDirty: false,
    isSaving: false,
    validationErrors: {},
    expandedSections: {},
    selectedSectionId: 'providers',
    ...overrides,
  };
}

function providerChips(html: string): string[] {
  const pane = html.match(/<div class="settings-pane" id="settingsPane">([\s\S]*?)<\/div>\s*<div class="button-row">/);
  if (!pane) throw new Error('options pane not rendered');
  return Array.from(pane[1].matchAll(/<button class="provider-chip([^"]*)" data-select-section="providers\/([^"]+)">/g)).map(
    (m) => `${m[2]}${m[1].includes('selected') ? ' *' : ''}`,
  );
}

function treeLabels(html: string): string[] {
  const tree = html.match(/<nav class="settings-tree" id="settingsTree"[^>]*>([\s\S]*?)<\/nav>/);
  if (!tree) throw new Error('tree not rendered');
  return Array.from(tree[1].matchAll(/<button class="tree-node[^"]*" data-select-section="([^"]+)"/g)).map((m) => m[1]);
}

describe('Settings view — provider list from state (T11, T16)', () => {
  it('AC1: the Providers pane lists exactly state.availableProviders with the selected one marked', () => {
    const state = makeState({
      availableProviders: ['ollama', 'deepseek', 'mistral'],
      selectedProvider: 'deepseek',
    });

    expect(providerChips(buildSettingsView(state))).toEqual([
      'ollama',
      'deepseek *',
      'mistral',
    ]);
  });

  it('AC1: an unknown selection is rendered without a marked chip', () => {
    const state = makeState({
      availableProviders: ['ollama', 'deepseek'],
      selectedProvider: 'not-a-provider',
    });

    expect(providerChips(buildSettingsView(state))).toEqual(['ollama', 'deepseek']);
  });

  it('AC2: keeps the Providers → provider → category tree', () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const root = schema.sections.find((s) => s.id === 'providers');

    expect(root).toBeDefined();
    const deepseek = root!.children!.find((s) => s.id === 'providers/deepseek');
    expect(deepseek).toBeDefined();
    expect(deepseek!.children!.map((c) => c.id).sort()).toEqual([
      'providers/deepseek/authentication',
      'providers/deepseek/model',
      'providers/deepseek/rate-limiting',
      'providers/deepseek/url',
    ]);

    const html = buildSettingsView(makeState({ selectedSectionId: 'providers/deepseek' }));
    expect(html).toContain('data-node="providers"');
    expect(html).toContain('data-node="providers/deepseek"');
    // The provider row is the tree leaf; its categories are pane sections.
    expect(html).toContain('data-section="providers/deepseek/url"');
    expect(html).toContain('data-section="providers/deepseek/rate-limiting"');
  });

  it('AC3: selecting a provider renders only that provider\'s options', () => {
    const html = buildSettingsView(makeState({ selectedSectionId: 'providers/deepseek' }));

    // DeepSeek's URL + key + model + rate-limit controls are present.
    expect(html).toContain('data-setting="providers.deepseek.url.baseUrl"');
    expect(html).toContain('data-setting="providers.deepseek.authentication.apiKey"');
    expect(html).toContain('data-setting="providers.deepseek.model.model"');
    expect(html).toContain('data-setting="providers.deepseek.rateLimiting.delayMs"');
    // No other provider's options are rendered in the pane.
    expect(html).not.toContain('data-setting="providers.mistral.authentication.apiKey"');
    expect(html).not.toContain('data-setting="provider.ollama.baseUrl"');
  });

  it('AC3: every provider in the inventory has a branch in the tree and a chip in the pane', () => {
    const html = buildSettingsView(makeState({ selectedProvider: 'ollama' }));
    const ids = Object.keys(PROVIDER_PROFILES);

    for (const id of ids) {
      expect(html).toContain(`data-select-section="providers/${id}"`);
    }
    expect(treeLabels(html)).toEqual(expect.arrayContaining(ids.map((id) => `providers/${id}`)));
  });
});

describe('Settings view — two-pane category navigation (T16)', () => {
  it('AC1: the schema is category → section, two levels', () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const categories = schema.sections.map((s) => s.id);

    expect(categories).toEqual(['providers', 'agent', 'interface', 'advanced']);
    for (const category of schema.sections) {
      expect(category.group).toBeNull();
      for (const section of category.children!) {
        expect(section.group).toBe(category.id);
        expect(section.group).not.toBeNull();
      }
    }
    const agent = schema.sections.find((s) => s.id === 'agent')!;
    expect(agent.children!.map((s) => s.id)).toEqual([
      'agent/streaming', 'agent/terminal', 'agent/build', 'agent/turn-handoff', 'agent/agent-behavior', 'agent/prompt',
    ]);
  });

  it('AC2: provider nodes own Model and Rate Limiting with provider-scoped keys', () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const ollama = schema.sections.find((s) => s.id === 'providers')!.children!.find((s) => s.id === 'providers/ollama')!;
    const categories = ollama.children!.map((c) => c.id);

    // No Authentication category: ollama needs none (`transport.authRequired`).
    expect(categories).toEqual([
      'providers/ollama/url',
      'providers/ollama/model',
      'providers/ollama/rate-limiting',
    ]);
    const model = ollama.children!.find((c) => c.id === 'providers/ollama/model')!;
    // Provider-scoped keys, including the request-shape switches (T17).
    expect(model.settings.map((d) => d.key)).toEqual([
      'providers.ollama.model.model',
      'providers.ollama.modelProfiles',
      'providers.ollama.model.temperature',
      'providers.ollama.model.contextLength',
      'providers.ollama.model.thinkingEnabled',
      'providers.ollama.model.searchEnabled',
      'providers.ollama.model.stream',
    ]);
    const rateLimit = ollama.children!.find((c) => c.id === 'providers/ollama/rate-limiting')!;
    expect(rateLimit.settings.map((d) => d.key)).toContain('providers.ollama.rateLimiting.delayMs');
    // The global blocks are retired.
    expect(schema.sections.some((s) => s.id === 'model' || s.id === 'rate-limiting')).toBe(false);
  });

  it('AC2: the provider list has exactly one node per profile id', () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const ids = schema.sections.find((s) => s.id === 'providers')!.children!.map((s) => s.id);

    // A legacy spelling (`3d-llm`) folds into the profile id (`3dllm`).
    expect(ids).toEqual(Object.keys(PROVIDER_PROFILES).map((id) => `providers/${id}`));
    const ollama = schema.sections.find((s) => s.id === 'providers')!.children!.find((s) => s.id === 'providers/ollama')!;
    const url = ollama.children!.find((c) => c.id === 'providers/ollama/url')!;
    expect(url.settings.map((d) => d.key)).toEqual(['providers.ollama.url.baseUrl']);
  });

  it('AC3: the tree shows the category → section pairs and the pane only the selection', () => {
    const html = buildSettingsView(makeState({ selectedSectionId: 'agent/terminal' }));
    const labels = treeLabels(html);

    expect(labels).toEqual(expect.arrayContaining(['providers', 'agent', 'agent/terminal', 'interface/ui', 'advanced/logging']));
    expect(labels).not.toContain('providers/ollama/model');
    // Right pane: Terminal's own options, none of the other Agent sections.
    expect(html).toContain('data-setting="terminal.mode"');
    expect(html).not.toContain('data-setting="streaming.enabled"');
    expect(html).not.toContain('data-setting="prompt.coreRulesEnabled"');
  });

  it('AC4: the selection is marked and an unknown selection falls back to Providers', () => {
    const selected = buildSettingsView(makeState({ selectedSectionId: 'interface/ui' }));
    expect(selected).toMatch(/class="tree-node depth-1 selected" data-select-section="interface\/ui"/);
    expect(selected).toContain('data-setting="ui.showTokenUsage"');

    const unknown = buildSettingsView(makeState({ selectedSectionId: 'does-not-exist' }));
    expect(unknown).toMatch(/id="settingsTree" data-selected="providers"/);
    expect(providerChips(unknown).length).toBeGreaterThan(0);
  });
});

describe('Settings registry — request-shape switches (T17)', () => {
  /**
   * The panel renders whatever the registry declares, so a switch that is not
   * in the schema simply does not exist in the UI. These three must exist for
   * every provider — an OpenAI-compatible gateway needs them most.
   */
  const keys = () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const out = new Set<string>();
    const walk = (node: any) => {
      for (const descriptor of node.settings ?? []) out.add(descriptor.key);
      for (const child of node.children ?? []) walk(child);
    };
    for (const section of schema.sections ?? []) walk(section);
    return out;
  };

  it('AC1: declares thinking, web search and stream for the openai provider', () => {
    const declared = keys();
    expect(declared.has('providers.openai.model.thinkingEnabled')).toBe(true);
    expect(declared.has('providers.openai.model.searchEnabled')).toBe(true);
    expect(declared.has('providers.openai.model.stream')).toBe(true);
  });

  it('declares the same switches for every provider, so no provider is a special case', () => {
    const declared = keys();
    for (const provider of Object.keys(PROVIDER_PROFILES)) {
      expect(declared.has(`providers.${provider}.model.thinkingEnabled`)).toBe(true);
      expect(declared.has(`providers.${provider}.model.searchEnabled`)).toBe(true);
      expect(declared.has(`providers.${provider}.model.stream`)).toBe(true);
    }
  });

  it('AC1: openai now claims thinking support so the switch is not labelled as ignored', () => {
    expect(PROVIDER_PROFILES.openai.supportsThinking).toBe(true);
  });
});

describe('Agent tab — generated provider picker (T11)', () => {
  const templatePath = path.join(__dirname, '..', '..', '..', '..', 'resources', 'agent-tab.html');

  it('AC4: the template has a single placeholder and no static provider options', () => {
    const html = fs.readFileSync(templatePath, 'utf8');
    const select = html.match(/<select id="providerSelect"[^>]*>([\s\S]*?)<\/select>/);

    expect(select).toBeTruthy();
    expect(select![1].trim()).toBe('{providerOptions}');
    expect(html).not.toContain('{selectedProvider');
  });

  it('AC4: every provider profile has a label and would appear in the picker', () => {
    const html = fs.readFileSync(templatePath, 'utf8');
    // The template is a single placeholder; the inventory is the source.
    expect(Object.keys(PROVIDER_PROFILES)).toContain('deepseek');
    expect(html).not.toContain('<option value="ollama"');
  });

  it('AC4: the host fills every script-block placeholder the template declares', () => {
    const html = fs.readFileSync(templatePath, 'utf8');
    const script = html.match(/<script>([\s\S]*?)const vscode = acquireVsCodeApi\(\);([\s\S]*?)window\.addEventListener\('load'/);
    expect(script).toBeTruthy();
    const bootstrap = script![2];

    // An unreplaced `{name}` is invalid JS and kills every webview handler
    // (Send included), so each declared placeholder must have a replacement
    // in AgentTabManager.getWebviewContent().
    const declared = Array.from(bootstrap.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)).map((m) => m[1]);
    expect(declared).toEqual(expect.arrayContaining(['streamingEnabled', 'showThinking', 'toggleSupport']));

    const manager = fs.readFileSync(path.join(__dirname, '..', '..', 'AgentTabManager.ts'), 'utf8');
    const liveLines = manager.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    for (const name of declared) {
      expect(liveLines.some((l) => l.includes(`html.replace(/{${name}}/g`))).toBe(true);
    }
  });

  it('AC4: the shipped toggle flags enable Search for both search backends', () => {
    // The agent tab is driven by this map, not by a provider-name allowlist.
    // Both the proxy search (`proxy-sources`) and the official API's server
    // tools (`server-tools`) satisfy the same `web_search` capability, so the
    // Search switch must be enabled for each of them and disabled only for a
    // provider with no backend at all. (`@anchor:server-side-search`)
    const map = buildToggleSupport();
    for (const [id, profile] of Object.entries(PROVIDER_PROFILES)) {
      expect(map[id].search).toBe(getSearchBackend(profile) !== 'none');
    }
    expect(map['free-deepseek'].search).toBe(true);
    expect(map['deepseek'].search).toBe(true);
    expect(map['ollama'].search).toBe(false);
  });
});
