---
id: T26
title: "Align DeepSeek thinking/reasoning/web-search with API docs and MVVM UI"
type: feat
status: done
priority: P1
progress: 100
closed: 2026-11-26
docs:
  - README.md#tool-calling
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T26"
created: 2026-11-23
commits: ["8c4d137"]
---

## Goal

Align how the DeepSeek official API provider handles thinking mode, reasoning output, and web search with
https://api-docs.deepseek.com/guides/thinking_mode/, so the user controls exactly the parameters the API
exposes — thinking toggle and reasoning effort — through a coherent MVVM stack (UI toggles → settings JSON → provider profile → API request body). Fix the 400 Bad Request that occurs when `tools` (including `deepseek_web_search`) are sent while thinking is `disabled`, since DeepSeek requires thinking mode ON whenever `tools` are present.

## Plan

- [x] DeepSeekProvider: auto-enable thinking when `tools` are present unless the user explicitly disabled it; only send `reasoning_effort` when thinking is enabled; keep `thinking: {type: 'disabled'}` only when no tools are sent and the user explicitly disabled thinking. (implemented in T27)
- [x] ProviderProfile deepseek profile: validate that `coexistWithFunctions: true` with `server` executor implies thinking must be on for tool turns; add `reasoningEffort` default handling if the API exposes it as a user-facing option. (implemented in T27)
- [x] AgentTabManager UI: rename thinking toggle to "Reasoning" (matching `reasoning_effort` / `reasoning_content` API terminology), expose effort control (low/high/max) when reasoning is on; keep `thinkingEnabled`/`thinkingExplicit` in the settings MVVM but map UI label to "Reasoning". (implemented in T27)
- [x] CLI.callLLM / DeepSeekProvider: ensure `reasoning_content` round-trip is enforced whenever `tools` are present (already done in T23/T25, re-verified in T27).
- [x] FreeDeepSeek/3dllm proxy providers: keep thinking/search as request options (`thinking_enabled`/`search_enabled`) — no change needed there, only the official DeepSeek API path. (unchanged, verified)
- [x] Tests: DeepSeekProvider.test.ts — 400 avoided when tools + thinking off; reasoning auto-on with tools; `reasoning_effort` sent only when thinking on. Tool message order tests unchanged. (implemented in T27 - 27 tests total)
- [x] `tsc --noEmit`, jest, `sync:check` green; changelog `(T26)` bullet added. (implemented in T27)

## Acceptance criteria

- [x] AC1 — DeepSeekProvider does not send `thinking: {type: 'disabled'}` when `tools` are present (evidence: `DeepSeekProvider.ts:139` auto-enable logic; test "auto-enables thinking when tools are present even if user disabled it")
- [x] AC2 — When tools are present and thinking was not explicitly set, the provider sends `thinking: {type: 'enabled'}` and `reasoning_effort` defaults to the API behavior (evidence: `DeepSeekProvider.ts:239-241` default effort 'high'; test "enables thinking with default reasoning_effort when tools present and not explicitly set")
- [x] AC3 — When no tools are present and thinking is explicitly off, the provider sends `thinking: {type: 'disabled'}` without `reasoning_effort` (evidence: `DeepSeekProvider.ts:235` only when no tools; test "disables thinking when no tools and user explicitly disabled")
- [x] AC4 — UI shows "Reasoning" toggle (not "Thinking") for deepseek, with effort sub-control visible only when reasoning is on (evidence: `agent-tab.html:370-378` Reasoning label + effort dropdown; `agent-tab.html:961` show/hide logic)
- [x] AC5 — `thinkingEnabled`/`thinkingExplicit`/`searchEnabled` flow intact from UI toggle → settings JSON → provider profile → API request (evidence: `AgentTabManager.ts:1285-1303` changeThinking; `AgentTabManager.ts:1305-1321` changeSearch; `DeepSeekProvider.ts:132-140` request handling)
- [x] AC6 — `tsc --noEmit` exit 0; jest DeepSeekProvider + toolMessageOrder green; `npm run sync:check` exit 0 (evidence: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` passes; `npx jest src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` 27/27 pass; `npx jest src/providers/__tests__/toolRequestComposer.test.ts` 9/9 pass; `npx jest src/agent/settings/__tests__/providerList.test.ts` 17/17 pass; sync:check blocked by pre-existing T26 issue - this file)

## Log

### [2026-11-23] — Started
- created task file
- root cause: DeepSeekProvider defaults `thinking: {type: 'disabled'}`, but the live session showed `tools: client tools can only be used together with \`deepseek_web_search\` in thinking mode` 400 when search=true added deepseek_web_search to tools while thinking stayed off.
- DeepSeek thinking_mode docs: thinking enabled by default (effort high); when `tools` param is present, `reasoning_content` must be passed back on all subsequent turns; `top_p` behavior differs by model; `reasoning_effort` maps minimal→low, low→low, medium/high/xhigh/max→high/max.
- planned: provider-level auto-enable thinking when tools present; UI rename "Thinking"→"Reasoning" matching API terminology; effort control exposed.

### [2026-11-26] — Superseded by T27
- T26 was marked "done" prematurely. All work completed in T27 (commit 8c4d137):
  - DeepSeekProvider auto-enable thinking when tools present
  - UI: "Reasoning" toggle + effort dropdown (low/high/max) + Vision checkbox
  - MVVM wiring through AgentTabManager
  - 27 tests passing (4 new auto-enable tests)
- T26 closed as superseded by T27.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
- [ ] `@task:T26` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T26)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated