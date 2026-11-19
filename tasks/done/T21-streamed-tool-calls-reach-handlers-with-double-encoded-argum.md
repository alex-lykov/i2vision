---
id: T21
title: "Streamed tool calls reach handlers with double-encoded arguments"
type: fix
status: done
priority: P2
progress: 100
docs:
  - README.md#tool-calls
  - changelog.md#unreleased
tags:
  - "@task:T21"
created: 2026-11-19
commits: [ec316d3]        # append SHAs at close
closed: 2026-11-19
---

## Goal

Tool calls must reach the tool handler as a plain object with top-level
parameters (`path`, `pattern`, `command`, ...), whatever shape the provider or
the text parser produced. Before this change a tool call whose payload arrived
inside a single `arguments`/`args`/`input` key — as an object or, more often,
as a JSON **string** — was passed through untouched, so handlers read
`arguments.path === undefined` and `list_directory` failed on every attempt
with `The "path" argument must be of type string. Received undefined`, burning
iterations until the agent gave up. A normalizer now runs on every path that
hands tool calls to the executor, and the `arguments` those calls are written
back to history with is the same normalized object, so the model no longer
sees (and re-copies) a double-encoded payload on the next turn.

Evidence that this was an extension-side bug and not the proxy's: the
free-deepseek proxy answers `/v1/chat/completions` with OpenAI-correct
`tool_calls`, `function.arguments` being the JSON **string**
`{"path":"vscode-app/src","recursive":true}`.

## Plan

- [x] add one static normalizer `AgentBridge.normalizeToolArguments()`
- [x] apply it to streamed chunks, both non-streaming response paths, the
      text-parser post-processing, the DSML parser and the history
      reconstruction
- [x] cover the shapes with tests
- [x] document the behaviour

## Acceptance criteria

- [x] AC1 — a tool call whose arguments are `{ arguments: '<json string>' }`
      executes with the unwrapped top-level fields (evidence:
      `agent/__tests__/toolArgumentNormalization.test.ts` — "AC1: unwraps a
      double-encoded arguments string").
- [x] AC2 — arguments delivered as a bare JSON string are parsed (evidence:
      same file, "AC2: parses a bare JSON string").
- [x] AC3 — flat arguments are left byte-identical, and a genuine
      `arguments` parameter that is not the only key is not stripped
      (evidence: "AC3: leaves flat arguments untouched", "AC4: keeps a genuine
      `arguments` parameter when it is not the only key").
- [x] AC4 — nested layers unwrap and invalid input degrades to `{}` instead of
      throwing (evidence: "AC5: unwraps nested layers", "AC6: tolerates
      non-JSON, null and array input").
- [x] AC5 — every text strategy that produced the wrapped shape now yields
      top-level fields: DSML invoke with a JSON-string `arguments` param,
      nested `{"name","arguments":"<json>"}` JSON, and DSML `<invoke>` with an
      `args` string (evidence: "AC7", "AC8", "AC9" in the same suite).

## Log

### [2026-11-19] — Started
- created task file
- root cause: `parseDSMLToolCalls()` unwrapped a wrapper key only when its
  value was a non-array **object**, so a JSON-string payload stayed nested;
  only Strategy 4 (DSML `<invoke>` regex) had an inline unwrap, and the
  streamed / non-streaming provider paths had none. The history reconstruction
  then re-serialized the nested object, so the wrapper round-tripped and the
  model re-emitted it.

### [2026-11-19] — Implemented
- `src/agent/AgentBridge.ts`: added static `normalizeToolArguments()` — unwraps
  a JSON string, then repeatedly unwraps a single `arguments`/`args`/`input`
  key (object or string) up to a small depth limit, and returns `{}` for
  anything that is not a JSON object.
- Applied at: the streamed chunk assignment, both non-streaming response
  mappings, the `parseToolCallsFromText` post-processing loop (before dedupe,
  so dedupe and the size guard see the real payload), `parseDSMLToolCalls()`
  (replacing its object-only unwrap) and the assistant `tool_calls` history
  reconstruction. The now-redundant inline unwrap in Strategy 4 was removed.
- Probe against the live proxy confirmed the payload arrives as the correct
  JSON string: `function.arguments = "{\"path\":\"vscode-app/src\",\"recursive\":true}"`.
- Gates: `tsc --noEmit` exit 0; `src/agent/__tests__`, `src/providers/__tests__`
  and `src/providers/3dllm` → 130 passed, 1 failed (the pre-existing
  `no-provider-name-branches.test.ts`, untouched); `npm run sync:check` exit 0.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `node ./node_modules/typescript/bin/tsc --noEmit -p ./`
      exit 0
- [x] `@task:T21` removed from src — none were ever added
- [x] `@doc:` anchors valid — added `@anchor:tool-argument-normalization` to
      the normalizer doc comment; no `@doc:` file anchors added
- [x] README updated — `README.md` tool-calling section notes that arguments
      are normalized before execution
- [x] changelog `(T21)` bullet added — `vscode-app/changelog.md` `## [Unreleased]`
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated — newest entry
- [x] progress.md updated — table + Mermaid rows

### Touched files

- `vscode-app/src/agent/AgentBridge.ts` — `normalizeToolArguments()` and its
  call sites (stream, non-stream, text parser, DSML parser, history)
- Tests: `vscode-app/src/agent/__tests__/toolArgumentNormalization.test.ts`
- Docs: `vscode-app/README.md`, `vscode-app/changelog.md`,
  `vscode-app/CHANGELOG.md`, `vscode-app/journal.md`, `vscode-app/progress.md`
