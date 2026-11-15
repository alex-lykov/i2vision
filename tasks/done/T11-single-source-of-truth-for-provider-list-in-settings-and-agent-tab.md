---
id: T11
title: "Single source of truth for the provider list in Settings and the agent tab"
type: feat
status: done
priority: P1
progress: 100
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T11"
created: 2026-11-15
commits: []              # append SHAs at close
closed: 2026-11-15
---

## Goal

One provider inventory (`PROVIDER_PROFILES`) must drive every provider picker,
and the Settings panel must show the options of the provider you selected —
including the official DeepSeek API added by T10.

Today there are three diverging lists: the Settings dropdown is derived from
`PROVIDER_PROFILES` but hard-selects index 0 (`3dllm`) and ignores the
selection stored in the view model (`settingsViewBuilder.ts:83`), the agent tab
ships a static `<option>` set that has no official `deepseek` entry at all
(`resources/agent-tab.html:357-361`), and `changeProvider` has no `deepseek`
branch for the session URL (`AgentTabManager.ts:1127-1142`). So a correctly
plumbed provider can be invisible in the UI after a reload even though the code
supports it.

## Scope

- **Hierarchy is the product**: the Settings view stays a tree —
  `Providers` → `<provider>` → `<category>` (URL / Authentication / …) — built by
  `SettingsRegistry.getHierarchicalSchema()`. This task must not flatten it. The
  dropdown is a *filter over the tree*, not a replacement for it.
- **The view model owns the inventory**, not the view. The builder renders
  `state`, never `PROVIDER_PROFILES` directly (the MVVM contract: model → view
  model → view).
- **Selection is state**: `selectedProvider` must survive a state push and be
  rendered as the `selected` option, instead of the current
  "first option wins" behaviour.
- Out of scope: provider rule CRUD, the `3dllm` / `3d-llm` id reconciliation
  (separate follow-up — the ids are persisted in agent YAML and need a
  migration), adding new providers.

## Plan

- [x] `SettingsState` gains `availableProviders: string[]` and
      `selectedProvider` is initialised from `model.defaultProvider` when the
      view model is constructed; the list is derived once from
      `PROVIDER_PROFILES` in `SettingsViewModel`.
- [x] `buildSettingsView` renders the dropdown from `state.availableProviders`
      with `state.selectedProvider` selected, and renders the provider tree as
      `Providers → provider → category` sections. Unknown stored providers fall
      back to the first available one (never an empty list).
- [x] Selecting a provider in the view posts `providerChanged`; the host calls
      `viewModel.setSelectedProvider()` and the single `settingsState` push
      re-renders both the dropdown and the filtered tree from one source.
- [x] The agent tab provider picker is generated from the same inventory: a
      `{providerOptions}` placeholder filled in `AgentTabManager.getWebviewContent()`
      replaces the static options and the five per-provider `selected`
      placeholders.
- [x] `changeProvider` gains a `deepseek` branch (session URL from
      `settings.deepseek.baseUrl`) — superseded by the profile-driven
      `resolveProviderBaseUrl()` / `createSessionManager()` pair, which covers
      every provider instead of one branch at a time.
- [x] Tests for the builder (options come from state, selection honoured,
      tree grouping preserved) and for the agent-tab option generation.
- [x] `tsc --noEmit`, jest, `sync:check` green.

## Acceptance criteria

- [x] AC1 — `buildSettingsView` renders exactly `state.availableProviders` as
      options, in the given order, with `state.selectedProvider` marked
      `selected` (evidence: `providerList.test.ts` — "AC1: renders exactly
      state.availableProviders, in order, with the selected one marked" and
      "AC1: falls back to the first provider when the selection is unknown").
- [x] AC2 — the Settings tree still contains `providers` as a root section with
      one child per provider and per-category grandchildren (evidence:
      `providerList.test.ts` — "AC2: keeps the Providers → provider → category
      tree", asserting section ids `providers/deepseek/url` and
      `providers/deepseek/authentication`).
- [x] AC3 — opening Settings with `model.defaultProvider: 'deepseek'` in the
      store preselects `deepseek` and shows its URL + Authentication sections
      (evidence: `providerList.test.ts` — "AC3: selecting deepseek renders its
      own options and hides other providers"; preselection resolved by
      `SettingsViewModel.resolveProvider()`).
- [x] AC4 — the agent tab picker lists every `PROVIDER_PROFILES` key including
      `deepseek`, with no `{selectedProvider…}` placeholder left in the
      rendered HTML (evidence: `providerList.test.ts` — "AC4: the template has a
      single placeholder and no static provider options" plus "AC4: the host
      fills every script-block placeholder the template declares").
- [x] AC5 — `changeProvider('deepseek')` builds a session manager using
      `settings.deepseek.baseUrl` (evidence: `changeProvider.test.ts` —
      "AC5: deepseek switches config but gets a stateless session manager";
      `resolveProviderBaseUrl('deepseek', settings)` returns
      `settings.deepseek.baseUrl`, and the URL is fed to
      `createSessionManager()`, which returns `NullSessionManager` because the
      official API profile declares `sessionManagement: false`).
- [x] AC6 — build and gate green: `node ./node_modules/typescript/bin/tsc
      --noEmit -p ./` exit 0, jest all green (12 suites / 118 tests),
      `npm run sync:check` exits 0 with `sync:check ok`.

## Log

### [2026-11-15] — Started
- created task file via `npm run task:new`
- analysis (from the T10 follow-up investigation): the Settings dropdown is
  view-derived from `PROVIDER_PROFILES` but hard-selects index 0; the agent tab
  list is static HTML without official `deepseek`; `changeProvider` has no
  `deepseek` case; `SettingsWebviewHost` caches its panel and never rebuilds
- planned: move the inventory into `SettingsState`, render from state, generate
  the agent-tab options from the same list, add the missing provider branch

### [2026-11-15] — Implementation and provider-boundary hardening
- all plan items implemented: `SettingsState.availableProviders` /
  `selectedProvider` drive the Settings view, the agent-tab picker is
  generated from `PROVIDER_PROFILES`, `buildToggleSupport()` carries
  `supportsThinking` / `supportsSearch`, and tests cover AC1–AC5.
- Smoke run found six defects, all fixed here:
  1. **Dead webview.** `{toggleSupport}` was added to the agent-tab script but
     never substituted, so the script did not parse and Send/Enter died.
     Fixed in `getWebviewContent()` (last replacement) + a regression test that
     checks every script-block placeholder has a replacement.
  2. **DeepSeek 400 on the second tool iteration.** Tool results were written
     as `role: 'tool'` without a preceding assistant `tool_calls` entry, so the
     API rejected the request and retried the same payload. The assistant
     history message now carries reconstructed `tool_calls`; auto-injected
     guidance is a `user` note, not a fake tool result; `repairToolMessageOrder()`
     demotes any remaining orphan before each request.
  3. **Proxy session manager against `api.deepseek.com`.** Session managers are
     now chosen by provider profile; stateless providers get `NullSessionManager`.
  4. **Duplicated streamed answer.** The completion branch replayed
     `textBuffer` after streaming it token by token.
  5. **Thinking on when the switch was off.** `thinkingExplicit` threads from
     YAML/toggle to the provider; thinking defaults to off; the request always
     states `thinking: {type}`.
  6. **Pickering gaps found while verifying the above.**
     - `deepseek.models` listed one id while `DEEPSEEK_MODELS` publishes two —
       the profile now reuses `DEEPSEEK_MODELS`.
     - `saveConfig()` dumped the internal `thinkingExplicit` flag into the
       user-editable agent YAML; the internal field is now stripped on save.
     - `AgentBridge.updateConfig()` could not set `thinkingExplicit`, so a
       provider/model switch kept the old explicitness; it now accepts it.
     - `changeProvider()` rebuilt the session manager with a provider-name
       `switch`; it now asks `createSessionManager()` for the profile's URL.
     - A model id that is neither live nor a known alias (e.g. a proxy id left
       over after switching to the official API) was sent verbatim; config load
       now falls back to the profile default and says so in the log.
     - `ProviderFactory`'s "unknown provider" error hard-coded a stale list;
       it now derives the list from `PROVIDER_PROFILES`.
     - Unsupported toggles were hidden; they are now visible-but-disabled with
       an explanation tooltip.
- README `Providers` table completed (all five providers) and the Inception
  base-URL source corrected.
- `tsc --noEmit` exit 0; providerList (8), changeProvider (2),
  no-provider-name-branches (1) and DeepSeekProvider (13) suites pass.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `tsc --noEmit -p ./` exit 0, `npm run compile` emits `out/`
- [x] `@task:T11` removed from src — none were ever added (`findstr` returns 0)
- [x] `@doc:` anchors valid — this task added no `@doc:` anchors
- [x] README updated — `Providers` table covers all five providers, Inception
      base-URL source corrected, picker/toggle behaviour documented
- [x] changelog `(T11)` bullets added — `vscode-app/changelog.md` `## [Unreleased]`
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated — `vscode-app/journal.md`, newest entry
- [x] progress.md updated — `vscode-app/progress.md` table + Mermaid

### Touched files

- `vscode-app/src/providers/ProviderProfile.ts` — `models`, `transport`,
  `supportsThinking` / `supportsSearch`, `DEEPSEEK_MODELS` reuse
- `vscode-app/src/types/provider-types.ts` — capabilities derived from profiles
- `vscode-app/src/agent/settings/viewmodel/SettingsViewModel.ts` —
  `availableProviders`, `resolveProvider()`
- `vscode-app/src/agent/settings/view/settingsViewBuilder.ts` — render from
  state, filtered tree, push-safe selection
- `vscode-app/src/agent/AgentTabManager.ts` — `buildProviderOptions()`,
  `buildToggleSupport()`, `{toggleSupport}` substitution, profile-driven model
  list and session URL
- `vscode-app/resources/agent-tab.html` — generated picker, disabled-but-visible
  toggles, stale-model entry
- `vscode-app/src/agent/SessionManager.ts` — `resolveProviderBaseUrl()`,
  profile-driven `createSessionManager()`
- `vscode-app/src/agent/AgentBridge.ts` — session URL resolver, `tool_calls`
  round-trip, injected guidance as user notes, duplicate-text guard,
  `thinkingExplicit`
- `vscode-app/src/agent/AgentBridge.LLMAdapter.ts` — `repairToolMessageOrder()`
- `vscode-app/src/agent/LocalAgentProvider.ts` — `thinkingExplicit` handling,
  internal flag stripped from YAML, unserved model id repaired
- `vscode-app/src/agent/LocalI2VisionAgent.ts` — provider-aware agent label
- `vscode-app/src/providers/ProviderFactory.ts` — provider list in the error
- `vscode-app/src/providers/deepseek/DeepSeekModels.ts`, `DeepSeekProvider.ts` —
  thinking default off, explicit `thinking` field
- Tests: `src/agent/__tests__/changeProvider.test.ts`,
  `src/agent/__tests__/no-provider-name-branches.test.ts`,
  `src/agent/settings/__tests__/providerList.test.ts`,
  `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`
- Docs: `vscode-app/README.md`, `vscode-app/changelog.md`,
  `vscode-app/journal.md`, `vscode-app/progress.md`
