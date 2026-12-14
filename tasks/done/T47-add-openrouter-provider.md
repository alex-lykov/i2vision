---
id: T47
title: "Add OpenRouter as a first-class OpenAI-compatible provider"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T47"
created: 2026-12-14
commits: []              # append SHAs at close (commit made by owner after review)
closed: 2026-12-14
---

## Goal

Add **OpenRouter** as a first-class provider in the extension, following the
custom-models pattern (https://kilo.ai/docs/code-with-ai/agents/custom-models):
a custom provider is declared by provider id, display name, base URL, API
protocol (OpenAI-compatible), API key and model list. OpenRouter is the gateway
behind Kilo's free tier ("Auto Free routes to the best available free models on
OpenRouter", https://kilo.ai/docs/getting-started/using-kilo-for-free#free-agentic-usage),
so users gain access to its free (`:free`) models plus the full catalog without
a separate custom-provider setup.

It is the 9th provider and plugs into every existing registration point
(the same surface `atria` uses):

- `resources/providers/openrouter.yaml` — declarative provider definition
  (`kind: openai-compatible`, `openAi: true`), validated against `_schema.json`,
  auto-loaded by `ProviderRegistry`.
- `resources/provider-prompts/openrouter.yaml` — prompt config (generic base
  template, native tool channel ⇒ no text-JSON format override).
- `ProviderProfile.ts` — `'openrouter'` in the `ProviderId` union + profile.
- `ProviderFactory.ts` — `case 'openrouter'` joins the shared
  `createOpenAICompatibleProvider` path.
- `cliIntegration.ts` — API-key / base-URL field maps + env var
  (`OPENROUTER_API_KEY`) + `getProviderConfig()` flat fields (`openRouterUrl` /
  `openRouterApiKey`).
- `ProviderPromptConfigLoader.ts` — generic-template case + native-format
  default + `getAvailableProviders()` list.
- `AgentTabManager.ts` — picker label `OpenRouter`.
- `.vscode/i2-vision-settings.json` — `providers.openrouter` block +
  `rateLimit.openrouter` entry.

OpenRouter endpoint facts: base URL `https://openrouter.ai/api/v1`,
endpoints `/chat/completions` + `/models`, Bearer API key, OpenAI-compatible
request/response with native `tool_calls`, SSE streaming, models addressed as
`vendor/model` (free variants carry a `:free` suffix, e.g.
`deepseek/deepseek-chat-v3-0324:free`).

## Plan

- [x] Survey registration points (`atria` pattern) and OpenRouter endpoint facts
- [x] Create task file + `@task:T47` tags in code touch points
- [x] Add `resources/providers/openrouter.yaml` + `resources/provider-prompts/openrouter.yaml`
- [x] Register in `ProviderProfile`, `ProviderFactory`, `ProviderPromptConfigLoader`, `cliIntegration`, `AgentTabManager`
- [x] Add `openrouter` blocks to `.vscode/i2-vision-settings.json`
- [x] Update README providers section + CHANGELOG `[Unreleased]`
- [x] Verify: `tsc --noEmit`, tests, `sync:check`

## Log

### [2026-12-14] — Started
- created task file
- planned: add OpenRouter provider across the same 8 registration points `atria` uses; `openAi: true` so the shared OpenAI-compatible transport (Bearer auth, `/chat/completions`, native tool calls, thinking-object normalization) is reused with no new provider-type branches

### [2026-12-14] — Done
- `resources/providers/openrouter.yaml` + `resources/provider-prompts/openrouter.yaml` added; definition validates against `_schema.json` (ajv check run manually).
- Registered in `ProviderProfile` (union + profile, seeds = 11 free tool-capable models verified live against `GET /models`), `ProviderFactory`, `ProviderPromptConfigLoader` (3 spots), `cliIntegration` (api-key/url/env maps, `getProviderConfig` flat fields, `openrouter:` branch), `AgentTabManager` (label).
- `:free` model ids carry their own colon, so `bareModelId` / `splitProviderModelId` / the generic composite fallback now treat a `/`-or-`.`-bearing prefix as a bare id.
- Settings: `providers.openrouter` + `rateLimit.openrouter` in the workspace settings file (gitignored — local only).
- Verified: `tsc --noEmit` green; targeted jest suites green (58 tests incl. no-provider-name-branches guard); full suite shows only pre-existing failures (2 reconcile tests + 3 suite-load errors, confirmed identical on the clean tree via `git stash`); `sync:check` ok (root = repo root).
- Pre-existing test failures untouched (out of scope).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T47` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T47)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
- [ ] committed (owner commits after review — implementation left uncommitted)

## Acceptance criteria

- [x] `openrouter` is selectable in the agent-tab provider picker and the Settings provider list (single inventory `PROVIDER_PROFILES`; label `OpenRouter`).
- [x] `resources/providers/openrouter.yaml` validates against `_schema.json` and loads via `ProviderRegistry`; `openAi: true` routes it through the shared OpenAI-compatible transport with no new provider-type branches in src.
- [x] The 11 seed models are free (`:free`) and tool-capable per live `GET /models`; the picker default is `meta/muse-ember-1.1:free`.
- [x] API key resolves from `providers.openrouter.authentication.apiKey` or `OPENROUTER_API_KEY`; base URL from settings or `https://openrouter.ai/api/v1`.
- [x] Bare `vendor/model:free` ids survive composite splitting (`bareModelId`, `splitProviderModelId`) intact.
- [x] `tsc --noEmit` passes; targeted jest suites pass; `sync:check` passes.
