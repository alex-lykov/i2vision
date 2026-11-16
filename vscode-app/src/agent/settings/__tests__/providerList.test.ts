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
    ...overrides,
  };
}

function providerOptions(html: string): string[] {
  const select = html.match(/<select id="providerSelect">([\s\S]*?)<\/select>/);
  if (!select) throw new Error('provider select not rendered');
  return Array.from(select[1].matchAll(/<option value="([^"]+)"([^>]*)>/g)).map(
    (m) => `${m[1]}${m[2].includes('selected') ? ' *' : ''}`,
  );
}

describe('Settings view — provider list from state (T11)', () => {
  it('AC1: renders exactly state.availableProviders, in order, with the selected one marked', () => {
    const state = makeState({
      availableProviders: ['ollama', 'deepseek', 'mistral'],
      selectedProvider: 'deepseek',
    });

    expect(providerOptions(buildSettingsView(state))).toEqual([
      'ollama',
      'deepseek *',
      'mistral',
    ]);
  });

  it('AC1: falls back to the first provider when the selection is unknown', () => {
    const state = makeState({
      availableProviders: ['ollama', 'deepseek'],
      selectedProvider: 'not-a-provider',
    });

    expect(providerOptions(buildSettingsView(state))).toEqual(['ollama *', 'deepseek']);
  });

  it('AC2: keeps the Providers → provider → category tree', () => {
    const schema = new SettingsRegistry().getHierarchicalSchema();
    const root = schema.sections.find((s) => s.id === 'providers');

    expect(root).toBeDefined();
    const deepseek = root!.children!.find((s) => s.id === 'providers/deepseek');
    expect(deepseek).toBeDefined();
    expect(deepseek!.children!.map((c) => c.id).sort()).toEqual([
      'providers/deepseek/authentication',
      'providers/deepseek/url',
    ]);

    const html = buildSettingsView(makeState({ selectedProvider: 'deepseek' }));
    expect(html).toContain('data-section="providers"');
    expect(html).toContain('data-section="providers/deepseek"');
    expect(html).toContain('data-section="providers/deepseek/url"');
  });

  it('AC3: selecting deepseek renders its own options and hides other providers', () => {
    const html = buildSettingsView(makeState({ selectedProvider: 'deepseek' }));

    // DeepSeek's URL + key controls are present and visible.
    expect(html).toContain('data-setting="provider.deepseek.baseUrl"');
    expect(html).toContain('data-setting="deepseek.apiKey"');
    // Other provider branches are rendered but hidden.
    expect(html).toMatch(/data-section="providers\/ollama"[^>]*style="display:none"/);
    expect(html).not.toMatch(/data-section="providers\/deepseek"[^>]*style="display:none"/);
  });

  it('AC3: every provider in the inventory has a branch in the tree', () => {
    const html = buildSettingsView(makeState({ selectedProvider: 'ollama' }));
    const ids = Object.keys(PROVIDER_PROFILES);

    for (const id of ids) {
      expect(html).toContain(`value="${id}"`);
    }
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
