---
id: T19
title: "Restore the single-model contract for the free-deepseek provider"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
  - docs/guides/VSCODE-PROVIDER-MODEL-SELECTION.md#freepseek-proxy-options-driven
tags:
  - "@task:T19"
created: 2026-11-19
commits:                 # appended at close (oldest first)
  - "c6271f6"
closed: 2026-11-19
---

## Goal

The `free-deepseek` provider must expose ONE logical model,
`deepseek-v4.1-flash`, with thinking / web-search as request options. Today the
model dropdown lists the proxy's alias ids (`deepseek-chat`, `deepseek-v4-pro`)
and the provider translates the logical id back into those aliases with a
`mode: flash | expert` option, so the user sees the 3dllm alias scheme on a
provider that is not supposed to have one. Thinking and search must keep working
as provider capabilities (flags on the same model id), exactly as they did before
commit `165b33a` introduced the alias list, the Expert wire id and
`resolveProxyAlias()`. `3dllm` keeps its alias scheme untouched.

The user-visible outcome: the Model selector shows a single entry
`deepseek-v4.1-flash`, the Thinking and Search toggles change only the request
flags, and no request ever names `deepseek-chat` / `deepseek-v4-pro` from this
provider.

## Plan

- [x] `ProviderProfile.ts`: `free-deepseek` back to `defaultModel` /
      `models: ['deepseek-v4.1-flash']`; `staleModelAliases` maps every former
      proxy id (`deepseek-chat`, `deepseek-v3`, `deepseek-default`,
      `deepseek-reasoner`, `deepseek-r1`, `*-search`, `deepseek-expert`,
      `deepseek-v4-pro`, `deepseek-coder`, `deepseek-v4-flash`) to the logical
      id. `3dllm` profile unchanged.
- [x] `FreeDeepSeekProvider.ts`: drop `FREE_DEEPSEEK_EXPERT_WIRE_MODEL`,
      `FreeDeepSeekMode`, `resolveFreeDeepSeekMode`, `resolveProxyAlias`'s expert
      branch and the `mode` option; send `model: deepseek-v4.1-flash` with
      `thinking` / `search` (+ `*_enabled` mirrors, `options` block). Alias
      presets stay as *input only* (they seed the toggles, never the wire id).
      Rewrite the stale header comment that mixes both schemes.
- [x] `cliIntegration.ts`: the transport used by agent turns
      (`createProviderForType` → `createProviderFromConfig` →
      `createHTTPProvider`) must not translate or drop the free-deepseek pick:
      `keepSelected` no longer excludes `free-deepseek`, and the shim must send
      the logical id with the option flags (no `deepseek-v4-pro` default).
- [x] Tests: update `FreeDeepSeekProvider.test.ts` (wire id + options),
      `ProviderFactory.test.ts` (picker inventory), add a regression case for
      the transport path in `selectedModelRouting` if it can express it.
- [x] Docs: README `### Providers` free-deepseek paragraph, the selection guide,
      changelog `(T19)` under `[Unreleased]`.

## Acceptance criteria

- [x] AC1 — the `free-deepseek` profile offers exactly one model,
      `deepseek-v4.1-flash`, and `defaultModel` is the same id (evidence:
      `ProviderFactory.test.ts` — "AC1: offers the single logical model the
      proxy serves"; `src/providers/ProviderProfile.ts:262`).
- [x] AC2 — `FreeDeepSeekProvider.callAPI` sends `model: 'deepseek-v4.1-flash'`
      for every combination of the thinking / search toggles and never sends
      `deepseek-chat` or `deepseek-v4-pro` (evidence:
      `FreeDeepSeekProvider.test.ts` — "AC2: never puts a proxy alias id on the
      wire", 12 legacy ids x 4 toggle combinations).
- [x] AC3 — thinking and search still reach the wire as flags when the toggles
      are on (evidence: `FreeDeepSeekProvider.test.ts` — "AC3: sends thinking as
      an option on the same id", "AC2/AC3: sends the single model id with search
      as an option").
- [x] AC4 — a stored legacy id (`deepseek-chat`, `deepseek-v4-pro`,
      `deepseek-reasoner-search`, …) is still accepted from a config and routed
      to this provider (evidence: `ProviderProfile.ts` `staleModelAliases`,
      `FreeDeepSeekProvider.test.ts` — "AC4: a stored legacy id seeds the
      options but is never sent", `ProviderFactory.test.ts` — "AC4" aliases
      loop).
- [x] AC5 — the 3dllm alias scheme is unchanged (evidence:
      `src/providers/ProviderProfile.ts:307` still `defaultModel:
      'deepseek-chat'` with no `models` list; `ProviderFactory.test.ts` 3dllm
      cases green in the same run).
- [x] AC6 — `tsc --noEmit` exits 0 and `npm run sync:check` exits 0
      (evidence: `## Log`).

## Log

### [2026-11-19] — Started
- created task file; root cause recorded: `165b33a` replaced the T14
  single-model profile (`models: ['deepseek-v4.1-flash']`) with the proxy alias
  ids and taught the provider to re-alias them through `mode: flash | expert`.
- proxy side: restoring the single-model build is out of scope here; no task for it.
- planned: profile → provider → transport shim → tests → docs.

### [2026-11-19] — Implemented
- `ProviderProfile.ts`: `deepseek-v4.1-flash` is the only free-deepseek model;
  14 former proxy ids migrate to it; the official `deepseek` profile no longer
  claims `deepseek-v4.1-flash` (`proxySchemeBoundary`).
- `FreeDeepSeekProvider.ts`: one wire id + `thinking` / `search` / `vision`
  flags (+ `*_enabled` mirrors, `options` block); `mode`, the expert wire id and
  `resolveFreeDeepSeekMode` removed; header rewritten; `@task:T19` tags added.
- `cliIntegration.ts`: the selected free-deepseek pick is kept (no more forced
  profile default), the `deepseek-v4-pro` provider-wide default is gone, and
  free-deepseek turns now build `FreeDeepSeekProvider` through
  `ProviderFactory` instead of the generic HTTP shim.
- Tests: `FreeDeepSeekProvider.test.ts` rewritten (AC2/AC3/AC4),
  `ProviderFactory.test.ts` (AC1/AC4), `selectedModelRouting.test.ts` (two T19
  cases).
- Docs: README (table + providers section), `docs/README.md`,
  `docs/guides/VSCODE-PROVIDER-MODEL-SELECTION.md`, changelog `(T19)`.
- Verification: `node ./node_modules/jest/bin/jest.js src/providers
  src/agent/__tests__ src/agent/settings` → `Tests: 1 failed, 156 passed`; the
  single failure is `no-provider-name-branches.test.ts`, reproduced on a clean
  tree (stash) before any T19 change, flagging pre-existing
  `settings/registry/builtinSettings.ts:104-121`. All T19 suites pass.
  `tsc --noEmit` (local compiler) exit 0.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green (`tsc --noEmit` exit 0)
- [x] anchor kept (`@task:T19` converted to `@anchor:` at every long-lived
      contract point: `free-deepseek-real-model`, `-single-model`,
      `-legacy-presets`, `-wire-id`, `-transport`; `search_files` for
      `@task:T19` in `vscode-app/src` returns 0; `sync:check` green)
- [x] `@doc:` anchors valid (`sync:check` exit 0)
- [x] README updated (provider table + `### Providers`)
- [x] changelog `(T19)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
