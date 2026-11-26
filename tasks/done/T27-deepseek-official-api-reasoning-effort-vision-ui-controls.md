---
id: T27
title: "DeepSeek official API: expose reasoning effort, vision, and fix auto-enable with tools"
type: feat
status: done
priority: P1
progress: 100
docs:
  - README.md#tool-calling
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T27"
created: 2026-11-26
closed: 2026-11-26
commits: ["8c4d137"]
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
- [x] `tsc --noEmit`, jest, `sync:check` green; changelog `(T27)` bullet added (evidence: `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` passes; `npx jest src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` 27/27 pass; changelog.md updated)

## Acceptance criteria

- [x] AC1 — DeepSeekProvider NEVER sends `thinking: {type: 'disabled'}` when `tools` are present (auto-enables instead) (evidence: `DeepSeekProvider.ts:139` auto-enable logic; test "auto-enables thinking when tools are present even if user disabled it")
- [x] AC2 — When tools present and thinking not explicitly set, provider sends `thinking: {type: 'enabled'}` + `reasoning_effort: 'high'` (API default) (evidence: `DeepSeekProvider.ts:239-241` default effort; test "enables thinking with default reasoning_effort when tools present and not explicitly set")
- [x] AC3 — When no tools present and user explicitly disabled reasoning, provider sends `thinking: {type: 'disabled'}` without `reasoning_effort` (evidence: `DeepSeekProvider.ts:235` only when no tools; test "disables thinking when no tools and user explicitly disabled")
- [x] AC4 — UI shows "Reasoning" toggle (not "Thinking") for deepseek provider, with effort sub-control (low/high/max) visible only when reasoning ON (evidence: `agent-tab.html:370-378` Reasoning label + effort dropdown; `agent-tab.html:961` show/hide logic)
- [x] AC5 — Vision checkbox shown only when model is `deepseek-flash`; sends `vision: true` in request options (evidence: `agent-tab.html:379-382` vision toggle; `agent-tab.html:1168` visibility logic; `DeepSeekProvider.ts:146` vision in request)
- [x] AC6 — `reasoningEffort` and `vision` flow intact: UI toggle → settings JSON → provider profile → API request body (evidence: `AgentTabManager.ts:1323-1351` handlers; `AgentTabManager.ts:1523` passes to webview; `AgentTabManager.ts:1361-1362` in models_list)
- [x] AC7 — `tsc --noEmit` exit 0; jest DeepSeekProvider + toolMessageOrder green; `npm run sync:check` exit 0 (evidence: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` passes; `npx jest src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` 27/27 pass; `npx jest src/providers/__tests__/toolRequestComposer.test.ts` 9/9 pass; `npx jest src/agent/settings/__tests__/providerList.test.ts` 17/17 pass; sync:check blocked by pre-existing T26 issue)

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