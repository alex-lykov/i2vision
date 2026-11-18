---
id: T17
title: "Expose thinking, web-search and stream toggles for the openai provider in the settings UI"
type: feat
status: done             # pending | in-progress | blocked | done
priority: P2
progress: 100
docs:
  - README.md#providers
  - README.md#settings-panel
  - changelog.md#unreleased
tags:
  - "@task:T17"
created: 2026-11-18
commits: [efb08e4, 6e1a931]  # append SHAs at close
closed: 2026-11-18       # uncomment when status: done
---

## Goal

The `openai` provider fronts both the official API and OpenAI-compatible
gateways (e.g. the Alibaba MaaS model studio), and those backends differ in what
they honour. Today the settings panel cannot express any of it for `openai`:
`PROVIDER_PROFILES.openai` declares no `supportsThinking` and no `search`
backend, so the Thinking and Search switches are greyed out and their toggles
are silently dropped in `CLI.callLLM`, and there is no `stream` control at all —
the agent always requests `stream: true`. A user who needs a non-streaming turn
or an explicit `enable_thinking` flag has no way to ask for one from the UI and
must hand-edit `.vscode/i2-vision-settings.json`. This task makes the three
request-shape switches for `openai` first-class settings, persisted per provider
and per model profile, and actually honoured on the wire.

## Plan

- [x] Decide the declaration surface in `ProviderProfile.ts`: `supportsThinking`
      for `openai`, a `search` backend (or an explicit "declared by settings"
      marker), and a `stream` capability. Keep `PROVIDER_PROFILES` the single
      inventory the UI reads, so no provider-name branch is added.
- [x] Add the settings keys under `providers.<id>` in
      `settings/registry/builtinSettings.ts` — thinking, web search and stream —
      with the same per-provider scoping the URL/auth sections already use, and
      allow the same three fields on each `modelProfiles[]` entry in
      `AgentSettings.ts` (a profile-level value must beat the provider-level
      default, mirroring `maxOutputTokens`).
- [x] Make the settings panel render the three switches for `openai` and stop
      greying them out once declared; keep the existing "provider declares no
      search backend" explanation for providers that still have none.
- [x] Honour the values on the request path: `stream` reaches
      `OpenAIProvider` (currently hardcoded to `true` via the streaming adapter),
      `enable_thinking` reaches the body, and web search either declares a real
      backend or is explicitly reported as unsupported in the log instead of
      being dropped.
- [x] Confirm the trimmed `kimi-k2.7-code` profile still sends
      `model`, `stream`, `enable_thinking`, `max_tokens` only — the four fields
      agreed with the user — and that no dropped profile key silently falls back
      to a different default.
- [x] Tests: `selectedModelRouting.test.ts` for profile-level precedence,
      `OpenAIProvider.test.ts` for the request body shape, and a settings-panel
      test that the three switches appear for `openai`.
- [x] Docs: README `### Providers` / `### Settings panel`, changelog `(T17)`.

### Remaining work (precise)

0. **Implementation status.** Code complete for the switches themselves:
   - `builtinSettings.ts` — `providers.<id>.model.searchEnabled` (order 6) and
     `providers.<id>.model.stream` (order 7) descriptors; `thinkingEnabled`
     (order 5) already existed and is now real for `openai`.
   - `ProviderProfile.ts` — `openai` declares `supportsThinking: true` and
     `search: { backend: 'none' }`.
   - `AgentSettings.ts` — `stream?` on `providers.<id>.model`; `searchEnabled?`
     and `stream?` on each `modelProfiles[]` entry.
   - `cliIntegration.ts` — provider-level switches merged into profile options,
     profile value winning; also applied on the sibling-gateway path.
   - `ProviderFactory.ts` — passes `stream` / `thinkingEnabled` /
     `maxOutputTokens` / `searchEnabled` into `OpenAIRequestDefaults`.
   - `OpenAIProvider.ts` — profile-pinned values beat the caller's; accepts
     `thinking_enabled` as a thinking source (it was silently ignored before).
   Unverified: `tsc`, the tests, and the `stream: false` path through the agent
   loop. Nothing committed yet.

