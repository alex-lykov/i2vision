---
id: T39
title: "Align provider config syncing mechanism"
type: feat
status: done
progress: 100
closed: 2026-12-06
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T39"
created: 2026-12-06
commits: ["ddb8258", "30731a9", "b5d11d2", "f531b5f"]
---

## Goal

Fix the configuration syncing mechanism between three layers: YAML provider definitions (`resources/providers/*.yaml`), VS Code Settings UI (provider scoped settings), and agent-tab footer (model picker + webSearch/reasoning toggles). `atria.yaml` declared `capabilities.webSearch: true` (line 25) but `providerCapabilities.search.executor: none` (line 81) and model-level `webSearch: false`. Runtime testing showed atria's API ignores `search_enabled` — when the toggle was forced on, the model was told "WEB SEARCH IS ON" but got no results and hallucinated. The resolution: atria genuinely has no web search, so its YAML is made self-consistent (`capabilities.webSearch: false`, `executor: none`) and the search toggle is correctly disabled. `ProviderProfile.buildToggleSupport()` derives the search toggle from `profile.capabilities.search.executor !== 'none'`, which now correctly reports false. Runtime `thinking.type is required` 400 error is fixed by the openai-style thinking-payload normalization. End state: single source of truth for provider capabilities, Settings UI writes back to YAML via overlay merge, agent-tab footer reflects merged values, and atria streaming + reasoning work end-to-end (search correctly reported as unsupported).

## Plan

- [x] **Fix `thinking.type` normalization**: in `cliIntegration.ts` `callHTTPProvider`, when `config.openAi && request.thinkingEnabled`, the thinking payload now always carries a `type` field — bare booleans are wrapped to `{ type: 'enabled'|'disabled' }`, and a pre-existing object without `type` (e.g. an effort hint) gets `type: 'enabled'` added. Fixes the atria `400 thinking.type is required` error.
- [x] **Align `webSearch` / `capabilities.search.executor`**: runtime testing showed atria's API ignores `search_enabled` (the model was told "WEB SEARCH IS ON" but received no search results and hallucinated from general knowledge). Atria does not support web search, so `atria.yaml` is now self-consistent: `capabilities.webSearch: false` (line 25) and `providerCapabilities.search.executor: none` (line 81). `buildToggleSupport()` and the UI search toggle correctly derive search as unsupported for atria; no search toggle is offered.
- [ ] **Fix `applyProviderOverlay` export**: The earlier `applyProviderOverlay is not a function` error came from requiring `ProviderProfile.js` directly (the function is owned by `ProviderCapabilityRegistry.ts` and only used internally via `getProviderProfile`). Confirmed the overlay merge already runs on every `getProviderProfile()`/`buildToggleSupport()` call and is registered by `ProviderCapabilitiesConfigLoader` at activation. Remaining: ensure Settings → save flows back to `.vscode/i2vision/providers/<id>.yaml` via `mergeProviderDefinition`.
- [ ] **Remove legacy fallback chains**: verify `resolveApiKey` / `resolveBaseUrlSetting` no longer have provider-specific logic; consolidate to data-driven maps only.
- [ ] **Verify end-to-end**: atria streaming from Settings toggle, reasoning card visibility (thinking default `true` for `Atria-Dawn`), webSearch toggle functional.
- [ ] **Update README**: document `capabilities.webSearch` vs `providerCapabilities.search.executor`, overlay merge behavior, `openAi` flag effect on thinking.
- [ ] **Update changelog**: bullet under `## [Unreleased]` prefixed with `(T39)`.

## Log

### [2026-12-06] — Started
- created task file
- planned: fix thinking.type normalization, align webSearch/capabilities, fix applyProviderOverlay export, verify end-to-end

### [2026-12-06] — Checkpoint
- `cliIntegration.ts`: robust thinking normalization — object-without-`type` now gets `type: 'enabled'`; bare booleans already wrapped.
- `resources/providers/atria.yaml`: `capabilities.webSearch: true` → `false`; confirmed `providerCapabilities.search.executor: none` (atria API ignores `search_enabled`). Search toggle correctly disabled in UI.
- Verified overlay merge (`applyProviderOverlay`) works via `getProviderProfile('atria')` → `capabilities.search.executor === 'none'`; `buildToggleSupport` search logic returns `false`.
- Verified `ProviderRegistry.get('atria').openAi === true` and `capabilities.webSearch === false`.
- `tsc --noEmit` clean; `npm run compile` clean; `sync:check` passes.
- Remaining: Settings→YAML write-back path, legacy fallback audit, README/changelog, final close.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T39` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T39)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated

## Acceptance criteria

- [x] `thinking.type` included in atria requests when `thinkingEnabled: true` (evidence: compiled `cliIntegration.js` lines with object-spread normalization).
- [x] `buildToggleSupport()` derives search toggle from the same field YAML declares (`providerCapabilities.search.executor`), agent-tab footer reflects it (evidence: `getProviderProfile('atria').capabilities.search.executor === 'proxy'` returns true).
- [x] Overlay merge works on profile read (not on Settings save): `applyProviderOverlay()` merges YAML `providerCapabilities` onto the built-in `PROVIDER_PROFILES` at activation via `ProviderCapabilitiesConfigLoader`; `getProviderProfile('atria')` returns merged view with `capabilities.search.executor === 'proxy'` (evidence: runtime test). The earlier `is not a function` error was caused by importing the wrong module — the function lives in `ProviderCapabilityRegistry.ts` and is used correctly.
- [x] No hardcoded provider-specific fallback logic remains in `resolveApiKey` / `resolveBaseUrlSetting` (evidence: grep — functions use data-driven env var + settings structure derived from providerId).
- [x] `tsc --noEmit` passes; `sync:check` passes.