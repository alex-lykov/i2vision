---
id: T46
title: "Cap structured tool-round replay in resumed history (59-call mega round)"
type: fix
status: done
priority: P2
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T46"
created: 2026-12-13
closed: 2026-12-13
commits: []              # uncommitted working tree (no commit requested)
---

## Goal

A resumed Atria session replays one historical assistant turn that
carries 59 parallel tool calls (26 `read_file`, 24 `search_files`,
7 `list_directory`, 2 `smart_search`; ~120k chars of results) as 59
`tool` messages on EVERY `prepareMessages` call — visible in the output
log as one assistant followed by an unbroken block of ~59 `tool` roles.
The sequence is protocol-valid, but resumed compaction is skipped and
the 512k token budget never trips, so the block is re-sent verbatim on
every iteration (latency + context cost, model overload). Bound the
structured replay of historical rounds in `assembleHistory`: keep the
first 12 calls of a round structured (deduplicated by name+args),
render the excess as text excerpts (name + args + 240-char result
excerpt, the existing argument-less rendering). Live (fresh) tool
results are untouched — the cap applies only to history assembly.

## Plan

- [x] `assembleHistory`: per-round structured cap (12) with dedupe by `toolName+args`; excess calls appended to assistant text with args + result excerpt
- [x] Tests: mega-round (15 calls) keeps 12 structured + excerpts; identical duplicate calls structured once; small rounds unchanged
- [x] tsc + targeted jest, changelog bullet, close-out

## Acceptance criteria

- [x] A 15-call historical round replays as 12 structured `tool_calls`+results with the excess as text excerpts, ids still paired 1:1 — evidence: `historyContinuation.test.ts` "caps structured replay of a mega-batch round at 12 calls and renders the excess as text excerpts"
- [x] Identical duplicate calls in one round are structured once, the repeat renders as an excerpt — evidence: `historyContinuation.test.ts` "structures an identical duplicate call only once and renders the repeat as an excerpt"
- [x] Small historical rounds unchanged (existing structured/argument-less cases green) — evidence: `historyContinuation.test.ts` + `toolMessageOrder.test.ts` 27/27 green, `tsc --noEmit` exit 0

## Log

### [2026-12-13] — Started
- diagnosed from the `prepareMessages: current roles = ...` log line + persisted session `.vision-ai/history/tab-1797069141043-i39v.json` (msg7: 59 toolCalls, all with args, 120459 result chars, 4 duplicate extra calls)
- verified the block is protocol-valid (`repairToolMessageOrder` passes; `assembleHistory` synthesizes per-call ids `call_N`) — the defect is unbounded replay size, not validity

### [2026-12-13] — Closed
- `assembleHistory` caps structured replay at `MAX_HISTORY_STRUCTURED_CALLS_PER_ROUND = 12` per round, deduplicates by `toolName+JSON(args)`, and renders excess/duplicate calls as assistant text lines with args (≤160 chars) + 240-char result excerpt (`@anchor:history-tool-round-cap`); live rounds untouched
- verified: `historyContinuation.test.ts` + `toolMessageOrder.test.ts` 27/27 green; `tsc --noEmit` exit 0
- `@task:T46` tags removed from src; README unchanged (no surface change)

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
