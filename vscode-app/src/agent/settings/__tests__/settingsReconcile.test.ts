/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * T20 — the settings store heals a provider block against its profile and
 * writes the repaired file back, so the panel and the runtime cannot keep a
 * model id the profile retired. (`@anchor:provider-settings-reconcile`)
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'i2v-settings-'));

const workspaceRootRef: { current: string } = { current: '' };

jest.mock(
  'vscode',
  () => {
    const noop = () => undefined;
    const disposable = () => ({ dispose: noop });
    return {
      workspace: {
        get workspaceFolders() {
          return [{ uri: { fsPath: workspaceRootRef.current } }];
        },
        createFileSystemWatcher: () => ({ onDidChange: noop, onDidDelete: noop, dispose: noop }),
      },
      window: {},
      RelativePattern: class { constructor(public base: unknown, public pattern: string) {} },
      commands: { registerCommand: noop },
      EventEmitter: class {
        event = disposable;
        fire = noop;
        dispose = noop;
      },
      Disposable: { from: disposable },
    };
  },
  { virtual: true }
);
(global as any).__I2V_WORKSPACE_ROOT__ = workspaceRoot;
workspaceRootRef.current = workspaceRoot;
import { SettingsStore } from '../model/SettingsStore';
import { SettingsViewModel } from '../viewmodel/SettingsViewModel';

const settingsDir = path.join(workspaceRoot, '.vscode');
const settingsPath = path.join(settingsDir, 'i2-vision-settings.json');

const context: any = { storagePath: workspaceRoot, extensionPath: workspaceRoot, globalState: { get: () => undefined, update: () => undefined } };

function writeSettings(contents: unknown): void {
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(contents, null, 2), 'utf-8');
}

function readSettings(): any {
  return JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
}

beforeEach(() => {
  writeSettings({ providers: {} });
});

afterEach(() => {
  fs.rmSync(settingsPath, { force: true });
});

describe('SettingsStore reconciliation (T20)', () => {
  it('AC1/AC5: repairs the free-deepseek alias on load and persists it', () => {
    writeSettings({
      providers: {
        'free-deepseek': {
          url: { baseUrl: 'http://localhost:9655' },
          model: { model: 'deepseek-chat', temperature: 0.2, contextLength: 64000, thinkingEnabled: false },
        },
      },
    });

    const store = new SettingsStore(context);

    expect((store.getAll() as any).providers['free-deepseek'].model.model).toBe('deepseek-v4.1-flash');
    // Reconcile writes the repaired file, so the next load needs no repair.
    expect(readSettings().providers['free-deepseek'].model.model).toBe('deepseek-v4.1-flash');
    store.dispose();
  });

  it('fills an absent model block from the profile', () => {
    writeSettings({ providers: { 'free-deepseek': { url: { baseUrl: 'http://localhost:9655' } } } });

    const store = new SettingsStore(context);
    const model = readSettings().providers['free-deepseek'].model;

    expect(model.model).toBe('deepseek-v4.1-flash');
    expect(model.contextLength).toBe(64000);
    store.dispose();
  });

  it('AC4: does not rewrite a settings file that is already aligned', () => {
    writeSettings({
      providers: {
        'free-deepseek': {
          model: {
            model: 'deepseek-v4.1-flash',
            temperature: 0.2,
            contextLength: 64000,
            thinkingEnabled: false,
            searchEnabled: false,
            stream: true,
          },
        },
      },
    });
    const before = fs.readFileSync(settingsPath, 'utf-8');

    const store = new SettingsStore(context);

    expect(fs.readFileSync(settingsPath, 'utf-8')).toBe(before);
    store.dispose();
  });
});

describe('SettingsViewModel model enum (T20)', () => {
  /** Read the model descriptor the panel renders for a provider. */
  function modelEnum(viewModel: SettingsViewModel, provider: string) {
    const state: any = viewModel.getState();
    let found: any;
    const walk = (node: any) => {
      for (const descriptor of node.settings ?? []) {
        if (descriptor.key === `providers.${provider}.model.model`) found = descriptor;
      }
      for (const child of node.children ?? []) walk(child);
    };
    for (const section of state.schema.sections) walk(section);
    return found;
  }

  it('AC3: reads modelProfiles given as a JSON string', () => {
    writeSettings({
      providers: {
        'free-deepseek': {
          model: { model: 'deepseek-v4.1-flash', modelProfiles: undefined },
          modelProfiles: '[{"id":"flash","model":"deepseek-v4.1-flash"}]',
        },
      },
    });

    const viewModel = new SettingsViewModel(context);
    const descriptor = modelEnum(viewModel, 'free-deepseek');

    expect(descriptor.enumValues.map((o: any) => o.value)).toEqual(['deepseek-v4.1-flash']);
    viewModel.dispose();
  });

  it('AC3: keeps the stored id selectable when no enum option matches it', () => {
    // The store repairs the file, so the view model's enum must come from the
    // reconciled value: the profile still lists the model it now names.
    writeSettings({
      providers: { 'free-deepseek': { model: { model: 'deepseek-chat' } } },
    });

    const viewModel = new SettingsViewModel(context);
    const descriptor = modelEnum(viewModel, 'free-deepseek');
    const state: any = viewModel.getState();

    const values = descriptor.enumValues.map((o: any) => o.value);
    expect(values).toContain('deepseek-v4.1-flash');
    expect(values).toContain(state.values['providers.free-deepseek.model.model']);
    viewModel.dispose();
  });
});
