---
id: T22
title: "agent-tab model picker reads modelProfiles as array or JSON string"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T22"
  - "@anchor:provider-list"
created: 2026-11-21
commits:                 # appended at close; oldest first
  - fab1e3c
closed: 2026-11-21
---

## Goal

The agent-tab Model picker for an OpenAI-compatible provider shows the six
built-in `gpt-*` / `o1*` ids instead of the models declared in
`.vscode/i2-vision-settings.json → providers.openai.modelProfiles`. T20 made the
settings JSON accept `modelProfiles` as an **array or a JSON string** and taught
the Settings panel to parse both, but `AgentTabManager.fetchProviderModels()`
still gated on `Array.isArray(...)`. A string-valued block therefore skipped the
JSON path without throwing, left `declared` empty, and silently fell through to
the hardcoded `PROVIDER_PROFILES.openai.models` list — and `changeProvider()`
picked its default model from the same wrong list.

## Plan

- [x] `AgentTabManager.fetchProviderModels()`: parse `modelProfiles` with
      `parseModelProfiles()` so array and JSON-string forms behave identically,
      de-duplicate ids, and log when a declared-but-unreadable block falls back
      to the profile list.
- [x] Read the provider block from `this.settingsManager` instead of
      `vscode.extensions.getExtension('i2vision')` (the publisher id) plus a
      second `AgentSettingsManager.getInstance()`.
- [x] Regression test `agentTabModelList.test.ts` (array, JSON string,
      de-duplication, no-profiles fallback, malformed-string fallback + log).
- [x] Rebuild `out/` so the shipped JS matches the committed source.
- [x] `tsc --noEmit`, jest, `sync:check` green.

## Acceptance criteria

- [x] AC1 — a provider whose `modelProfiles` is stored as a JSON array offers
      exactly the declared model ids in the picker (evidence:
      `src/agent/__tests__/agentTabModelList.test.ts` — "uses an array
      `modelProfiles` from the settings JSON").
- [x] AC2 — the same block stored as a JSON **string** offers the declared ids
      instead of the hardcoded profile list (evidence: same file — "uses a
      `modelProfiles` value stored as a JSON string (T20 form)").
- [x] AC3 — a provider with no `modelProfiles` still gets the profile list, and
      a malformed string falls back with an explanatory log line (evidence: same
      file — "falls back to the profile list when the provider declares none",
      "falls back ... for a malformed `modelProfiles` and says so").
- [x] AC4 — the shipped build carries the fix (evidence: `out/agent/AgentTabManager.js`
      `fetchProviderModels` calls `parseModelProfiles` and logs
      `modelProfiles for <id> declared no model ids`; `out/` is git-ignored).

## Log

### [2026-11-21] — Started
- created task file
- root cause: `fetchProviderModels()` accepted `modelProfiles` only as an
  array (`Array.isArray`), while T20 stores it as an array *or* a JSON string.
  A string value skipped the JSON branch silently, so `declared` stayed empty
  and the picker returned `PROVIDER_PROFILES.openai.models`
  (`gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`, `gpt-3.5-turbo`, `o1`, `o1-mini`).
  Reproduced with a temporary test: array -> declared ids, string -> the six
  hardcoded ids.
- also found: the block was read through `vscode.extensions.getExtension('i2vision')`
  (publisher id, so `undefined`) and a second `getInstance()`; it only worked
  because the constructor had already created the singleton.

### [2026-11-21] — Implemented
- `src/agent/AgentTabManager.ts`: `fetchProviderModels()` now calls
  `parseModelProfiles()` (imported from `providers/ProviderProfile`), reads
  `this.settingsManager.getSettings().providers[providerId]`, de-duplicates ids
  in a `Set`, and logs `modelProfiles for <id> declared no model ids; using the
  provider profile list` when a declared block yields nothing.
- `src/agent/__tests__/agentTabModelList.test.ts`: 5 cases (array, JSON string,
  de-duplication, absent profiles, malformed string + log).
- Rebuilt `out/`.

### [2026-11-21] — Closed
- Gates: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` exit 0;
  `node ./node_modules/jest/bin/jest.js src/agent/__tests__/agentTabModelList.test.ts`
  5 passed; `npm run sync:check` exit 0 (`21 tasks known`).
- Touched: `vscode-app/src/agent/AgentTabManager.ts` (picker reads the settings
  JSON through `parseModelProfiles`), `vscode-app/src/agent/__tests__/agentTabModelList.test.ts`,
  `vscode-app/README.md` (configuration → provider model list),
  `vscode-app/changelog.md` (`(T22)` bullet), `vscode-app/journal.md`,
  `vscode-app/progress.md`, this task file.
- Tags: no `@task:T22` markers were planted in `src` (the durable spot keeps
  `@anchor:provider-list`), so nothing had to be removed.
- `out/` is git-ignored; the shipped `fetchProviderModels` now parses
  `modelProfiles` and logs the fallback reason.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      exit 0
- [x] `@task:T22` removed from src — none were ever added (`findstr` returns 0)
- [x] `@doc:` anchors valid — this task added none; it reuses
      `@anchor:provider-list`
- [x] README updated — `Configuration → Providers` states that `modelProfiles`
      (array or JSON string) wins over the profile's built-in list
- [x] changelog `(T22)` bullet added — `vscode-app/changelog.md` `## [Unreleased]`
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated — `vscode-app/journal.md`, newest entry
- [x] progress.md updated — `vscode-app/progress.md` table + Mermaid
