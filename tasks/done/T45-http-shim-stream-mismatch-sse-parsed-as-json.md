---
id: T45
title: "Fix HTTP shim stream mismatch: SSE response parsed as JSON"
type: fix
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T45"
created: 2026-12-13
closed: 2026-12-13
commits: []              # uncommitted working tree (no commit requested)
---

## Goal

Post-T44 regression on the Atria HTTP-shim path: a deliberately
non-streaming iteration (narration recovery / stream-timeout fallback /
tool-only safety) sends `stream:true` on the wire (provider setting now
reaches the shim via the restored `providers` map) but the shim picks the
JSON parser from `request.stream === false`, so the SSE body fails with
`Unexpected token 'd', "data: {..." is not valid JSON`. The wire flag and
the parser branch must be driven by one effective-stream decision, and
the actual response content-type/body must be able to override a
gateway that streams anyway.

## Plan

- [x] `callHTTPProvider`: single `effectiveStream` (settings `stream:false` pins off; an explicit per-request `stream` wins otherwise; settings `true`/object form is the default) used for both `body.stream` and the parser branch; normalise object-form `config.stream` (`idleTimeoutMs`)
- [x] Response sniffing: `text/event-stream` (or a `data:` body) routes to the SSE parser even on a non-streaming request; a JSON body on a streaming request parses as JSON
- [x] Regression tests: config.stream=true + request.stream=false sends `stream:false` and parses JSON; SSE body on a non-streaming request is drained, not JSON-parsed
- [x] tsc + targeted jest, changelog bullet, close-out

## Acceptance criteria

- [x] Non-streaming request with settings `stream:true` sends `stream:false` on the wire and parses the JSON answer — evidence: `atriaSseToolCalls.test.ts` "sends stream:false and parses JSON when the caller forces non-streaming despite settings stream:true"
- [x] An SSE body on a non-streaming request is drained through the SSE parser instead of failing JSON.parse — evidence: `atriaSseToolCalls.test.ts` "drains an SSE body through the SSE parser even when the request was non-streaming", `cliIntegration.ts` `@anchor:stream-response-sniff`
- [x] Settings `stream:false` pins streaming off even when the caller asks to stream, and a JSON body on a streaming request parses as JSON — evidence: `atriaSseToolCalls.test.ts` pin-off and JSON-on-streaming cases (7/7 suite green)
- [x] `tsc --noEmit` green and no new test failures — evidence: canonical `node ./node_modules/typescript/bin/tsc --noEmit -p ./` exit 0; `providerSettingsReconcile` single failure confirmed pre-existing via stash A/B

## Log

### [2026-12-13] — Started
- diagnosed from live log: iteration 1 streamed fine, iteration 2 (`stream=false`) failed JSON parsing of an SSE body after 117s
- verified all `createHTTPProvider` callers (`createProviderForProvider`, `createProviderFromConfig` shim fallback) and that `config.stream` is a boolean from provider settings (object form only via the legacy `idleTimeoutMs` read)

### [2026-12-13] — Closed
- `callHTTPProvider` now computes one `effectiveStream`: settings `stream:false` pins streaming off; otherwise an explicit per-request `stream` wins (AgentBridge's forced non-streaming narration-recovery / stream-timeout fallback iterations reach the wire as `stream:false`), and the settings value (boolean `true` or legacy `{idleTimeoutMs}` object) is only the default. Both `body.stream` and the parser branch use it (`@anchor:stream-toggle`)
- response sniffing (`@anchor:stream-response-sniff`): `text/event-stream` or a `data:` body routes to `parseSSEStream` even on a non-streaming request (buffered body replayed through a synthetic stream; CLI passes the generator through and `LLMAdapter.callLLM` drains it); a JSON body on a streaming request parses via `convertResponse`
- tests: 4 new cases in `atriaSseToolCalls.test.ts` (7/7 green in that suite); `selectedModelRouting` + `OpenAIProvider` suites green; `providerSettingsReconcile` 1 failure confirmed pre-existing via stash A/B; `tsc --noEmit` green
- `@task:T45` tags removed from src; README unchanged (no surface change — transport wiring fix only)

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
