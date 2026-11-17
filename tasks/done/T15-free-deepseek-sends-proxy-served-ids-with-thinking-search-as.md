---
id: T15
title: "free-deepseek sends proxy-served ids with thinking/search as options"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
  - docs/guides/VSCODE-PROVIDER-MODEL-SELECTION.md#freedeepseek-proxy-options-driven
  - docs/architecture/free-deepseek-contract-progress.md#journal
tags:
  - "@anchor:free-deepseek-real-model"
created: 2026-11-17
commits: [165b33a]
closed: 2026-11-17
---

## Goal

Every `free-deepseek` turn failed instantly with
`400 invalid_model: Unknown model: deepseek-v4.1-flash`. T14 had pinned the
*logical* model name as the wire id, but the proxy does not serve that name at
all: `GET /v1/models` lists only its own ids (`deepseek-chat`, `deepseek-v3`,
`deepseek-default`, `deepseek-reasoner`, `deepseek-r1`, `*-search`,
`deepseek-expert`, `deepseek-v4-pro`) and `POST /v1/chat/completions` rejects
everything else. The provider must therefore send an id the proxy serves while
the thinking / search toggles travel as request options — the *options-driven*
contract the provider is named after, without inventing a model id.

## Plan

- [x] Reproduce the live 400 through `CLI.callLLM(..., 'free-deepseek')`.
- [x] Wire model = `deepseek-chat` for the Flash family, `deepseek-v4-pro` for
      the Expert tier (`mode: flash | expert` request option); thinking/search
      never change the id.
- [x] Picker inventory: `['deepseek-chat', 'deepseek-v4-pro']`, default
      `deepseek-chat`; retired spellings (`deepseek-v4.1-flash`,
      `deepseek-v4-flash`, `deepseek-coder`) still migrate on load.
- [x] Keep routing: the retired logical names still reach the `free-deepseek`
      provider, never the official API.
- [x] Tests + docs.

## Acceptance criteria
- [x] AC1 — no request ever carries a model id the proxy does not serve
      (evidence: `FreeDeepSeekProvider.test.ts` "never sends a model id outside
      the proxy id list", suite 11/11 passing)
- [x] AC2 — the live `400 invalid_model` is gone for the Flash and Expert tiers
      (evidence: live probe through the compiled `FreeDeepSeekProvider` against
      `http://localhost:9655` — `requested=deepseek-chat → model=deepseek-chat`,
      `requested=deepseek-v4-pro → model=deepseek-v4-pro`,
      `requested=deepseek-v4.1-flash → model=deepseek-chat`; no `invalid_model`
      any more, the proxy now stops on its own `500 … PoW … Auth may be
      expired … npm run auth`, an external Web-login condition)
- [x] AC3 — the picker/profile only lists served ids and still migrates the
      retired logical name (evidence: `ProviderFactory.test.ts` "should offer
      only ids the free-deepseek proxy actually serves" + "should keep proxy ids
      on the free-deepseek provider"; profile `models: ['deepseek-chat',
      'deepseek-v4-pro']`, `staleModelAliases` maps `deepseek-v4.1-flash`,
      `deepseek-v4-flash`, `deepseek-coder` → `deepseek-chat`)
- [x] AC4 — thinking/search stay options, not model ids
      (evidence: `FreeDeepSeekProvider.test.ts` "sends thinking as an option
      without switching to a reasoner id" + "keeps the same wire id with both
      toggles off")

## Verification
- `node ./node_modules/typescript/bin/tsc --noEmit -p ./` → exit 0.
- `node ./node_modules/typescript/bin/tsc -p ./` (build) → exit 0 (the stale
  `out/` from the T14 build still sent the logical id; rebuilt before the live
  probe).
- `jest src/providers` → 4 suites / 68 tests passed.
- `jest src/agent` → 6 suites / 48 tests passed (includes
  `no-provider-name-branches`, `providerList`, `changeProvider`,
  `searchRequestComposition`, `serverSideSearch`, `toolMessageOrder`).
- `npm run sync:check` → ok, 14 tasks known.

## Log

### [2026-11-17] — Started
- Live probe reproduced `400 {"error":{"message":"Unknown model:
  deepseek-v4.1-flash","type":"invalid_model", ...}}` on every turn.
- Planned: serve-able wire id + options, picker parity, tests, docs.

### [2026-11-17] — Root cause (git archaeology, not a guess)

Provenance of the wire id, oldest first:

| Commit | Date | What it did |
|---|---|---|
| `98d9fc6` | 2026-10-14 | 3dllm refactor: one real model `deepseek-v4.1-flash` + thinking/search/vision options (`DEEPSEEK_REAL_MODEL`) |
| `43e24ec` | 2026-10-18 | Extracted that into `FreeDeepSeekProvider` and made the wire model an **alias** (`resolveProxyAlias` → `deepseek-chat` / `deepseek-reasoner` / `*-search`). Commit message: "wire model resolved to proxy-accepted aliases only". A code comment in `cliIntegration.ts` even recorded: *"the proxy rejects 'deepseek-v4.1-flash'"* |
| `5d6b6e1` | 2026-10-20 | Added `thinking_enabled` alias fallback (reasoning deltas) |
| `1951ba0` | 2026-10-28 | Added `body.options` (+ `search_enabled` fallback), `session_id`, `sources`, `session_expired`. Verified live: *"E2E probe against :9655 returned 200"* — i.e. the alias was the working wire model |
| `8c2e1eb` | 2026-10-29 | Web-search card; still `alias=${alias}` |
| `9949ea2` | 2026-11-16 | Removed the **CLI** alias mapping (harmless; the provider is reached through `ProviderFactory`) |
| `d97c01e` | 2026-11-15 | Profile layer: `models: ['deepseek-v4.1-flash']`, `staleModelAliases` collapsing **every** proxy id into the logical name |
| `c3bcaf2` | 2026-11-17 | **The behaviour-changing commit.** T14 replaced `resolveProxyAlias(model, opts)` with a pass-through returning `FREE_DEEPSEEK_REAL_MODEL` and sent that logical name as `body.model`, claiming "every alias maps to the one real model". That name is not in the proxy's served list, so `POST` → `400 invalid_model` |

So the regression is `c3bcaf2`: T14 was based on the README claim that
`deepseek-v4.1-flash` is a *working alias* of the proxy. Live it is not.

The "the proxy was adapted for free-deepseek" assumption does not hold either:
the proxy keeps the alias contract (upstream README: *"все aliases теперь
отправляют в Web API один и тот же `model_type: default` и отличаются только
`thinking_enabled`/`search_enabled`"*), and `deepseek-v4.1-flash` appears only
in its documentation table — `GET /v1/models` (the list the proxy actually
validates against) does not expose it:
`curl -X POST /v1/chat/completions -d '{"model":"deepseek-v4.1-flash"}'` →
`400 Unknown model ... supported_models: [deepseek-chat, ...]`.

Conclusion: the last known-good contract is `43e24ec`…`8c2e1eb` — a proxy-served
base id plus explicit thinking/search options. T15 restores it without the
`*-search` alias switching (the base id stays `deepseek-chat`, options decide
the mode).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T15` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T15)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
