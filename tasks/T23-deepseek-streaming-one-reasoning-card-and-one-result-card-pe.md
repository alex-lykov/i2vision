---
id: T23
title: "DeepSeek streaming: one reasoning card and one result card per step"
type: fix
status: pending
priority: P1
progress: 10
docs:
  - README.md#agent-tab
  - changelog.md#unreleased
tags:
  - "@task:T23"
created: 2026-11-21
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

On the **official DeepSeek** provider, one assistant step renders as several
cards: the Reasoning card and the result card show the same text, the answer is
split across several result cards, and tool cards appear between the fragments.
The user must see, per step, exactly one Reasoning card containing the
`reasoning_content` trace (streamed or not) and one result card containing that
step's actual output — final or intermediate.

Analysis of the current code shows the webview renderers are not the primary
culprit: the reasoning text is copied into the answer *upstream*
(`deepseek/DeepSeekProvider.ts:546-551`), the terminal stream chunk repeats the
whole body (`:524-553`), native `tool_calls` never reach the loop because they
are snake_case/nested while `AgentBridge` reads camelCase/flat
(`AgentBridge.ts:1958`), and the final answer is truncated to its longest
paragraph for the `assistant_response` card
(`AgentTabManager.ts:790-791`). The card shell therefore needs two adjustments
only: never render reasoning inside the result card, and keep one result card
per step instead of forking/duplicating it.

## Plan

### 1. Provider: keep the two channels separate (root cause)

- [ ] `src/providers/deepseek/DeepSeekProvider.ts:546-551` — do **not** copy
      `fullReasoning` into `terminal.text` on a tool-call turn. Emit it as the
      answer only on a pure answer turn (no `tool_calls`, nothing streamed on the
      text channel), and never when the reasoning deltas were already streamed.
- [ ] `src/providers/deepseek/DeepSeekProvider.ts:524-553` — the terminal
      `LLMResponse` must not re-send text that was already streamed as deltas
      (mirror the note in `FreeDeepSeekProvider.ts:518-528`: the bridge drain
      loop re-appends `chunk.text`).
- [ ] Emit the terminal tool calls in the bridge's shape (`toolCalls:
      [{id, name, arguments}]`) or normalize them in `CLI.callLLM`
      (`src/cliIntegration.ts:1186-1200`) — otherwise `AgentBridge.ts:1958`
      drops them and falls back to `parseToolCallsFromText`
      (`AgentBridge.ts:2152-2158`).

### 2. Bridge: one result stream per step

- [ ] `src/agent/AgentBridge.ts` stream loop — ignore `chunk.text` on a chunk
      with `chunk.done === true` when deltas were already forwarded
      (`textAlreadyStreamed` / provider-neutral flag), so the answer is rendered
      once.
- [ ] `src/agent/AgentTabManager.ts:784-793` — `cleanResponseText` must stop
      reducing a multi-paragraph answer to its longest paragraph; the final
      result card must carry the complete answer.
- [ ] `src/agent/AgentTabManager.ts:723-739` — `assistant_response` is a
      completion signal, not a second render pass: send `content` only when the
      step produced no streamed text.

### 3. Webview: card shell semantics

- [ ] `resources/agent-tab.html:1020-1031` — `assistant_response` must not
      append a second full-size card when the step's result card already exists;
      keep the reasoning fallback guarded by `reasoningRenderedThisTurn`.
- [ ] `resources/agent-tab.html:1169-1235` — the Reasoning card shows reasoning
      text only; it is created whenever reasoning exists, in both streaming and
      non-streaming paths (non-streaming: `reasoning` / `assistant_response`).
- [ ] `resources/agent-tab.html:1505-1539` — the result card shows the step's
      actual result text; a new card is created only for a new step, never for
      the same step's terminal echo.
- [ ] `resources/agent-tab.html:1381-1390` — `appendToolCard` finalizes the open
      result card without losing or duplicating it (no orphaned text, no second
      copy after the tool card).

### 4. Verification

- [ ] Reproduce on the official DeepSeek provider with a two-step tool turn
      (thinking enabled): one Reasoning card + one result card per step, tool
      cards between steps, no repeated text.
- [ ] Repeat with streaming disabled in settings — same card structure.
- [ ] Unit test in `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`
      pinning: a reasoning-only tool turn yields no `terminal.text` copy and a
      camelCase `toolCalls` payload; a pure answer turn keeps its text.
- [ ] `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      exit 0; `node ./node_modules/jest/bin/jest.js src/providers/deepseek`
      green; `npm run sync:check` exit 0.

## Facts verified before planning (do not re-derive)

- Reasoning deltas already reach the webview per token and are coalesced into
  one card (`resources/agent-tab.html:1169-1235`,
  `AgentTabManager.ts:625-629`). The reasoning card itself is not broken — its
  content is *duplicated* into the result card by the provider.
- The official provider's terminal chunk is an `LLMResponse` with nested
  snake_case `tool_calls` (`DeepSeekProvider.ts:672-683`,
  `types/provider-types.ts:132-139`); `AgentBridge` reads camelCase flat
  `chunk.toolCalls` (`AgentBridge.ts:1958`). `CLI.callLLM` passes generators
  through untouched (`cliIntegration.ts:1186-1190`), so no normalization happens.
- `FreeDeepSeekProvider` documents the exact trap at
  `FreeDeepSeekProvider.ts:518-528` ("MUST NOT be an LLMResponse — the bridge
  drain loop would re-append the whole body"); the official provider violates it.

## Acceptance criteria

- [ ] AC1 — A DeepSeek tool turn whose `content` is empty and `reasoning_content`
      is non-empty renders the trace only in the Reasoning card; the result card
      contains no reasoning text (evidence: repro log + unit test name).
- [ ] AC2 — Reasoning renders exactly once per turn in streaming mode; the
      `assistant_response` fallback does not add a second Reasoning card
      (evidence: webview console trace / card count in repro).
- [ ] AC3 — With streaming disabled, a response carrying `reasoning` still shows
      a Reasoning card and a result card (evidence: repro).
- [ ] AC4 — One result card per step; the terminal stream chunk no longer adds a
      duplicate copy of the streamed answer (evidence: unit test on the provider
      terminal chunk + repro).
- [ ] AC5 — Native DeepSeek `tool_calls` are consumed by the loop (no
      `parseToolCallsFromText` fallback when the API returned `tool_calls`)
      (evidence: log line showing parsed-from-text count 0 / test).
- [ ] AC6 — A multi-paragraph final answer is rendered in full; the result card
      is not reduced to the longest paragraph (evidence: unit test on
      `cleanResponseText` + repro).
- [ ] AC7 — `tsc --noEmit`, `jest src/providers/deepseek`, `sync:check` all exit
      0 (evidence: pasted output).

## Log

### [2026-11-21] — Started
- created task file with `scripts/task-new.js`
- analysed the DeepSeek official streaming path end to end; findings recorded in
  "Facts verified before planning" and mapped to the plan sections
- scoped the ask: the user's two requirements (reasoning card shows reasoning,
  result card shows the step result) are the visible symptoms; fixing only the
  webview shell would leave the duplication in place because it originates in
  `DeepSeekProvider` (reasoning copied into `terminal.text`, terminal body
  re-emitted) and in the tool-call shape mismatch.
- no code changes yet; `@task:T23` tags will be planted at each touch point when
  implementation starts

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T23` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T23)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