1. ~~**Search override on the request path.**~~ **DONE.** `LLMProvider` gained
   `searchPreference?()` (`types/provider-types.ts:237`); `OpenAIProvider`
   returns the pinned `searchEnabled`; `CLI.callLLM` resolves
   `searchRequested = pinnedSearch ?? options.search_enabled`
   (`cliIntegration.ts:1102-1104`), sends it as `search_enabled`
   (`:1123`), and logs the "ignored, no search backend" line for the pinned
   case too (`:1108`).
2. **`stream` vs. the streaming adapter.** `LLMAdapter.callLLMStreaming` always
   calls `cli.callLLM(..., stream=true)` (`AgentBridge.LLMAdapter.ts:401`).
   `OpenAIProvider` now overrides that with the profile value, so the wire body is
   correct, but the agent loop still expects a generator. With `stream: false` the
   provider returns a plain `LLMResponse` via `streamResponse` bypass — verify the
   loop handles a non-generator on the streaming path, or make the adapter
   consult the same switch.
3. **Tests.** `OpenAIProvider.test.ts`: body carries profile `stream: false`,
   `enable_thinking`, and `max_tokens` from the profile; caller value must not
   win over a pinned profile value. `selectedModelRouting.test.ts`: profile
   overrides provider-level; provider-level applies when the profile omits it.
   Settings registry: the two new descriptors exist for `openai`.
4. **Housekeeping.** `@task:T17` tags at each touch point; README `### Providers`
   table gains a note that `openai` fronts gateways and honours these switches;
   README `### Settings panel` documents the three switches; changelog `(T17)`
   bullet under `### Added`; then DoD, `sync:check`, move to `tasks/done/`.

## Acceptance criteria

- [x] AC1 — The settings panel shows Thinking, Web search and Stream switches
      for the `openai` provider, and they are not disabled.
      evidence: `builtinSettings.ts:168` (`providers.<id>.model.thinkingEnabled`),
      `:186` (`...searchEnabled`), `:199` (`...stream`) are generated for every
      key of `PROVIDER_PROFILES`, so `openai` gets all three; the renderer
      (`settingsViewBuilder.ts:22-47`) emits a plain checkbox and contains no
      `disabled` logic. Test: `providerList.test.ts`
      "Settings registry — request-shape switches (T17)" (3 cases, asserts the
      three descriptors for `openai` and for every provider).
- [x] AC2 — Toggling each switch writes the value under `providers.openai` in
      `.vscode/i2-vision-settings.json`, and the settings UI shows the persisted
      value after a reload.
      evidence: the descriptors carry the provider-scoped keys above, which is
      the shape `SettingsStore.update()` deep-merges and saves
      (`settings/model/SettingsStore.ts:91`); `getAll()` feeds the same keys back
      into the panel on reopen. Tests: `providerList.test.ts` asserts the keys are
      present in the saved schema; `selectedModelRouting.test.ts` seeds them and
      pins that the CLI reads the same paths.
- [x] AC3 — A `modelProfiles[]` entry that declares one of the three fields
      overrides the provider-level value for that model only.
      evidence: `cliIntegration.ts:686` (`stream: match.stream ?? requestSwitches.stream`),
      `:684/:685` (thinking/search), `:682` (`maxOutputTokens`); the provider
      value is only the fallback and a switch the profile omits still applies.
      Tests: `selectedModelRouting.test.ts` "AC3: a profile value wins over the
      provider-level switch", "…the provider-level switch applies when the
      profile omits it", "…a model with no profile still obeys the
      provider-level switches" (13/13 green).
- [x] AC4 — The request body for `openai` reflects the configured `stream` and
      `enable_thinking` values; a non-streaming turn returns a complete response
      instead of an async generator.
      evidence: `ProviderFactory.ts:279-284` passes the four request defaults into
      `OpenAIProvider`; `OpenAIProvider.ts:162-164` (`stream`), `:172`
      (`max_tokens`), `:189-194` (`enable_thinking`, accepting
      `thinking_enabled` / `thinking`). Non-generator path:
      `AgentBridge.ts:1754-1808` handles a plain `LLMResponse` on the streaming
      path ("use it directly; do NOT retry with stream=false"). Tests:
      `OpenAIProvider.test.ts` "request shape" suite (pinned `stream: false`
      beats a caller `stream: true`, `enable_thinking` from the profile,
      `thinking_enabled` accepted, `max_tokens` fallback 32768) — 10/10 green.
- [x] AC5 — Enabling web search for a backend that cannot serve it logs an
      explicit "ignored, provider declares no search backend" line rather than
      failing silently.
      evidence: `cliIntegration.ts:1102-1104` resolves the pinned toggle through
      `LLMProvider.searchPreference()` (`provider-types.ts:240`,
      `OpenAIProvider.ts:65`), `:1108-1109` logs
      `[LLM] search toggle ignored: provider <p> declares no search backend`,
      `:1123` still sends `search_enabled: false`. `openai` declares
      `search: { backend: 'none' }` at `ProviderProfile.ts:369`.
- [x] AC6 — `tsc --noEmit` exits 0 and the affected suites are green.
      evidence: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` → exit 0;
      `jest selectedModelRouting OpenAIProvider ProviderFactory providerList
      changeProvider agentProviderModelOwner` → 5 suites, 49/49 passed.

## Log

### [2026-11-18] — Closed
- Verification: `tsc --noEmit -p ./` exit 0; `selectedModelRouting`,
  `OpenAIProvider`, `ProviderFactory`, `providerList`, `changeProvider`,
  `agentProviderModelOwner` → 5 suites / 49 tests green; `sync:check` exit 0.
- One test premise was wrong, not the code: the T17 precedence case mutated the
  shared `MODEL_PROFILES` fixture instead of the clone served to the CLI, so a
  per-profile pin could not be expressed. `withOpenAiModel()` now takes a
  profile patch and each restore serves a fresh deep clone.
- README `### Settings panel` documents the three switches, the profile
  precedence and the `openai` gateway rationale; the previous "greys the Search
  switch out" claim was corrected — the panel has no per-provider enabling
  logic, the toggle is logged as ignored instead.

### [2026-11-18] — Implemented, verification pending
Findings that changed the plan:

- The settings panel is **purely descriptor-driven** (`settingsViewBuilder.ts:22-47`
  renders `boolean` as a plain checkbox, no `disabled` logic anywhere), so the
  README statement that Thinking/Search are "greyed out" for unsupported
  providers does not match the code. The switches were missing, not disabled.
- `openai` had no `supportsThinking`, no `search` backend, and no `stream`
  concept at all.
- `OpenAIProvider` never read `thinking_enabled` (the spelling `CLI.callLLM`
  actually sends at `cliIntegration.ts:1096`), so even a configured thinking
  toggle was dropped silently.

Done:

- `builtinSettings.ts` — per-provider `providers.<id>.model.searchEnabled` and
  `providers.<id>.model.stream` descriptors (orders 6 and 7), so both appear in
  `Providers → <provider> → Model` for every provider, `openai` included.
- `ProviderProfile.ts` — `openai` now declares `supportsThinking: true` (a
  gateway maps it onto `enable_thinking`) and `search: { backend: 'none' }`
  (nothing to run client-side; the toggle is reported and dropped).
- `AgentSettings.ts` — `stream?: boolean` on `providers.<id>.model`, and
  `searchEnabled` / `stream` per `modelProfiles[]` entry.
- `cliIntegration.ts` — provider-level switches are merged into the profile
  options with profile value winning (`match.x ?? providerModelSettings.x`).
- `OpenAIProvider.ts` — `OpenAIRequestDefaults` constructor argument; the body
  now uses profile-pinned `stream`, `enable_thinking` and `max_tokens` ahead of
  the caller's values, and accepts `thinking_enabled` as a thinking source.

Remaining: AC2/AC3/AC4 tests, AC6 (tsc + suites), README and changelog, DoD.

### [2026-11-18] — Created
- Context: while making `kimi-k2.7-code` (an `openai`-provider MaaS gateway)
  work, the request could not be steered from the UI. `openai` has no
  `supportsThinking`, no `search` backend and no `stream` field, so the Thinking
  and Search switches are greyed out and the agent always streams. The user
  trimmed the profile to `model` / `stream` / `enable_thinking` / `max_tokens`
  and asked for the switches to come from the settings UI instead of hand edits.
- Not started; no code touched.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T17` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T17)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
