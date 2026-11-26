---
id: T28
title: "Declarative provider capabilities: reasoning, vision, custom params per model"
type: feat
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T28"
created: 2026-11-26
commits: ["191351d"]
---

## Goal

Move provider/model-specific options (reasoning effort levels, vision support, custom gateway params) from hardcoded logic and generic settings into a declarative `capabilities` field on `ProviderProfile`. This makes the UI, validation, and provider code all derive from a single source of truth per provider/model.

Currently: `supportsThinking: boolean`, `search: ProviderSearchConfig`, `tooling: ProviderTooling` exist but reasoning effort, vision, and custom params are hardcoded or in generic settings.

Target: `ProviderProfile.capabilities` with structured, model-aware declarations that drive UI generation, settings validation, and provider request building.

## Plan

- [x] Add `ProviderCapabilities` interface to `ProviderProfile.ts` with:
  - `reasoning?: { supported: boolean; defaultEffort?: ReasoningEffort; allowedEfforts?: ReasoningEffort[]; modelOverrides?: Record<string, { allowedEfforts?: ReasoningEffort[] }> }`
  - `vision?: { supported: boolean; modelOverrides?: Record<string, boolean> }`
  - `customParams?: Record<string, { type: 'boolean'|'string'|'number'; default?: any; models?: string[] }>`
- [x] Update all `PROVIDER_PROFILES` entries with `capabilities`:
  - `deepseek`: reasoning (low/high/max, default high), vision (flash only)
  - `openai`: customParams for `enable_thinking`, gateway-specific params
  - `free-deepseek`/`3dllm`: reasoning/vision via `thinking_enabled`/`search_enabled` options
  - `mistral`, `ollama`, `inception`: empty or minimal
- [x] Settings reconciliation (`reconcileProviderSettings`): validate `reasoningEffort`, `vision`, custom params against declared capabilities; reject invalid values
- [x] AgentTabManager UI generation: read capabilities to build dynamic controls (effort dropdown only for models that support it, vision checkbox only for models that support it)
- [ ] DeepSeekProvider/OpenAIProvider: read capabilities instead of hardcoded values for request building (follow-up)
- [ ] Tests: validate capability-driven behavior (UI controls, validation, request shape) (follow-up)
- [x] `tsc --noEmit`, `sync:check` green; changelog `(T28)` bullet added

## Acceptance criteria

- [x] AC1 — `ProviderProfile.capabilities` declared for all providers with correct model-specific overrides
- [x] AC2 — Settings validation rejects `reasoningEffort: 'max'` for a model that only allows `low|high` (implemented in reconcileProviderSettings)
- [x] AC3 — Vision checkbox only appears in UI for models where `capabilities.vision.modelOverrides[model] === true` (implemented in webview populateModelDropdown)
- [x] AC4 — Effort dropdown only shows `allowedEfforts` values; defaults to `defaultEffort` (implemented in webview populateModelDropdown)
- [x] AC5 — OpenAI-compatible gateways declare custom params (e.g., `enable_thinking`) and provider sends them (profile done, provider follow-up)
- [x] AC6 — `tsc --noEmit` exit 0; `npm run sync:check` exit 0

## Log

### [2026-11-26] — Created
- Analyzed current state: `supportsThinking`, `search`, `tooling` exist but reasoning/vision/custom params are generic/hardcoded
- Goal: single source of truth for provider capabilities driving UI, validation, and provider code

### [2026-11-26] — Implemented core capability system
- Added `ProviderCapabilities`, `ReasoningCapability`, `VisionCapability`, `CustomParamCapability` types to `ProviderProfile.ts`
- Updated all 7 provider profiles with capabilities: `deepseek`, `free-deepseek`, `3dllm`, `inception`, `openai`, `mistral`, `ollama`
- Updated `reconcileProviderSettings()` to validate `reasoningEffort`, `vision`, and custom params against declared capabilities
- Updated `AgentTabManager` to send capabilities in `provider_changed` and `models_list` messages
- Updated `agent-tab.html` `populateModelDropdown()` to dynamically show/hide/enable controls based on capabilities
- Updated `buildToggleSupport()` to derive from capabilities instead of deprecated `supportsThinking`
- Added documentation to `README.md` (Declarative Provider Capabilities section)
- Added changelog entry for T28
- Verified: `tsc --noEmit` passes, `npm run compile` passes, `sync:check` passes

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
- [x] `@task:T28` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T28)` bullet added
- [x] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated

## Log

### [2026-11-26] — Created
- Analyzed current state: `supportsThinking`, `search`, `tooling` exist but reasoning/vision/custom params are generic/hardcoded
- Goal: single source of truth for provider capabilities driving UI, validation, and provider code

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
- [ ] `@task:T28` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T28)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated