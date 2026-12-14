---
id: T49
title: "Add Kilo Gateway as a keyless-capable free provider (Auto Free route)"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T49"
created: 2026-12-14
commits: []              # append SHAs at close
closed: 2026-12-14
---

## Goal

Kilo's free tier ("Auto Free") works without any user API key because the
**Kilo Gateway** (`https://ai-gateway.kilo.ai/api/v1`) authenticates free
models keylessly — its auth docs state the `Authorization` header is
"Required (unless free model)". Direct OpenRouter does not (401 keyless,
verified 2026-12-14), which is why the T47 `openrouter` provider cannot be
used keylessly for chat, while the same free models flow through the gateway.

Add a `kilo` provider mirroring the `openrouter` wiring (T47 pattern +
`bearer-optional` from T48):

- `resources/providers/kilo.yaml` — `kind: openai-compatible`, `openAi: true`,
  `auth.type: bearer-optional`, `keySetting: providers.kilo.authentication.apiKey`.
  Seed models = the keyless free ids verified against `GET /models`
  (2026-12-14): `kilo-auto/free` (default), `kilo-auto/efficient`,
  `kilo-auto/frontier`, `kilo-auto/balanced`, `kilo-auto/small`,
  `openrouter/free`, `meta/muse-ember-1.1:free`, `recursive/flint-v1.1:free`,
  `scaledown/toolcall:free`, `nvidia/nemotron-3.5-super-vl:free`,
  `nvidia/nemotron-3.5-lightning:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`,
  `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `~z-ai/glm-latest:free`,
  `z-ai/glm-5.3:free`, `upstage/solar-mini-4-5-free`.
- `resources/provider-prompts/kilo.yaml` — same generic base + TEXT-JSON
  contract as openai/openrouter (heterogeneous upstream models).
- `ProviderProfile` (`'kilo'` union + profile; `pricing: null` for the free
  tier; `authRequired: true` keeps the Settings key field visible for paid
  models), `ProviderFactory` case, `ProviderPromptConfigLoader` (3 spots),
  `cliIntegration` maps (`KILO_API_KEY` env, `kiloUrl`/`kiloApiKey` flat
  fields, `kilo:` branch in `createProviderFromConfig`), `AgentTabManager`
  label "Kilo Gateway".
- `.vscode/i2-vision-settings.json` — `providers.kilo` + `rateLimit.kilo`.
- Generalize the T48 401 hint: drop the hardcoded openrouter.ai URL so the
  hint is correct for both `bearer-optional` providers.

Verified live (no Authorization header, 2026-12-14):
`POST /chat/completions` `kilo-auto/free` → served by
`meta/muse-ember-1.1:free`, cost 0; `meta/muse-ember-1.1:free` → OK;
`google/gemma-4-31b-it:free` → 404 (not offered under that id).

## Plan

- [x] Verify gateway keyless behaviour (live calls + `/models` listing)
- [x] Add `resources/providers/kilo.yaml` + prompt YAML
- [x] Register in profile/factory/loader/cliIntegration/tab manager
- [x] Generalize 401 hint
- [x] Settings JSON + README + CHANGELOG
- [x] Verify: schema, `tsc`, compile, tests, `sync:check`; close task

## Log

### [2026-12-14] — Started
- created task file
- live checks: keyless `kilo-auto/free` → 200 (served `meta/muse-ember-1.1:free`, cost 0); keyless `meta/muse-ember-1.1:free` → OK; keyless `GET /models` → 469 entries incl. free/auto ids

### [2026-12-14] — Done
- `kilo.yaml` + `provider-prompts/kilo.yaml` added; definition schema-valid (ajv).
- Registered across profile/factory/prompt-loader/cliIntegration/tab-manager; key resolves from settings or `KILO_API_KEY`, sent only when configured.
- T48 401 hint generalized (no hardcoded provider URL) so it reads correctly for both `bearer-optional` providers.
- Verified: `tsc --noEmit` 0; `npm run compile` green (out/ refreshed — reload window picks it up); registry resolves `kilo | bearer-optional | default kilo-auto/free | 16 models`; targeted jest 58/58 (incl. no-provider-name-branches guard).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T49` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T49)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
- [ ] committed (owner commits after review — implementation left uncommitted; includes the uncommitted T48 set)

## Acceptance criteria

- [x] Selecting `kilo` with no key configured calls free models keylessly (gateway accepts; verified live for `kilo-auto/free` and `meta/muse-ember-1.1:free`).
- [x] The picker offers `kilo-auto/free` (default) plus the other seeded free ids; `kilo:&lt;model&gt;` qualified ids route correctly (first-colon rule).
- [x] With `KILO_API_KEY`/settings key configured it is sent — paid gateway models keep working.
- [x] `tsc --noEmit`, compile, targeted jest, and `sync:check` pass.
