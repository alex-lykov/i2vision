---
id: T17
title: "Expose thinking, web-search and stream toggles for the openai provider in the settings UI"
type: feat
status: pending         # pending | in-progress | blocked | done
priority: P2
progress: 0
docs:
  - README.md#providers
  - README.md#settings-panel
  - changelog.md#unreleased
tags:
  - "@task:T17"
created: 2026-11-18
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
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

- [ ] Decide the declaration surface in `ProviderProfile.ts`: `supportsThinking`
      for `openai`, a `search` backend (or an explicit "declared by settings"
      marker), and a `stream` capability. Keep `PROVIDER_PROFILES` the single
      inventory the UI reads, so no provider-name branch is added.
- [ ] Add the settings keys under `providers.<id>` in
      `settings/registry/builtinSettings.ts` — thinking, web search and stream —
      with the same per-provider scoping the URL/auth sections already use, and
      allow the same three fields on each `modelProfiles[]` entry in
      `AgentSettings.ts` (a profile-level value must beat the provider-level
      default, mirroring `maxOutputTokens`).
- [ ] Make the settings panel render the three switches for `openai` and stop
      greying them out once declared; keep the existing "provider declares no
      search backend" explanation for providers that still have none.
- [ ] Honour the values on the request path: `stream` reaches
      `OpenAIProvider` (currently hardcoded to `true` via the streaming adapter),
      `enable_thinking` reaches the body, and web search either declares a real
      backend or is explicitly reported as unsupported in the log instead of
      being dropped.
- [ ] Confirm the trimmed `kimi-k2.7-code` profile still sends
      `model`, `stream`, `enable_thinking`, `max_tokens` only — the four fields
      agreed with the user — and that no dropped profile key silently falls back
      to a different default.
- [ ] Tests: `selectedModelRouting.test.ts` for profile-level precedence,
      `OpenAIProvider.test.ts` for the request body shape, and a settings-panel
      test that the three switches appear for `openai`.
- [ ] Docs: README `### Providers` / `### Settings panel`, changelog `(T17)`.

## Acceptance criteria

- [ ] AC1 — The settings panel shows Thinking, Web search and Stream switches
      for the `openai` provider, and they are not disabled.
- [ ] AC2 — Toggling each switch writes the value under `providers.openai` in
      `.vscode/i2-vision-settings.json`, and the settings UI shows the persisted
      value after a reload.
- [ ] AC3 — A `modelProfiles[]` entry that declares one of the three fields
      overrides the provider-level value for that model only.
- [ ] AC4 — The request body for `openai` reflects the configured `stream` and
      `enable_thinking` values; a non-streaming turn returns a complete response
      instead of an async generator.
- [ ] AC5 — Enabling web search for a backend that cannot serve it logs an
      explicit "ignored, provider declares no search backend" line rather than
      failing silently.
- [ ] AC6 — `tsc --noEmit` exits 0 and the affected suites are green.

## Log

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

- [ ] build green
- [ ] `@task:T17` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T17)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
