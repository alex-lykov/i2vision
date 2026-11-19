---
id: T20
title: "Align provider settings JSON with the provider profiles"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T20"
created: 2026-11-19
commits: []              # append SHAs at close
closed: 2026-11-19
---

## Goal

`.vscode/i2-vision-settings.json` is the second place a provider's model is
declared, and nothing kept it in step with `PROVIDER_PROFILES`. The T19 fix
made `free-deepseek` serve exactly one logical model (`deepseek-v4.1-flash`
with thinking/search as request options), but this workspace's settings file
still pinned `providers["free-deepseek"].model.model = "deepseek-chat"` — an id
the proxy now only accepts as a deprecated alias. The Settings panel showed it,
`modelProfiles` typed into the file is a string while the enum patch expected an
array, and an id that left the profile's list was shown by the `<select>`
without any matching option.

Give the settings MVVM one reconciliation step — driven from the same
`PROVIDER_PROFILES` inventory the pickers use — that rewrites a provider's
settings block onto what the profile declares (model id, request-shape
switches, context length) and persists the result, so the UI, the JSON and the
runtime always name the same model.

## Plan

- [x] Add `reconcileProviderSettings(settings)` next to `PROVIDER_PROFILES`
      usage: for every profile, clamp `providers.<id>.model.model` through
      `staleModelAliases` / `models` / `defaultModel`, migrate a `modelProfiles`
      entry that names a stale id, and fill a missing model block from the
      profile defaults; leave unknown providers alone.
- [x] Call it from `SettingsStore.load()` / `reloadFromDisk()` and persist only
      when the reconciliation actually changed something.
- [x] Re-run `patchModelEnumFromProfiles` on every store reload, and treat a
      `modelProfiles` string as a JSON document so the enum follows the file.
- [x] Insert an off-list stored value into the enum so the view can never show
      a `<select>` that does not contain the current model.
- [x] Align this workspace's `.vscode/i2-vision-settings.json` with the
      reconciled shape for `free-deepseek`.
- [x] Tests: reconcile unit cases (stale alias, off-list id, missing block,
      `modelProfiles` string, rate-limit preservation), store persistence,
      view-model enum after reload.
- [x] `tsc --noEmit`, jest, `sync:check` green.

## Acceptance criteria

- [x] AC1 — a stored `providers.<id>.model.model` that the profile only lists
      in `staleModelAliases` is rewritten to the alias target and persisted
      (evidence: `providers/__tests__/providerSettingsReconcile.test.ts` —
      "AC1: rewrites a stale alias and reports the provider";
      `agent/settings/__tests__/settingsReconcile.test.ts` — "AC1/AC5: repairs
      the free-deepseek alias on load and persists it").
- [x] AC2 — a stored id outside `profile.models` for a fixed-list provider
      falls back to `defaultModel`, and the rewritten value is saved to the
      JSON (evidence: `providerSettingsReconcile.test.ts` — "AC2: falls back to
      the profile default for an id outside its list"; persistence covered by
      the store test above).
- [x] AC3 — `providers.<id>.modelProfiles` given as a JSON string still drives
      the model enum, and an id that is not offered is still selectable
      (evidence: `providerSettingsReconcile.test.ts` — "AC3: migrates a stale
      id inside modelProfiles, array and JSON string";
      `settingsReconcile.test.ts` — "AC3: reads modelProfiles given as a JSON
      string" and "AC3: keeps the stored id selectable when no enum option
      matches it").
- [x] AC4 — a provider the profiles do not know is left byte-identical
      (evidence: `providerSettingsReconcile.test.ts` — "AC4: leaves an unknown
      provider untouched and reports no change"; `settingsReconcile.test.ts` —
      "AC4: does not rewrite a settings file that is already aligned"; plus
      "never fabricates or rewrites the free-deepseek rate-limiting block").
- [x] AC5 — this workspace's settings file names `deepseek-v4.1-flash` for
      `free-deepseek` (evidence: `.vscode/i2-vision-settings.json` now has
      `providers["free-deepseek"].model.model === "deepseek-v4.1-flash"` with
      its `rateLimiting` block unchanged; the file is git-ignored, so this is
      a workspace-level check).

## Log

### [2026-11-19] — Started
- created task file
- root cause: the settings JSON is only ever written by an explicit Save; the
  stale-id repair in `LocalAgentProvider` rewrites the agent YAML, never the
  JSON, so `providers.free-deepseek.model.model` kept the pre-T19 alias.
- planned: one reconciliation step in the settings model layer, called on load
  and on external reload, plus enum/view fixes for off-list values.

### [2026-11-19] — Implemented
- `src/providers/ProviderProfile.ts`: `reconcileModelId()`,
  `parseModelProfiles()`, `serializeModelProfiles()` and
  `reconcileProviderSettings()` (plus the `ProviderSettingsBlock` type). Only
  the model block and a stale `modelProfiles` entry are touched; every other
  field — notably `rateLimiting`, which `ProviderRateLimiter` applies for
  `free-deepseek` alone — is preserved, and the input object is returned
  unchanged when nothing needs repair.
- `src/agent/settings/model/SettingsStore.ts`: `load()` and `reloadFromDisk()`
  run the reconciliation and call `save()` only when a provider changed.
- `src/agent/settings/viewmodel/SettingsViewModel.ts`: the enum patch reads
  `modelProfiles` as array **or** JSON string, resets from `profile.models`
  first (it re-runs on every reload), and appends the stored id when no option
  matches so the `<select>` can display it.
- Workspace file reconciled: `free-deepseek` now names
  `deepseek-v4.1-flash`; the `rateLimiting` block is byte-identical.
- Gates: `tsc --noEmit` exit 0; jest 224 passed / 1 pre-existing failure
  (`no-provider-name-branches.test.ts`, unchanged offenders, not touched by
  this task); `npm run sync:check` exits 0.
- Incident: one intermediate edit left an empty `if` block in
  `reconcileProviderSettings`; removed before tests ran.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      exit 0
- [x] `@task:T20` removed from src — none were ever added (`findstr` returns 0)
- [x] `@doc:` anchors valid — this task added no `@doc:` anchors; the new code
      anchors are `@anchor:provider-settings-reconcile`
- [x] README updated — `Configuration → Providers` documents the settings-JSON
      reconciliation and the `rateLimiting` exception
- [x] changelog `(T20)` bullet added — `vscode-app/changelog.md` `## [Unreleased]`
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated — `vscode-app/journal.md`, newest entry
- [x] progress.md updated — `vscode-app/progress.md` table + Mermaid

### Touched files

- `vscode-app/src/providers/ProviderProfile.ts` — reconciliation helpers
- `vscode-app/src/agent/settings/model/SettingsStore.ts` — reconcile on
  load / external reload, persist only on change
- `vscode-app/src/agent/settings/viewmodel/SettingsViewModel.ts` — enum from
  string `modelProfiles`, off-list value kept selectable, re-patch on reload
- Tests: `vscode-app/src/providers/__tests__/providerSettingsReconcile.test.ts`,
  `vscode-app/src/agent/settings/__tests__/settingsReconcile.test.ts`
- Docs: `vscode-app/README.md`, `vscode-app/changelog.md`,
  `vscode-app/journal.md`, `vscode-app/progress.md`
- Workspace (git-ignored): `.vscode/i2-vision-settings.json`
