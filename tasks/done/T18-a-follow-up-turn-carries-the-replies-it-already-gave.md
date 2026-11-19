---
id: T18
title: "A follow-up turn carries the replies it already gave"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#conversation-continuity
  - changelog.md#unreleased
tags:
  - "@task:T18"
created: 2026-11-19
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

A follow-up message ("go on") is answered against the newest question and with
the replies the agent already gave. Before this fix the history pass dropped
every text-only assistant turn, so the model received only its own user prompts:
it re-answered the oldest request, its reasoning repeated stale text, and the
turn burned its whole iteration budget without calling a tool. The history pass
now keeps each assistant reply next to the question it answered, and once the
session holds the earlier turns a continuation sends only the new input instead
of replaying the whole chat.

## Plan

- [x] keep text-only assistant turns in the injected history (drop only an assistant message with no text)
- [x] extract the history pass into the pure helper `AgentBridge.assembleHistory`
- [x] track `_promptCompacted` on the bridge and persist it as `AgentSessionState.promptCompacted`
- [x] send only the new input once the session holds the earlier turns; reset on a fresh conversation
- [x] re-attach the stable prompt parts when a continuation sends no system message
- [x] trim a tool-less long conversation at a user-turn boundary instead of leaving it unbounded
- [x] regression tests in `src/agent/__tests__/historyContinuation.test.ts`
- [x] README + changelog

## Acceptance criteria

- [x] AC1 — A history of `user → assistant (no tool calls)` is injected as `user, assistant`; the answer is no longer skipped (evidence: `historyContinuation.test.ts` › "keeps a text-only assistant reply next to its question", `AgentBridge.ts:306` — `static assembleHistory`).
- [x] AC2 — Two consecutive turns stay `user, assistant, user, assistant`; only user turns with nothing between them merge (evidence: `historyContinuation.test.ts` › "does not merge a user turn into the answer that preceded it" and "still merges user turns that nothing separates").
- [x] AC3 — Tool rounds still collapse into one assistant turn carrying the tool name, args and result, and a plain answer after a tool round survives as its own turn (evidence: `historyContinuation.test.ts` › "collapses consecutive tool rounds into one assistant turn", "keeps an answer that follows a tool round as its own turn").
- [x] AC4 — A continuation with `_promptCompacted` set logs `History not injected: provider session already holds N earlier turn(s)` and sends only the new input; a fresh conversation resets the flag (evidence: `AgentBridge.ts:1229` — `this._promptCompacted = false; // Fresh session holds no earlier turns`, `AgentBridge.ts:1297` — the log line, `ConversationHistoryManager.ts:69` — `promptCompacted?: boolean`).
- [x] AC5 — When a continuation carries no system message but the stable prompt parts are cached, the cache is reset so the prompt travels with the call (evidence: `AgentBridge.ts:1312-1313` — `llmAdapter.promptPartsCached()` / `resetPromptInjectionFlags()`, `historyContinuation.test.ts` › "reports cached prompt parts only after an injection").
- [x] AC6 — A tool-less conversation longer than 16 messages is trimmed to its newest turns and still starts on a user turn (evidence: `AgentBridge.LLMAdapter.ts:589-602` — `MSG_COMPACT_THRESHOLD`, `keep.shift()` on a non-user head).
- [x] AC7 — `tsc --noEmit -p ./` exits 0 and the affected suites pass (evidence: `TSC_OK`; jest `historyContinuation` 7/7 and `selectedModelRouting` + `toolMessageOrder` + `searchRequestComposition` 37/37).

## Log

### [2026-11-19] — Closed
- files: `vscode-app/src/agent/AgentBridge.ts`, `AgentBridge.LLMAdapter.ts`, `ConversationHistoryManager.ts`, new `src/agent/__tests__/historyContinuation.test.ts`, `README.md` (`### Conversation continuity`), `changelog.md`.
- docs: `README.md#conversation-continuity`, `changelog.md#unreleased`.
- tags: five `@task:T18` markers planted at the touch points and removed at close (`findstr /S /C:"@task:T18" src\*.ts` empty); the durable handle is `@anchor:continuation-context` in the test header.
- verification: `tsc --noEmit -p ./` → `TSC_OK`; `npm run compile` green; jest `historyContinuation` 7/7, `selectedModelRouting` + `toolMessageOrder` + `searchRequestComposition` 37/37; `sync:check` ok.
- no `TMP-DEBUG` markers; `git diff --stat` shows only the five in-scope files plus the new test.

### [2026-11-19] — Implemented, verification pending
- `AgentBridge.ts`: history injection delegates to `AgentBridge.assembleHistory`; `_promptCompacted` set per turn and reset on a fresh conversation; cache reset when a continuation carries no system message.
- `AgentBridge.LLMAdapter.ts`: `promptPartsCached()`, `isFirstMessage` from the cached flag, plain-conversation trim at a user boundary.
- `ConversationHistoryManager.ts`: `AgentSessionState.promptCompacted`.
- `src/agent/__tests__/historyContinuation.test.ts`: new suite.
- verification: `tsc --noEmit` exit 0; `historyContinuation` 7/7; `toolMessageOrder` + `searchRequestComposition` + `serverSideSearch` 36/36.
- remains: README/changelog, sync:check, commit.

### [2026-11-19] — Started
- created task file
- root cause: `AgentBridge.processStreaming` skipped every assistant message without `toolCalls` (`Skipped text-only assistant message ... - no tool calls`), so only user prompts reached the model; consecutive user turns were then merged, and the new input was appended after stale user text.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green (`tsc --noEmit` → `TSC_OK`, `npm run compile` green)
- [x] `@task:T18` removed from src (`findstr /S /C:"@task:T18" src\*.ts` returns nothing)
- [x] `@doc:` anchors valid (`README.md#conversation-continuity` exists; `changelog.md#unreleased` exists)
- [x] README updated (`### Conversation continuity`)
- [x] changelog `(T18)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
