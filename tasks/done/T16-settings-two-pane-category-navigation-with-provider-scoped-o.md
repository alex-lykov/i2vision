---
id: T16
title: "Settings two-pane category navigation with provider-scoped options"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#settings-panel
  - changelog.md#unreleased
tags:
  - "@task:T16"
created: 2026-11-17
updated: 2026-11-17
commits: []              # append SHAs at close
---

## Goal

The Settings panel rendered every section as one long scrollable column and
hid "the other providers" with a client-side `style.display` pass. Replaced it
with a two-pane layout: a **2-level category tree on the left** (category →
section) and the **options of the selected section on the right**. Provider
options stopped being a global dropdown filter: the `Providers` category lists
the providers, and each provider node owns its options — the old global `Model`
section and the global `Rate Limiting` section moved into the provider node, so
`Providers → <provider>` shows URL / Authentication / Model / Rate Limiting for
that provider.

## Plan

- [x] `SettingsSchema`: add `group` to `SettingsSection`; `group: null` = category node.
- [x] `SettingDescriptor.section` accepts a path (`Agent/Streaming`); the registry
      builds `category → section` from it. `SettingsRegistry` gives provider nodes
      the path id (`providers/ollama`, `/model`, `/rate-limiting`) and groups
      `Model`, `Rate Limiting`, … under each provider as provider-owned children.
- [x] `builtinSettings`: non-provider descriptors use `Category/Section` paths;
      one model + rate-limiting descriptor set is generated per provider from
      `PROVIDER_PROFILES` with provider-scoped keys (`<provider>.model`,
      `<provider>.rateLimit.*`) — the global `Model` / `rateLimit.*` blocks are gone.
- [x] `SettingsViewModel`: `selectedSectionId` state + `setSelectedSection()`,
      default = `providers`; persisted in `globalState` as
      `settingsSelectedSection`. Optional `selectedSectionId` override for tests.
      Dotted keys are saved nested (`toSettingsRecord()`), and nested section
      items are walked (`allItems()`).
- [x] `SettingsWebviewHost`: handle `sectionSelected`; `providerChanged` unchanged.
- [x] `settingsViewBuilder`: two-pane shell (tree + options), renders only the
      selected node (a category renders its sections; a leaf renders itself).
- [x] Tests: schema categories, provider path ids, per-provider model/rate-limit
      keys, tree markup, right-pane markup, selection + fallback.
- [x] `tsc --noEmit`, jest (settings suite), `sync:check` green; README +
      changelog updated.

## Acceptance criteria

- [x] AC1 — `getHierarchicalSchema()` returns category nodes
      (`group === null`) for `Providers`, `Agent`, `Interface`, `Advanced` and
      grouped sections (`group === <category id>`) beneath them, in order.
      evidence: `providerList.test.ts` "AC1: the schema is category → section,
      two levels" — `cd vscode-app && node ./node_modules/jest/bin/jest.js
      src/agent/settings/__tests__/providerList.test.ts` → 14/14 pass;
      `src/agent/settings/registry/SettingsRegistry.ts:76` `getHierarchicalSchema()`.
- [x] AC2 — `Providers → <provider>` ids are `providers/<provider>[/<category>]`,
      each provider owns Model and Rate Limiting, keys are `<provider>.model` /
      `<provider>.rateLimit.*`, and exactly one node exists per profile id
      (legacy `3d-llm` folds into `3dllm`).
      evidence: tests "AC2: provider nodes own Model and Rate Limiting with
      provider-scoped keys" and "AC2: the provider list has exactly one node per
      profile id";
      `src/agent/settings/registry/builtinSettings.ts:75` `PROVIDER_SCOPED_SETTING_DESCRIPTORS`,
      `src/agent/AgentSettings.ts:133` `rateLimit: Record<string, RateLimitProfile>`,
      `src/agent/AgentBridge.ts:3509` `getRateLimitSettings()`.
- [x] AC3 — the page contains a nav tree (`#settingsTree`) with the category →
      section pairs and a right pane (`#settingsPane`) that shows the selected
      section's own options only.
      evidence: test "AC3: the tree shows the category → section pairs and the
      pane only the selection"; `src/agent/settings/view/settingsViewBuilder.ts:169`
      `buildSettingsView()`.
- [x] AC4 — `state.selectedSectionId` drives the pane, an unknown id falls back
      to `providers`, and selecting a node posts `sectionSelected`.
      evidence: test "AC4: the selection is marked and an unknown selection
      falls back to Providers"; `src/agent/settings/viewmodel/SettingsViewModel.ts:146`
      `setSelectedSection()`; `src/agent/settings/view/SettingsWebviewHost.ts:136`
      `sectionSelected` handler.
- [x] AC5 — `tsc --noEmit` exit 0 and the settings jest suite passes.
      evidence: `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      → exit 0; settings suite → 14/14 pass; `npm run sync:check` → `sync:check ok`.

## Log

### [2026-11-17] — Started
- created task file
- planned: two-pane tree (category → section) + options pane; provider-owned
  Model / Rate Limiting

### [2026-11-17] — Closed
- schema/registry: two-level tree, `providers/<id>[/<category>]` ids,
  `SETTINGS_CATEGORIES`, `parseSectionPath`, legacy ids folded onto profiles
- descriptors: `Agent/*`, `Interface/UI`, `Advanced/Logging` paths; per-provider
  Model + Rate Limiting sets; global Model / Rate Limiting removed
- view model: `selectedSectionId` (+ persistence), recursive item walk, nested
  save; `AgentBridge` reads the profile of the provider it talks to and applies
  `<provider>.model|temperature|contextLength`
- view: tree + pane shell, no dropdown filter, no client-side show/hide
- fixed while finishing: `toTree()` recursed without a depth bound (provider
  categories leaked into the tree); duplicate `ollama.baseUrl` descriptor and
  the `providers/3d-llm` extra node removed
- tsc 0, settings suite 14/14, sync:check ok; README `#settings-panel` +
  changelog added
