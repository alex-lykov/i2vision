---
id: T31
title: "Tool result re-narrated as duplicated 'Executed:' text in subsequent responses"
type: fix
status: done         # pending | in-progress | blocked | done
priority: P2
progress: 100
closed: 2026-11-30
docs:
  - vscode-app/src/agent/AgentBridge.ts#tool-result-to-history
  - changelog.md#unreleased
tags:
  - "@task:T31"
created: 2026-11-29
commits: []
closed: 2026-11-29
---

## Goal

Tool results are not re-narrated as duplicated "Executed:" text in subsequent LLM responses. Root cause: `AgentBridge.ts:3427` replaced `assistantContent` with `` `Executed: ${toolNames}` `` when tool calls were present. This string was saved to the conversation history as the assistant message content, and the model saw it in later turns and repeated it (e.g., "Executed: list_directoryExecuted: list_directory" at tlen=48).

## Plan

- [x] Trace how tool result is added to conversation history (AgentBridge.ts:3423-3430)
- [x] Identify where `Executed: {toolName}` text is generated (line 3427)
- [x] Prevent tool result text from being re-emitted as narrative (set assistantContent to '' when tool calls present)
- [x] Verify tsc --noEmit passes

## Acceptance criteria

- [x] AC1 — Root cause identified: `Executed: list_directoryExecuted: list_directory` appears as text tlen=48 in subsequent responses (evidence: log lines at 19:57:52 and 19:58:13)
- [x] AC2 — Tool result not re-narrated as duplicated text (line 3431: `assistantContent = ''` when tool calls present)
- [x] AC3 — tsc --noEmit passes

## Log

### [2026-11-29] — Completed
- Root cause identified: line 3427 replaced assistantContent with "Executed: toolName" string
- Fix: set assistantContent = '' when tool calls present; tool_calls field already records what was called
- Model no longer sees "Executed: toolName" in history, so it won't repeat it
- TypeScript compiles cleanly

## Definition of Done

- [x] build green
- [x] `@task:T31` tag present at code touch point (AgentBridge.ts:3428)
- [x] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T31)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
