---
id: T48
title: "OpenRouter: make the API key optional (keyless free models)"
type: fix
status: done
priority: P2
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T48"
created: 2026-12-14
commits: []              # append SHAs at close
closed: 2026-12-14
---

## Goal

OpenRouter's free (`:free`) models are used without an API key, but the T47
wiring made the key mandatory in two places: the HTTP shim throws
`API key is not configured` when the resolved key is empty
(`cliIntegration.callHTTPProvider`), and `OpenAIProvider.validateConfiguration`
throws `OpenAI API key is required` on the factory path (also sending an empty
`Authorization: Bearer ` header). This task makes the key genuinely optional
for OpenRouter:

- `resources/providers/openrouter.yaml`: `auth.type: bearer-optional` (the
  schema enum already allowed it). Data-driven, no provider-name branch.
- `ProviderFactory.createOpenAICompatibleProvider` passes
  `authOptional: registryConfig?.auth?.type === 'bearer-optional'` into
  `OpenAIRequestDefaults`.
- `OpenAIProvider.validateConfiguration` tolerates an empty key when
  `authOptional`; `buildHeaders` only sends `Authorization` when a key exists.
- `cliIntegration`: `createProviderForProvider` forwards `authOptional` from
  the registry into the shim config; `callHTTPProvider` throws only when no
  key **and** auth is not optional, and sends the header only with a key.
- Profile: `transport.authRequired` stays `true` so the Settings UI keeps
  showing the (optional) API-key field for paid models; comment records that
  free models need none.

Note (verified 2026-12-14): OpenRouter currently answers keyless
`chat/completions` calls with 401 `No cookie auth credentials found` —
`GET /models` works keyless. Keyless is therefore the supported configuration,
but reliability today needs a free account key; the code no longer blocks when
one is absent.

## Plan

- [x] Verify upstream behaviour (keyless chat → 401 today; keyless /models OK)
- [x] YAML `bearer-optional` + profile comment
- [x] `OpenAIProvider` authOptional + header guard; factory wiring
- [x] `cliIntegration` shim authOptional wiring
- [x] README + CHANGELOG
- [x] Verify: `tsc --noEmit`, targeted jest, `sync:check`; close task

## Log

### [2026-12-14] — Started
- created task file
- live check: `POST /api/v1/chat/completions` without key → 401 `No cookie auth credentials found`; `GET /models` without key → 200

### [2026-12-14] — Done
- `openrouter.yaml` auth.type → `bearer-optional` (schema-valid).
- Factory passes `authOptional` from registry; `OpenAIProvider` tolerates empty key and omits the Authorization header when empty.
- Shim: `httpConfig.authOptional` from registry; `callHTTPProvider` throws only when no key and auth not optional, header only with a key.
- Profile keeps `authRequired: true` (Settings UI field stays visible for paid models) with an explanatory comment.
- Verified: `tsc --noEmit` 0; YAML schema-valid; targeted jest 58/58 (incl. no-provider-name-branches guard).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T48` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T48)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
- [ ] committed (owner commits after review — implementation left uncommitted)

## Acceptance criteria

- [x] Selecting `openrouter` with no key configured no longer fails fast in either transport (no `API key is not configured` / `OpenAI API key is required` throw, no empty `Bearer ` header).
- [x] With a key configured (settings or `OPENROUTER_API_KEY`) it is still sent — paid models and higher limits keep working.
- [x] Keyless behaviour is data-driven from the YAML `bearer-optional` auth type; no `providerType === 'openrouter'` branch exists (guard test green).
- [x] `tsc --noEmit` passes; targeted jest suites pass; `sync:check` passes.
