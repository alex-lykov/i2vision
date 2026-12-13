---
id: T44
title: "Fix Atria tool misbehaviour: empty-argument tool calls and reasoning-only loop"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T44"
created: 2026-12-13
closed: 2026-12-13
commits: []              # uncommitted working tree (no commit requested)
---

## Goal

Atria-Dawn sessions degrade in two ways: (1) on resume, the model emits
name-only tool calls with `{}` arguments that tool-guard blocks until hard
stop; (2) mid-task it narrates intent in `reasoning_content` and ends the
turn with no text and no tool calls, burning all empty-response retries.
Root causes in the extension, not the gateway (raw SSE probed standard):
persisted tool calls lose their arguments (`AgentTabManager` records
`args: {}`), resume history re-emits those `{}` as structured `tool_calls`,
the duplicate-skip pass never filters the execution list, and
`reasoning_effort` from settings is dropped on the HTTP-shim path.

## Plan

- [x] Record real args on `tool_call_completed` (AgentBridge chunk + AgentTabManager started/completed pairing)
- [x] `assembleHistory`: empty-arg historical calls render as text, never structured `"{}"` tool_calls
- [x] AgentBridge: dedup actually filters execution; empty-args batch → corrective nudge + retry instead of blocked executions
- [x] SSE parsers (cliIntegration + OpenAIProvider): tolerant `data:`, index fallback, object arguments, guarded final parse, flush tool_calls
- [x] Forward `reasoning_effort` on HTTP shim; narration recovery (one non-streaming retry + leave COMPLETE); de-stack empty-response nudges
- [x] Tests, tsc, changelog, close-out

## Acceptance criteria

- [x] Resumed Atria session: historical argument-less calls never reach the wire as structured `tool_calls` with `"{}"` — evidence: `AgentBridge.assembleHistory` + live capture `atria-capture-fixed1-request.json`
- [x] Name-only batch (all calls missing required params) diverts to corrective nudge without executing blocked calls — evidence: `AgentBridge.ts` malformed-batch guard `@anchor:malformed-tool-batch`
- [x] Duplicate identical calls in one iteration execute once — evidence: `executableToolCalls` applied before execution loop in `AgentBridge.ts`
- [x] Reasoning-only narration in `COMPLETE` recovers within one extra iteration — evidence: `@anchor:narration-recovery` in `AgentBridge.ts`
- [x] `reasoning_effort` from settings reaches the Atria wire body — evidence: `atria-capture-fixed2-request.json` (`reasoning_effort: low`), `@anchor:reasoning-effort-forward`
- [x] SSE parsers accumulate index-less fragments, object arguments, spaceless `data:` lines, truncated args — evidence: `atriaSseToolCalls.test.ts` (3 tests green)
- [x] `tsc --noEmit` green and full-suite failures identical to baseline — evidence: local compiler run + jest A/B via stash (5 pre-existing suites)

## Log

### [2026-12-13] — Started
- created task file
- diagnosed from session logs + persisted history (`.vision-ai/history/tab-1797069141043-i39v.json`: every persisted call `args:{}`) + raw gateway probes (standard `delta.tool_calls` with index/name/argument fragments; `tool_choice:'required'` makes the gateway spam hundreds of calls — ruled out)

### [2026-12-13] — Closed
- fixes landed in `AgentBridge.ts`, `AgentTabManager.ts`, `cliIntegration.ts`, `providers/openai/OpenAIProvider.ts`; tests in `historyContinuation.test.ts` + new `atriaSseToolCalls.test.ts`; changelog Fixed bullets added
- extra root cause found during verification: `getProviderConfig()` omitted the `providers` map, so `reasoningEffort`/`thinkingEnabled`/`stream`/`maxTokens` switches read undefined on the HTTP-shim path — fixed at source
- verified: `tsc --noEmit` green; targeted jest green; full jest = baseline (same 5 pre-existing failing suites, confirmed via stash A/B); live gateway capture through compiled CLI (history as text, proper args, `reasoning_effort: low` on wire)
- `@task:T44` tags removed from src; README unchanged (no tool/command/config surface change — wiring fix only)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:TNNN` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed) — n/a, no surface change
- [x] changelog `(TNNN)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
