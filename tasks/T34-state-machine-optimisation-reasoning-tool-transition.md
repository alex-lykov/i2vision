---
id: T34
title: "state machine optimisation: REASONING→ACTION transition for text-only reasoning models"
type: feat
status: in-progress
priority: P2
progress: 75
docs:
  - vscode-app/README.md#state-machine
  - vscode-app/changelog.md#unreleased
tags:
  - "@task:T34"
created: 2026-12-01
commits: []
---

## Goal

The state machine shell should stay model-agnostic and generic, while provider/model-specific behaviour (tool call format, allowed tools, search, tooling channel) flows in as capability extensions rather than hard-coded branching. Atria-Dawn and similar text-only reasoning models on OpenAI-compatible gateways emit tool calls as text-JSON (brace-balanced) rather than native `tool_calls`; the state machine currently receives `TEXT_ONLY`, loops back to REASONING, and the AgentBridge completes the turn after max 2 reasoning turns — never reaching ACTION. This task refactors so the state machine transition logic stays generic and provider capability extensions (from `ProviderProfile` / YAML overlays) drive tool-call extraction + tool filtering.

## Analysis Summary

**Current Architecture:**
- **AgentBridge** (provider-aware): extracts tool calls via `parseToolCallsFromText()` for prompt-channel models, calls `classifyLLMResponse()` with `hasToolCalls` boolean
- **AgentStateMachine** (generic): `classifyLLMResponse()` returns `TOOL_CALLS_RECEIVED` if `hasToolCalls=true`, otherwise classifies text as `REASONING`/`PLAN_ONLY`/`TEXT_ONLY`
- Transitions are fully generic: `REASONING → ACTION` on `TOOL_CALLS_RECEIVED`, `ACTION → CONSTRAINTS` on `TOOL_CALLS_RECEIVED`, etc.

**Root Cause of REASONING Stall:**
1. For informational questions, Atria-Dawn returns pure text (no tool calls) → `hasToolCalls=false` → classified as `REASONING` (has reasoning language) → `REASONING → REASONING` self-transition → AgentBridge allows 2 turns then completes with "completion detected" (correct behaviour for Q&A)
2. When tool calls ARE emitted as text-JSON, `parseToolCallsFromText()` extracts them → `hasToolCalls=true` → classified as `TOOL_CALLS_RECEIVED` → `REASONING → ACTION` works (verified in Turn 3 of session log)
3. **Gap**: The text-JSON extraction reliability depends on `parseToolCallsFromText()` patterns; no capability-driven hook tells AgentBridge "this model uses prompt channel, always run text extraction"

**Capability Extension Points Needed:**
- `functionChannel` (`native`/`prompt`/`none`) → controls whether `parseToolCallsFromText` runs as primary extraction
- `experimentalSupportedTools` (allow-list from YAML) → already applied in `isToolUsable()` before execution
- `search.executor` → already drives web_search availability

## Plan

- [x] Add `getToolingChannel()` capability extension in `ProviderProfile.ts` that returns `functionChannel` for a model (reads `toolingOverrides` → profile `tooling` → legacy fallback)
- [x] In `AgentBridge.executeAgentLoop`, use `getToolingChannel()` to decide extraction strategy:
  - `native`: rely on `chunk.toolCalls` from stream (current)
  - `prompt`: **always** run `parseToolCallsFromText()` on accumulated `responseText` after stream ends, merge with any streaming detections
  - `none`: no tool calls expected
- [x] Remove hardcoded `skipTextFormatDetection = Boolean(nativeToolCalls)` (line 1859) — replace with capability check
- [x] Ensure `experimentalSupportedTools` allow-list from `atria.yaml`/`openai.yaml` is applied in `isToolUsable()` (already done) and validated before `TOOL_CALLS_RECEIVED` dispatch
- [x] **Fix `getProviderCapabilities(provider, modelId)`** in `provider-types.ts` to accept optional `modelId` and pass it to `getTooling(profile, modelId)` — so `nativeToolCalls` is per-model aware (was profile-level only, making Atria-Dawn appear native to the system prompt builder)
- [x] **Update `AgentBridge` call sites** (lines 496, 689, 5043) to pass `config.model.id` to `getProviderCapabilities()` — so system prompt builder and state checks get the correct per-model `nativeToolCalls` value
- [ ] Add telemetry: log `REASONING → ACTION` via text-JSON extraction with model/provider context
- [ ] Verify with Atria-Dawn: simple file exploration task triggers tool call, state machine advances, tool executes, results verified
- [ ] Update README state machine diagram if transitions change
- [ ] Add changelog entry

- [x] AC4 — No regression: native tool-call models (OpenAI, DeepSeek) still transition correctly (evidence: existing tests pass, `tsc --noEmit` passes)
- [x] AC5 — `tsc --noEmit` passes (evidence: command exit 0)
- [x] AC6 — `npm run sync:check` passes (evidence: command exit 0)
- [x] AC7 — `getProviderCapabilities()` is model-aware: Atria-Dawn (`openai/atria-dawn`) resolves `nativeToolCalls=false` via per-model override; native models (`openai/gpt-4o-mini`) resolve `true` (evidence: new unit tests pass, all provider suites green)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T34` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T34)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated

## Log

### [2026-12-01] — Started
- created task file
- planned: audit tool extraction → state machine transitions → add text-JSON tool call path → verify with Atria-Dawn

### [2026-12-01] — Progress (20%)
- Confirmed: state machine `classifyLLMResponse` is generic; event choice driven by `hasToolCalls`
- Confirmed: AgentBridge already falls back to `parseToolCallsFromText` when `streamingToolCalls.length === 0`
- Confirmed: Turn 3 session (tool call extracted via brace-balancing → REASONING→ACTION worked)
- Added `getToolingChannel()` capability extension in `ProviderProfile.ts` (reads toolingOverrides → tooling → legacy fallback)
- Updated `AgentBridge.skipTextFormatDetection` to use `getToolingChannel() === 'native'` instead of transport-level `providerCapabilities.nativeToolCalls`
- `tsc --noEmit -p ./` passes (exit 0)

### [2026-12-01] — Progress (75%)
- Fixed new test for `getToolingChannel`: Atria-Dawn prompt override must be registered via `providerCapabilityRegistry.set('openai', { toolingOverrides: ... })` in tests (base profile carries only legacy `tooling: native`)
- Added `getToolingChannel()` unit tests in `src/providers/__tests__/providerCapabilityOverlay.test.ts` (Atria-Dawn → prompt, gpt-4o-mini → native, override none, override prompt)
- All 9 provider capability overlay tests pass (9/9)
- `tsc --noEmit -p ./` still passes (exit 0)

### [2026-12-01] — Progress (90%)
- **Found a model-awareness gap**: `getProviderCapabilities('openai')` called `getTooling(profile)` WITHOUT `modelId` → always read `profile.tooling` (base openai native) → `nativeToolCalls=true` even for Atria-Dawn. This affected the system prompt builder (PromptBuilder) and AgentBridge state checks, which used `caps.nativeToolCalls` to decide tool format.
- **Fixed `getProviderCapabilities(provider, modelId?)`** in `provider-types.ts`: now passes `modelId` to `getTooling(profile, modelId)`, so `nativeToolCalls` is derived from the per-model override when available (Atria-Dawn → prompt → `false`; gpt-4o-mini → native → `true`).
- **Updated AgentBridge call sites** (lines 496, 689, 5043) to pass `config.model.id`, so the system prompt builder and state checks receive the correct per-model `nativeToolCalls` value.
- Added `getProviderCapabilities` model-aware tests to `providerCapabilityOverlay.test.ts` (Atria-Dawn → false, gpt-4o-mini → true, no-override → true).
- All 12 provider capability overlay tests pass (12/12), all 37 provider tests pass (37/37).
- `tsc --noEmit -p ./` passes (exit 0), `npm run sync:check` passes.

## Analysis findings so far

- **Informational Q&A (turns 1-2)**: Atria-Dawn correctly returned text-only FINAL ANSWER → completion logic fired → turn ended. State machine behaved correctly.
- **Tool-turn (turn 3)**: text-JSON tool call WAS extracted (brace-balancing) → `hasToolCalls=true` → `REASONING→ACTION` → executed → subsequent text classified as reasoning → turn completed. State machine worked.
- **Root design gap**: `skipTextFormatDetection` keyed off transport-level `nativeToolCalls` (openai transport = true) instead of per-model `functionChannel` capability (Atria-Dawn = prompt via `toolingOverrides`). Per-model extension needed.