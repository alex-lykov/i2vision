---
id: T36
title: "Free-DeepSeek now uses a boolean reasoning toggle instead of effort levels"
type: feat
status: in-progress
priority: P2
progress: 20
docs:
  - vscode-app/README.md#reasoning-toggle
  - changelog.md#unreleased
tags:
  - "@task:T36"
created: 2026-12-02
commits: []
---

## Goal

Free-DeepSeek's reasoning should be a simple on/off toggle instead of effort levels (low/high/max). A new YAML-managed capability overlay at `resources/provider-capabilities/free-deepseek.yaml` declares `capabilities.reasoning: { supported: true }` with no `allowedEfforts`/`defaultEffort`, so the merged profile carries reasoning as boolean-only. The agent tab now reads this via `buildToggleSupport()` (`reasoningEffortSupported` flag) and hides the reasoning-effort dropdown for providers with no effort list, showing just the Reasoning toggle instead. The UI change should be transparent to existing tasks — the model continues using `thinking_enabled` as before, but the UI now only shows the toggle without an effort dropdown.

## Plan

- [x] Create `resources/provider-capabilities/free-deepseek.yaml` overlay (done, declares reasoning.supported true, no allowedEfforts)
- [x] Update `buildToggleSupport()` to compute `reasoningEffortSupported` from capability's allowedEfforts array presence
- [x] Update `resources/agent-tab.html` to conditionally hide/show reasoning effort dropdown based on `reasoningEffortSupported`
- [x] Run `tsc --noEmit` to verify no type errors
- [ ] Run `sync:check` to validate documentation tags
- [ ] Add journal entry to `journal.md`
- [ ] Update changelog with `(T36)` bullet

## Log

### [2026-12-02] — Started
- Created task file
- Created free-deepseek.yaml overlay updating reasoning to boolean-only
- Updated AgentTabManager.buildToggleSupport() with reasoningEffortSupported flag
- Updated agent-tab.html to gate reasoning effort dropdown on capability
- Verified tsc --noEmit green

### [2026-12-02] — Proxy contract analysis (post-fix)
- Outcome: Proxy (`server.js` L445–520) now uses single model `deepseek-v4.1-flash` with boolean options (`thinking_enabled`, `search_enabled`); legacy aliases accepted as deprecated sugar only.
- Key finding: Extension-side wiring still needs verification — does the wire actually send `thinking_enabled`/`search_enabled`, or still route via alias ids?
- Drift summary: model id (alias-based → single model), reasoning wire field (toggle vs alias), web search (missing in YAML), capability discovery (hardcoded vs `/v1/model-capabilities`), native tools policy.
- Recommended next step: new task `T41-free-deepseek-single-model-options` (not started yet) — read `ThreeDLmProvider` request builder first, then switch wire contract to `deepseek-v4.1-flash` + explicit boolean options.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green (tsc --noEmit)
- [ ] `@task:T36` removed from src (or kept only where long-lived anchors required; prefer removal at close)
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T36)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
- [x] Analysis of proxy contract / extension state drift recorded (see Log 2026-12-02 entry)
- [x] Boolean reasoning toggle UI fix delivered (T36 core deliverable complete)