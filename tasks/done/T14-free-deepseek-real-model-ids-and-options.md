---
id: T14
title: "free-deepseek: send the real model id with thinking/search options"
type: fix
status: done
priority: P1
progress: 100
docs:
  - docs/guides/VSCODE-PROVIDER-MODEL-SELECTION.md#freedeepseek-proxy-options-driven
  - docs/architecture/free-deepseek-contract-progress.md#journal
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T14"
created: 2026-11-17
commits:
  - c3bcaf2
closed: 2026-11-17
---

## Goal

The `free-deepseek` provider had regressed to the 3dllm alias scheme: whenever
thinking/search was on, the request named a wire **alias** (`deepseek-chat`,
`deepseek-reasoner`, `*-search`) instead of the single real model id
`deepseek-v4.1-flash`, and the option flags were no longer derived from the
toggles. free-deepseek is supposed to send its real model id and activate
options (thinking / search / vision) as request fields — that is what the
Sep-2026 rework established (the alias scheme belongs to `3dllm` only).

## Plan

- [x] `FreeDeepSeekProvider`: always send `model: 'deepseek-v4.1-flash'`; derive
      `thinking` / `search` / `vision` from the request flags (alias presets as
      fallback only) and put them in the body (`thinking`, `search`, `vision`,
      `thinking_enabled`, `search_enabled`, `options`).
- [x] `resolveProxyAlias` no longer rewrites the model id (kept for callers, it
      returns the real id).
- [x] Stale comments in `cliIntegration.ts`, `DeepSeekModels.ts`,
      `ProviderProfile.ts` corrected so the alias scheme is documented as
      3dllm-only.
- [x] Tests pin the contract; docs updated.

## Acceptance criteria

- [x] AC1 — `resolveProxyAlias('deepseek-chat' | 'deepseek-reasoner-search' | 'deepseek-v4.1-flash')`
      all return `deepseek-v4.1-flash` (evidence:
      `PASS src/providers/3dllm/__tests__/FreeDeepSeekProvider.test.ts`, 7/7).
- [x] AC2 — The body sent for `thinking: true, search: true` keeps
      `model: 'deepseek-v4.1-flash'` and carries `thinking: true`, `search: true`,
      `thinking_enabled: true`, `search_enabled: true`, `options.{thinking,search}=true`
      (evidence: same test run; `src/providers/3dllm/FreeDeepSeekProvider.ts:203-232`).
- [x] AC3 — Local `tsc --noEmit -p ./` exits 0 and the FreeDeepSeek,
      provider-list, search-composition and ProviderFactory suites pass
      (evidence: `TSC_OK`; jest 7/7 + 38/38).

## Log

### [2026-11-17] — Closed
- Restored the real-id + options contract in `FreeDeepSeekProvider.ts`
  (`@anchor:free-deepseek-real-model`); `resolveProxyAlias` is now a pass-through
  to the real id, so no caller can smuggle an alias onto the wire.
- Corrected the stale comments that described free-deepseek as using the 3dllm
  alias scheme (`cliIntegration.ts`, `DeepSeekModels.ts`,
  `@anchor:3dllm-alias-wire-model`, `ProviderProfile.ts`).
- Tests: `FreeDeepSeekProvider.test.ts` rewritten to pin id stability + option
  flags. Docs: provider guide table replaced, README provider section split
  free-deepseek / 3dllm, changelog `(T14)` bullet, contract-progress journal.
- Verified: `tsc --noEmit` exit 0; jest `FreeDeepSeekProvider.test.ts` 7/7,
  `providerList` + `searchRequestComposition` + `ProviderFactory` 38/38;
  `npm run sync:check` ok.
- Touched files: `vscode-app/src/providers/3dllm/FreeDeepSeekProvider.ts`,
  `vscode-app/src/providers/3dllm/DeepSeekModels.ts` (comment),
  `vscode-app/src/providers/3dllm/__tests__/FreeDeepSeekProvider.test.ts`,
  `vscode-app/src/providers/ProviderProfile.ts` (comment),
  `vscode-app/src/cliIntegration.ts` (comment), `vscode-app/README.md`,
  `vscode-app/changelog.md`,
  `vscode-app/docs/guides/VSCODE-PROVIDER-MODEL-SELECTION.md`,
  `vscode-app/docs/architecture/free-deepseek-contract-progress.md`.
- `@task:T14` tags converted to `@anchor:free-deepseek-real-model` /
  `@anchor:3dllm-alias-wire-model`.

### [2026-11-17] — Started
- Reproduced from the extension log: the provider was rework-regressed to the
  3dllm alias mapping, so the real-id + option contract was no longer honoured.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T14` removed from src (converted to `@anchor:free-deepseek-real-model` / `@anchor:3dllm-alias-wire-model`)
- [x] `@doc:` anchors valid
- [x] README updated
- [x] changelog `(T14)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
