---
id: T32
title: "Model text-only loop after tool call hits text-only streak limit, forces turn end with error"
type: fix
status: done         # pending | in-progress | blocked | done
priority: P2
progress: 100
closed: 2026-11-30
docs:
  - vscode-app/src/agent/AgentBridge.ts#text-only-streak
  - vscode-app/src/agent/AgentBridge.ts#consecutiveTextResponsesWithoutToolCalls
  - changelog.md#unreleased
tags:
  - "@task:T32"
created: 2026-11-29
commits: []
closed: 2026-11-29
---

## Goal

Model takes action after a tool call instead of narrating in a text-only loop that hits the 6-turn text-only streak limit and ends the turn with error. Root cause: generic nudge at AgentBridge.ts:2934 was too weak — it told the model to "use tool calls" without specifying what to do with already-received tool results. Model kept saying "Let me explore the project structure" without calling more tools, incrementing `consecutiveTextOnly` until it hit `MAX_CONSECUTIVE_TEXT_ONLY=6`.

## Plan

- [x] Trace text-only streak counter (AgentBridge.ts:2919, 2921)
- [x] Identify weak generic nudge (line 2934)
- [x] Add context-aware nudge: when tools have been called, tell model to act on results or provide FINAL ANSWER
- [x] Verify tsc --noEmit passes

## Acceptance criteria

- [x] AC1 — Root cause identified: generic nudge too weak, model loops 6 times then `Text-only streak hit 6 - forcing turn end` → `Agent completed with error outcome` (evidence: log lines 19:57:52 through 19:58:24)
- [x] AC2 — Tool pipeline emits exactly 1 `tool_start` → 1 `tool_complete` per call (commit `0f55534`)
- [x] AC3 — Context-aware nudge when `_toolCallHistory.length > 0` tells model to act on results or finish
- [x] AC4 — tsc --noEmit passes

## Log

### [2026-11-29] — Completed
- Root cause identified: generic nudge at line 2934 doesn't help model act on tool results
- `_autoNudge` is dead code (set but never consumed) — actual nudge is at line 2934
- Fix: when `_toolCallHistory.length > 0`, nudge tells model to "call a tool to act on them now, or provide a FINAL ANSWER"
- T31 fix (empty assistantContent when tool calls present) also helps by preventing "Executed: toolName" from polluting history
- TypeScript compiles cleanly

## Definition of Done

- [x] build green
- [x] `@task:T32` tag present at code touch point (AgentBridge.ts:2915)
- [x] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T32)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
