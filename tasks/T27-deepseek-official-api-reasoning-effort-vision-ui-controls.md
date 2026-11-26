---
id: T27
title: "DeepSeek official API: expose reasoning effort, vision, and fix auto-enable with tools"
type: feat
status: in-progress
priority: P1
progress: 90
docs:
  - README.md#tool-calling
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T27"
created: 2026-11-26
commits: []
---

## Goal

Expose all user-controllable DeepSeek official API parameters in the agent-tab UI (Reasoning toggle → rename from "Thinking", Reasoning Effort dropdown, Vision checkbox for flash model) and fix the critical 400 bug where sending `tools` (including `deepseek_web_search`) with `thinking: {type: 'disabled'}` is rejected by the API. The API requires thinking mode ON whenever `tools` are present.

## Plan

- [x] DeepSeekProvider: auto-enable thinking (`thinking: {type: 'enabled'}`) when `toolsPresent=true` regardless of user setting; send `reasoning_effort: 'high'` as default when thinking enabled with tools; only send `thinking: {type: 'disabled'}` when no tools and user explicitly disabled
- [x] DeepSeekModels: add `reasoningEffort` default handling when thinking enabled with tools
- [x] AgentTabManager UI: rename thinking toggle to "Reasoning" for deepseek provider; add reasoning effort dropdown (low/high/max) visible only when reasoning is ON; add vision checkbox (only for deepseek-flash model)
- [x] AgentTabManager: wire `reasoningEffort` and `vision` through settings → provider profile → API request body
- [x] resources/agent-tab.html: update template with new controls (Reasoning label, effort dropdown, vision toggle) and JS handlers
- [x] Tests: DeepSeekProvider.test.ts — 400 avoided when tools + explicit thinking off; reasoning auto-on with tools; reasoning_effort sent only when thinking on; vision only sent for deepseek-flash
- [ ] `tsc --noEmit`, jest, `sync:check` green; changelog `(T27)` bullet added

## Acceptance criteria

- [x] AC1 — DeepSeekProvider NEVER sends `thinking: {type: 'disabled'}` when `tools` are present (auto-enables instead)
- [x] AC2 — When tools present and thinking not explicitly set, provider sends `thinking: {type: 'enabled'}` + `reasoning_effort: 'high'` (API default)
- [x] AC3 — When no tools present and user explicitly disabled reasoning, provider sends `thinking: {type: 'disabled'}` without `reasoning_effort`
- [x] AC4 — UI shows "Reasoning" toggle (not "Thinking") for deepseek provider, with effort sub-control (low/high/max) visible only when reasoning ON
- [x] AC5 — Vision checkbox shown only when model is `deepseek-flash`; sends `vision: true` in request options
- [x] AC6 — `reasoningEffort` and `vision` flow intact: UI toggle → settings JSON → provider profile → API request body
- [ ] AC7 — `tsc --noEmit` exit 0; jest DeepSeekProvider + toolMessageOrder green; `npm run sync:check` exit 0

## Log

### [2026-11-26] — Started
- created task file
- root cause: DeepSeek API rejects requests with `tools` + `thinking: disabled` (400: "client tools can only be used together with deepseek_web_search in thinking mode")
- current UI has "Thinking" + "Search" toggles but missing: reasoning effort control, vision toggle, and the auto-enable logic
- planned: provider auto-enable, UI rename + effort dropdown + vision checkbox, wire through MVVM

### [2026-11-26] — Implementation complete
- DeepSeekProvider.ts: Added auto-enable logic for thinking when tools present (`@task:T27` at lines 16, 139, 235, 238)
- AgentTabManager.ts: Added changeReasoningEffort and changeVision handlers, wired through MVVM (`@task:T27`)
- agent-tab.html: Renamed "Thinking" to "Reasoning", added effort dropdown and vision toggle with dynamic visibility
- DeepSeekProvider.test.ts: Added 4 new tests for auto-enable behavior (27 tests total)
- All TypeScript checks pass, all related tests pass (53 tests)
- Remaining: sync:check blocked by pre-existing T26 issue, changelog update needed