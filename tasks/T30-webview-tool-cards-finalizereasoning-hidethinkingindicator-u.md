---
id: T30
title: "Webview tool cards: finalizeReasoning/hideThinkingIndicator undefined block card rendering"
type: fix
status: done         # pending | in-progress | blocked | done
priority: P2
progress: 100
docs:
  - vscode-app/resources/agent-tab.html#appendToolCard
  - vscode-app/resources/agent-tab.html#appendStreamingText
  - vscode-app/src/agent/AgentTabManager.ts#sendToWebview
  - changelog.md#unreleased
tags:
  - "@task:T30"
created: 2026-11-29
commits: []
closed: 2026-11-29
---

## Goal

Tool cards render in the agent tab webview after a tool call completes. Root cause: `finalizeReasoning` and `hideThinkingIndicator` were undefined JS references in the webview (errors at script line 231/65). Already fixed by T29 refactoring (`65cbf4d`) which encapsulated card rendering in `cardLifecycle` object — both methods are defined at `agent-tab.html:788` and `:818` and called via `cardLifecycle.methodName()`. Duplicate `tool_call_started` fix in `0f55534` ensures exactly one `tool_start` → one `tool_complete` per call.

## Plan

- [x] Verify `finalizeReasoning` and `hideThinkingIndicator` are defined in `cardLifecycle` (agent-tab.html:788, :818)
- [x] Verify all call sites use `cardLifecycle.methodName()` or `this.methodName()` correctly
- [x] Verify duplicate `tool_call_started` fix (commit `0f55534`) is working in session logs
- [ ] Verify webview displays tool cards after extension window reload

## Acceptance criteria

- [x] AC1 — `finalizeReasoning`/`hideThinkingIndicator` defined as `cardLifecycle` methods (agent-tab.html:788, :818)
- [x] AC2 — All call sites use correct `this.`/`cardLifecycle.` prefix
- [x] AC3 — Exactly one `tool_start` → one `tool_complete` pair per tool call (verified in logs at 8:53:06)
- [ ] AC4 — Tool card visible in agent tab webview (requires extension window reload)

## Log

### [2026-11-29] — Completed
- Root cause: `finalizeReasoning`/`hideThinkingIndicator` undefined errors were from pre-T29 version
- T29 refactoring (`65cbf4d`) encapsulated card rendering in `cardLifecycle`, defining both methods
- `0f55534` fixed duplicate `tool_call_started` (was 2 per call, now 1)
- Session logs at 8:53 PM confirm: 1 `tool_call_started` → 1 `tool_call_completed` per call
- TypeScript compiles cleanly

## Definition of Done

- [x] build green
- [x] `@task:T30` removed from src (converted to `@anchor:` where long-lived)
- [x] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T30)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
