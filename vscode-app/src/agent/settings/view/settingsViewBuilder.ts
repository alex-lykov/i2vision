/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import type {SettingDescriptor} from '../model/SettingDescriptor';
import type {SettingsSection} from '../model/SettingsSchema';
import type {SettingsState} from '../viewmodel/SettingsViewModel';
import {PROVIDERS_CATEGORY_ID} from '../registry/SettingsRegistry';

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderControl(descriptor: SettingDescriptor, currentValue: unknown): string {
  const value = currentValue ?? descriptor.defaultValue;
  const key = descriptor.key;

  switch (descriptor.type) {
    case 'boolean':
      return `<input type="checkbox" data-setting="${key}" ${value === true ? 'checked' : ''}>`;

    case 'enum':
      // Without a model list (Ollama, proxies) the model id stays editable.
      if (!descriptor.enumValues?.length) {
        return `<input type="text" data-setting="${key}" value="${escapeHtml(value)}" placeholder="${escapeHtml(descriptor.ui?.placeholder ?? '')}">`;
      }
      return `<select data-setting="${key}">${descriptor.enumValues.map((option) => `<option value="${escapeHtml(option.value)}" ${value === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;

    case 'range':
      return `<input type="range" data-setting="${key}" min="${descriptor.min ?? 0}" max="${descriptor.max ?? 100}" step="${descriptor.step ?? 1}" value="${escapeHtml(value)}"><span class="range-value" data-range-value="${key}">${escapeHtml(value)}</span>`;

    case 'number':
      return `<input type="number" data-setting="${key}" value="${escapeHtml(value)}" min="${descriptor.min ?? ''}" max="${descriptor.max ?? ''}" step="${descriptor.step ?? ''}">`;

    case 'string':
    default:
      return `<input type="text" data-setting="${key}" value="${escapeHtml(value)}">`;
  }
}

interface SectionTreeNode {
  section: SettingsSection;
  children: SectionTreeNode[];
}

/**
 * The navigation tree is two levels: categories and their sections. Provider
 * sub-categories are not tree rows — they render in the provider's own pane. */
function toTree(sections: SettingsSection[], depth = 0): SectionTreeNode[] {
  return sections.map((section) => ({
    section,
    children: depth === 0 ? toTree(section.children ?? [], 1) : [],
  }));
}

/** The node's own sections when it is a leaf; its children otherwise. */
function paneSections(node: SectionTreeNode): SettingsSection[] {
  const own = node.section;
  return own.children?.length ? own.children : [own];
}

function renderRows(section: SettingsSection, state: SettingsState): string {
  return section.settings.map((descriptor) => {
    const currentValue = state.values[descriptor.key] ?? descriptor.defaultValue;
    return `<div class="setting-row">
      <div class="setting-label">
        <div>${escapeHtml(descriptor.label)}</div>
        ${descriptor.description ? `<div class="setting-description">${escapeHtml(descriptor.description)}</div>` : ''}
      </div>
      <div class="setting-control">${renderControl(descriptor, currentValue)}</div>
    </div>`;
  }).join('');
}

/** The node's own section and every descendant section, each with its rows. */
function renderOptions(sections: SettingsSection[], state: SettingsState, depth = 0): string {
  return sections
    .filter((section) => section.settings.length > 0)
    .map((section) => `<div class="section depth-${depth}" data-section="${escapeHtml(section.id)}">
    ${depth > 0 ? `<h3>${escapeHtml(section.title)}</h3>` : `<h2>${escapeHtml(section.title)}</h2>`}
    ${renderRows(section, state)}
    ${renderOptions(section.children ?? [], state, depth + 1)}
  </div>`).join('');
}

/**
 * A sub-category id (`providers/<id>/<category>`) is not a tree row, so its
 * options open as the provider's pane scrolled to that section instead of
 * duplicating the provider's tree node.
 */
function renderFocusScript(selectedSectionId: string, focusId: string): string {
  if (selectedSectionId === focusId) {
    return '';
  }
  return `<script>
    document.addEventListener('DOMContentLoaded', () => {
      const target = document.querySelector('[data-section="${escapeHtml(selectedSectionId)}"]');
      if (target) target.scrollIntoView({ block: 'start' });
    });
  </script>`;
}

function renderProviderList(state: SettingsState): string {
  return `<div class="section provider-list" data-section="${PROVIDERS_CATEGORY_ID}">
    <h2>Providers</h2>
    ${state.availableProviders.map((provider) => `<button class="provider-chip${provider === state.selectedProvider ? ' selected' : ''}" data-select-section="providers/${escapeHtml(provider)}">${escapeHtml(provider)}</button>`).join('')}
  </div>`;
}

/**
 * One tree row and, for a category, a container with its sections. Provider
 * sub-categories are not rows: `Providers → <provider>` is a leaf row and the
 * provider's options render in the provider's pane. Only the row equal to the
 * selection is marked.
 */
function renderTreeNode(node: SectionTreeNode, selectedSectionId: string, depth: number): string {
  const id = node.section.id;
  const selected = id === selectedSectionId;
  const row = `<button class="tree-node depth-${Math.min(depth, 2)}${selected ? ' selected' : ''}" data-select-section="${escapeHtml(id)}"${selected ? ' aria-current="true"' : ''}>${escapeHtml(node.section.title)}</button>`;
  if (node.children.length === 0) {
    return `<div class="tree-item" data-node="${escapeHtml(id)}">${row}</div>`;
  }
  return `<div class="tree-item" data-node="${escapeHtml(id)}">${row}<div class="tree-children">${node.children.map((child) => renderTreeNode(child, selectedSectionId, depth + 1)).join('')}</div></div>`;
}

function findNode(nodes: SectionTreeNode[], id: string): SectionTreeNode | undefined {
  for (const node of nodes) {
    if (node.section.id === id) {
      return node;
    }
    const found = findNode(node.children, id);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * Resolve a selection to a tree row. Provider sub-categories are not tree rows,
 * so `providers/<id>/<category>` resolves to the provider row; the pane then
 * scrolls to / opens that category.
 */
function findSelected(nodes: SectionTreeNode[], selectedSectionId: string): SectionTreeNode | undefined {
  const exact = findNode(nodes, selectedSectionId);
  if (exact) {
    return exact;
  }
  const parts = selectedSectionId.split('/');
  for (let length = parts.length - 1; length > 0; length--) {
    const ancestor = findNode(nodes, parts.slice(0, length).join('/'));
    if (ancestor) {
      return ancestor;
    }
  }
  return undefined;
}

export function buildSettingsView(state: SettingsState): string {
  // The whole page is a pure function of `state`: the category tree on the
  // left, the options of `state.selectedSectionId` on the right. Provider
  // options live on the provider's own node, so there is no dropdown filter
  // and no client-side show/hide pass.
  const tree = toTree(state.schema.sections);
  // A persisted `providers/<id>/<category>` id opens the provider row; an
  // unknown id falls back to Providers.
  const selectedId = findSelected(tree, state.selectedSectionId)?.section.id
    ?? findNode(tree, PROVIDERS_CATEGORY_ID)?.section.id
    ?? PROVIDERS_CATEGORY_ID;
  const selected = findNode(tree, selectedId);

  const paneParts: string[] = [];
  if (selectedId === PROVIDERS_CATEGORY_ID) {
    paneParts.push(renderProviderList(state));
  }
  if (selected) {
    paneParts.push(renderOptions(paneSections(selected), state));
  }
  // A sub-category id marks its ancestor row; the pane opens at that section.
  paneParts.push(renderFocusScript(state.selectedSectionId, selectedId));

  const treeHtml = tree.map((node) => renderTreeNode(node, selectedId, 0)).join('');
  const header = `<h1 class="pane-title">${escapeHtml(selected?.section.title ?? 'Settings')}</h1>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>i2-Vision Agent Settings</title>
  <style>
    /* ===== COMMON WEBVIEW STYLES ===== */
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 0; margin: 0; line-height: 1.6; }
    h1, h2, h3 { color: var(--vscode-foreground); font-weight: 600; margin-top: 24px; margin-bottom: 12px; }
    h2 { font-size: 1.15em; }
    a { color: var(--vscode-textLink-foreground); text-decoration: none; }
    a:hover { text-decoration: underline; }
    input[type="text"], input[type="number"], select { width: 100%; padding: 6px 10px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 4px; font-size: 13px; box-sizing: border-box; }
    input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--vscode-checkbox-background); }
    input[type="range"] { width: 100%; height: 4px; background: var(--vscode-input-background); border-radius: 2px; }
    input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; background: var(--vscode-button-background); border-radius: 50%; cursor: pointer; }
    button { padding: 6px 16px; border: none; border-radius: 4px; cursor: pointer; font-size: 13px; font-weight: 500; }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .text-muted { color: var(--vscode-descriptionForeground); font-size: 0.9em; }

    /* ===== TWO-PANE LAYOUT ===== */
    .settings-shell { display: flex; flex-direction: column; height: 100vh; }
    .settings-header { display: flex; justify-content: space-between; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--vscode-editorWidget-border); background: var(--vscode-sideBar-background); }
    .settings-title { font-weight: 600; font-size: 14px; }
    .settings-close-btn { background: none; border: none; cursor: pointer; color: var(--vscode-foreground); font-size: 16px; padding: 4px 8px; }
    .settings-close-btn:hover { background: var(--vscode-button-secondaryBackground); }
    .settings-body { flex: 1; display: flex; min-height: 0; }
    .settings-tree { flex: 0 0 220px; overflow-y: auto; padding: 8px 0; border-right: 1px solid var(--vscode-editorWidget-border); background: var(--vscode-sideBar-background); }
    .settings-pane { flex: 1; overflow-y: auto; padding: 8px 20px 20px 20px; min-width: 0; }
    .pane-title { font-size: 1.3em; margin: 12px 0; padding-bottom: 8px; border-bottom: 1px solid var(--vscode-widget-border); }

    /* ===== TREE ===== */
    .tree-node { display: block; width: 100%; text-align: left; background: none; border: none; border-radius: 0; color: var(--vscode-foreground); padding: 5px 12px; font-size: 13px; font-weight: 400; cursor: pointer; }
    .tree-node:hover { background: var(--vscode-list-hoverBackground); }
    .tree-node.depth-0 { font-weight: 600; text-transform: none; }
    .tree-node.depth-1 { padding-left: 26px; font-size: 12.5px; }
    .tree-node.depth-2 { padding-left: 40px; font-size: 12.5px; }
    .tree-node.selected { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }

    /* ===== OPTIONS ===== */
    .section { margin-bottom: 20px; padding: 12px 16px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-widget-border); border-radius: 6px; }
    .section h2 { font-size: 1.05em; margin: 0 0 8px 0; padding-bottom: 6px; border-bottom: 1px solid var(--vscode-widget-border); }
    .setting-row { display: flex; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--vscode-editorWidget-border); }
    .setting-row:last-child { border-bottom: none; }
    .setting-label { flex: 1; padding-right: 16px; }
    .setting-description { font-size: 0.85em; color: var(--vscode-descriptionForeground); margin-top: 4px; }
    .setting-control { flex: 0 0 220px; display: flex; align-items: center; gap: 8px; }
    .range-value { font-size: 0.8em; color: var(--vscode-descriptionForeground); min-width: 40px; text-align: right; font-family: var(--vscode-editor-font-family); }
    .provider-chip { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); margin: 0 6px 6px 0; }
    .provider-chip.selected { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .button-row { display: flex; gap: 8px; justify-content: flex-end; padding: 12px 16px; border-top: 1px solid var(--vscode-editorWidget-border); background: var(--vscode-sideBar-background); }
  </style>
</head>
<body>
  <div class="settings-shell">
    <div class="settings-header">
      <span class="settings-title">&#9881; i2-Vision Agent Settings</span>
      <button class="settings-close-btn" id="close" title="Close">&#10005;</button>
    </div>
    <div class="settings-body">
      <nav class="settings-tree" id="settingsTree" data-selected="${escapeHtml(selectedId)}">${treeHtml}</nav>
      <div class="settings-pane" id="settingsPane">${header}${paneParts.join('')}</div>
    </div>
    <div class="button-row">
      <button id="save" class="primary">Save</button>
      <button id="export" class="secondary">Export</button>
      <button id="import" class="secondary">Import</button>
      <button id="reset-all" class="secondary">Reset All</button>
    </div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();

    // The host re-renders the whole document on every state change, so the
    // handlers are bound once per render and the selection is posted to the
    // view model (no client-side show/hide).
    document.querySelectorAll('[data-select-section]').forEach((node) => {
      node.addEventListener('click', () => {
        vscode.postMessage({ type: 'sectionSelected', sectionId: node.dataset.selectSection });
      });
    });

    document.addEventListener('change', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.dataset.setting) return;
      const key = target.dataset.setting;
      let value;
      if (target instanceof HTMLInputElement && target.type === 'checkbox') value = target.checked;
      else if (target instanceof HTMLInputElement && target.type === 'range') value = Number(target.value);
      else if (target instanceof HTMLInputElement && target.type === 'number') value = Number(target.value);
      else value = target.value;
      vscode.postMessage({ type: 'settingChanged', key, value });
      const rangeValue = document.querySelector('[data-range-value="' + key + '"]');
      if (rangeValue) rangeValue.textContent = value;
    });

    document.getElementById('save').addEventListener('click', () => vscode.postMessage({ type: 'save' }));
    document.getElementById('export').addEventListener('click', () => vscode.postMessage({ type: 'export' }));
    document.getElementById('import').addEventListener('click', () => {
      const json = window.prompt('Paste settings JSON:');
      if (json) vscode.postMessage({ type: 'import', json });
    });
    document.getElementById('reset-all').addEventListener('click', () => vscode.postMessage({ type: 'resetAll' }));
    document.getElementById('close').addEventListener('click', () => vscode.postMessage({ type: 'close' }));

    window.addEventListener('message', (event) => {
      const message = event.data;
      if (message.type === 'settingsState') {
        // Values only: the tree and the pane are re-rendered by the host.
        const state = message.state;
        for (const [key, value] of Object.entries(state.values || {})) {
          const control = document.querySelector('[data-setting="' + key + '"]');
          if (!control) continue;
          if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = value === true;
          else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) control.value = String(value);
          const rangeValue = document.querySelector('[data-range-value="' + key + '"]');
          if (rangeValue) rangeValue.textContent = value;
        }
      }
    });
  </script>
</body>
</html>`;
}
