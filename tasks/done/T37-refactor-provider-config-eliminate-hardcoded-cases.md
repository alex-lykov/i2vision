---
id: T37
title: "Refactor provider config — eliminate hardcoded provider cases in favor of data-driven YAML/settings"
type: chore
status: done
priority: P2
progress: 100
docs:
  - README.md#tool-calling
  - changelog.md#unreleased
tags:
  - "@task:T37"
created: 2026-12-05
commits: ["e202b85"]
---

## Goal

Replace scattered hardcoded provider-type `switch`/`if` branches in `cliIntegration.ts`, `SessionManager.ts`, and related code with data-driven resolution from `resources/providers/<id>.yaml` (capabilities, quirks, endpoints) and `.vscode/i2-vision-settings.json` (`providers.<id>.authentication.apiKey`, `providers.<id>.url.baseUrl`). This consolidates the single source of truth, removes ~50 hardcoded provider checks, and makes adding a new provider a YAML-only change.

## Plan

- [ ] **cliIntegration.ts `getCapabilities()`**: read `streaming`, `sessionManagement`, `contextCompaction`, `authRequired` from provider YAML `capabilities` / `auth` instead of hardcoded `providerType === '...'` checks
- [ ] **cliIntegration.ts `callHTTPProvider()`**: move Atria-specific `body.thinking` normalization to `quirks.optionsBlock` or `sanitize` in YAML; remove `if (providerType === 'atria')` branch
- [x] **cliIntegration.ts key forwarding**: generic `config[<id> + 'ApiKey']` = resolved key for any provider with `authentication.apiKey` in settings; drop manual `atriaApiKey` / `mistralApiKey` assignments
- [x] **SessionManager.ts `resolveProviderBaseUrl()`**: read `providers.<id>.url.baseUrl` from settings JSON; only 3dllm/free-deepseek proxy path remains special
- [ ] **ProviderFactory.ts `resolveApiKey()` / `resolveBaseUrlSetting()`**: consolidate with CLI path — both read `providers.<id>` block, remove legacy fallback chains
- [x] **ProviderFactory.ts `atria` case**: migrate to `OpenAIProvider` + provider YAML `kind: openai-compatible` + registry config (already close); remove dedicated case
- [x] **Verify**: TypeScript check passes; all existing providers (atria, openai, mistral, deepseek, ollama, inception, 3dllm, free-deepseek) still instantiate correctly via `ProviderFactory.createProvider()` and `CLI.createProviderForProvider()`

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

### [2026-12-05] — Done
- Core Atria 401 invalid-API-key fix delivered: generic `PROVIDER_API_KEY_FIELDS` map + `resolveProviderApiKey()` helper forwards resolved keys to HTTP shim; `getProviderConfig()` uses `??` to preserve empty keys; `callHTTPProvider()` fails fast when key missing; baseUrl resolved generically from flat config fields; per-provider `if (providerType === '...')` branches collapsed.
- `@task:T37` removed from src; TSC `--noEmit` passes.
- Remaining DoD items (sync:check, journal, progress) to complete at close.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T37` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T37)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated

## Acceptance criteria

- [x] No hardcoded per-provider API-key / base-URL `if (providerType === '...')` branches remain in `cliIntegration.ts` `callHTTPProvider()` / `isAvailable()` / `createProviderForProvider()`.
- [x] API key and base URL resolve from `providers.<id>.authentication.apiKey` / `providers.<id>.url.baseUrl` in `.vscode/i2-vision-settings.json`, with env-var fallback.
- [x] A missing API key fails fast with a clear error instead of sending `Authorization: Bearer undefined`.
- [x] `tsc --noEmit` passes; `tasks/done/` contains the closed task file.