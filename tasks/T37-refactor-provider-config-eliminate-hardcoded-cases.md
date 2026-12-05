---
id: T37
title: "Refactor provider config — eliminate hardcoded provider cases in favor of data-driven YAML/settings"
type: chore
status: in-progress
priority: P2
progress: 25
docs:
  - README.md#tool-calling
  - changelog.md#unreleased
tags:
  - "@task:T37"
created: 2026-12-05
commits: []
---

## Goal

Replace scattered hardcoded provider-type `switch`/`if` branches in `cliIntegration.ts`, `SessionManager.ts`, and related code with data-driven resolution from `resources/providers/<id>.yaml` (capabilities, quirks, endpoints) and `.vscode/i2-vision-settings.json` (`providers.<id>.authentication.apiKey`, `providers.<id>.url.baseUrl`). This consolidates the single source of truth, removes ~50 hardcoded provider checks, and makes adding a new provider a YAML-only change.

## Plan

- [ ] **cliIntegration.ts `getCapabilities()`**: read `streaming`, `sessionManagement`, `contextCompaction`, `authRequired` from provider YAML `capabilities` / `auth` instead of hardcoded `providerType === '...'` checks
- [ ] **cliIntegration.ts `callHTTPProvider()`**: move Atria-specific `body.thinking` normalization to `quirks.optionsBlock` or `sanitize` in YAML; remove `if (providerType === 'atria')` branch
- [ ] **cliIntegration.ts key forwarding**: generic `config[<id> + 'ApiKey']` = resolved key for any provider with `authentication.apiKey` in settings; drop manual `atriaApiKey` / `mistralApiKey` assignments
- [ ] **SessionManager.ts `resolveProviderBaseUrl()`**: read `providers.<id>.url.baseUrl` from settings JSON; only 3dllm/free-deepseek proxy path remains special
- [ ] **ProviderFactory.ts `resolveApiKey()` / `resolveBaseUrlSetting()`**: consolidate with CLI path — both read `providers.<id>` block, remove legacy fallback chains
- [ ] **ProviderFactory.ts `atria` case**: migrate to `OpenAIProvider` + provider YAML `kind: openai-compatible` + registry config (already close); remove dedicated case
- [ ] **Verify**: TypeScript check passes; all existing providers (atria, openai, mistral, deepseek, ollama, inception, 3dllm, free-deepseek) still instantiate correctly via `ProviderFactory.createProvider()` and `CLI.createProviderForProvider()`

## Log

### [2026-12-05] — Checkpoint (partly done)
- added `@task:T37` tags at all code touch points (9 files)
- generic apiKey-resolution helper `resolveProviderApiKey()` added
- per-provider if-branches in `getCapabilities()`, `callHTTPProvider()`, `isAvailable()`, and `createProviderForProvider()` replaced with generic lookups via `PROVIDER_API_KEY_FIELDS` map + `resolveProviderApiKey()`
- TypeScript check passes (`--noEmit`)

### [2026-12-05] — Started
- Taking T37: begin data-driven provider config refactor
- first: catalog hardcoded provider branches and add `@task:T37` tags at each touch point

### [2026-12-05] — Created
- created task file
- planned: 6 main refactoring areas targeting ~50 hardcoded provider checks

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T37` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T37)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated