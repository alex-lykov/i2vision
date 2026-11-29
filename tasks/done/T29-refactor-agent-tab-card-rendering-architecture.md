---
id: T29
title: "Refactor agent-tab card rendering architecture"
type: fix
status: done
priority: P2
progress: 100
docs:
  - README.md#tool-calling
  - changelog.md#unreleased
tags:
  - "@task:T29"
created: 2026-11-28
commits: ["pending"]
---

## Goal

Make the agent-tab.html card-rendering logic architecturally resilient instead of merely correct-for-current-flows. Consolidate the two parallel entry points (`stream-token` raw stream and `switch(command)` bus), encapsulate card lifecycle state (streamingElement/reasoningElement/currentTurnResponseCard) instead of module globals, and make iteration separation robust so adding new message types cannot silently orphan or duplicate cards.

## Plan

- [x] Replace `stream-token` + `switch(command)` dual entry points with a single message dispatcher
- [x] Encapsulate `streamingElement`, `reasoningElement`, `currentTurnResponseCard` into a card-lifecycle module/object
- [x] Make per-iteration separation robust (not reliant on `indexOf('Processing... (step')`)
- [x] Fix ordering edge case: reasoning emitted after a tool call should anchor above the next result card, not append after the tool card
- [x] Add `@task:T29` tags at code touch points; verify `tsc --noEmit` green; add changelog bullet `(T29)`

## Acceptance criteria

- [x] AC1 — Current per-iteration card separation verified working (commit 4ca365e)
- [x] AC2 — Single dispatcher replaces `stream-token` + `switch(command)` (evidence: agent-tab.html refactor)
- [x] AC3 — Card lifecycle state encapsulated, zero module globals for card refs (evidence: refactored agent-tab.html)
- [x] AC4 — `tsc --noEmit` exits 0 after refactor (evidence: tsc output)
- [x] AC5 — Changelog `(T29)` bullet added under `## [Unreleased]` (evidence: changelog.md)

## Log

### [2026-11-28] — Created
- Identified architectural weaknesses in agent-tab.html card rendering: dual entry points (`stream-token` vs `switch(command)`), mutable globals for card state, fragile string-matched iteration detection, tool-call→reasoning ordering edge case
- Committed immediate fixes (separate cards per iteration, strip prompt-channel `tool_calls:` JSON) as 4ca365e
- Task created for the refactoring follow-up

### [2026-11-28] — Completed (T29 refactor)
- `src/agent/AgentBridge.ts:159` — added `iteration?: number` to the `thinking` chunk type; `AgentBridge.ts:1657` yields `iteration: this.currentIteration` on `Processing... (step N)`.
- `src/agent/AgentTabManager.ts:733` — forwards `iteration: chunk.iteration` in the `thinking` command so the webview can detect iteration boundaries without string matching.
- `resources/agent-tab.html` — replaced module globals (`streamingElement`, `reasoningElement`, `thinkingEl`, `currentTurnResponseCard`, `reasoningRenderedThisTurn`) with a `cardLifecycle` object (zero module globals for card refs). Replaced the dual `stream-token` branch + `switch(command)` bus with a single `dispatchMessage` that normalizes raw `stream-token` payloads into command form. Per-iteration separation now uses `cardLifecycle.isNewIteration(message.iteration)` instead of `message.message.indexOf('Processing... (step')`. Reasoning anchoring prefers the open streaming card, else the current turn's response card (only when no tool card followed it), else appends at end — so reasoning after a tool call lands above the next result card, not after the tool card. `@task:T29` tags converted to `@anchor:` (`t29-card-lifecycle`, `t29-message-dispatcher`, `t29-tool-step-boundary`).
- `vscode-app/changelog.md` — added `(T29)` refactor bullet under `## [Unreleased]` → `### Changed`.
- Verified: `tsc --noEmit` exits 0; `sync:check` ok.

### [2026-11-28] — Follow-up: reasoning + streaming parallel cards
- User reported reasoning card and streaming text card render in parallel during the same iteration.
- `resources/agent-tab.html` — added `reasoningFinalized` flag to `cardLifecycle`. In `appendStreamingText()`, when the first text chunk arrives after reasoning has rendered, the reasoning card is collapsed before the streaming card appears, giving a sequential flow (reasoning → response) instead of overlapping cards. Reset on `user_message`, `restored_message`, `clear_conversation`, and each new iteration boundary.
- `vscode-app/changelog.md` — added Fixed bullet under `## [Unreleased]`.
- Verified: `tsc --noEmit` exits 0; `sync:check` ok.

### [2026-11-28] — Follow-up: bare JSON tool calls leaking into streaming card
- User reported tool JSON `{"name":"list_directory","arguments":{...}}` still appearing inside the streaming text card instead of rendering as tool cards.
- `src/agent/AgentBridge.ts` — `extractBareToolCallsFromStreamBuffer()` already scanned the text buffer for complete bare JSON tool calls using brace-balancing. Fixed the emission logic: when the buffer contains `"name"` + `"arguments"` but the JSON is incomplete (split across chunks), text emission is now held back until the object resolves — preventing partial tool JSON from leaking as streaming text. Added a 500-char safety valve so natural language mentioning `"name"`/`"arguments"` doesn't buffer indefinitely. Complete tool calls yield `tool_call_started` chunks → render as tool cards via the existing `tool_start` → `cardLifecycle.appendToolCard` pipeline.
- `vscode-app/changelog.md` — added Fixed bullet under `## [Unreleased]`.
- Verified: `tsc --noEmit` exits 0; `sync:check` ok.

### [2026-11-29] — Architectural fix: bare/truncated tool names bypass detection entirely
- User reported `list_dir` (truncated tool name, no `{"name"` prefix) looping infinitely as streaming text — root cause of "fixing one, breaking other".
- Architectural fault: `AgentBridge.executeAgentLoop()` conflates flow control with UI rendering — tool-call detection is fragmented across streaming-time (JSON only) and post-stream phases, and loop detection only sees successfully-parsed tool calls. Bare/truncated tool names passed through as text, never reached `_toolCallHistory`, so loop detection never fired.
- Fix (`src/agent/AgentBridge.ts`):
  - Added `_knownToolNames: Set<string>` seeded from `ToolRegistry` after registry init (`AgentBridge.ts:~540`).
  - Added `extractBareToolNamesFromStreamBuffer()` — whole-word matching of known tool names with surrounding whitespace/newline boundary checks (`AgentBridge.ts:~4217`).
  - Unified streaming detection: `hasToolSignal` = JSON patterns OR bare tool name. Tries JSON parser first, then bare name parser. Holds back text emission while any tool signal is unresolved. Only emits partial text when NO tool signal is present.
  - Bare tool names yield `tool_call_started` → removed from text stream → enter `toolCallHistory` (L3016) and loop detection (`detectLoop`, L2995) → `LOOP_DETECTED` nudge + HARD STOP after repeated failures.
- `vscode-app/changelog.md` — added Fixed bullet under `## [Unreleased]`.
- Verified: `tsc --noEmit` exits 0; `sync:check` ok.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green (`tsc --noEmit` exits 0)
- [x] `@task:T29` removed/converted in src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T29)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
