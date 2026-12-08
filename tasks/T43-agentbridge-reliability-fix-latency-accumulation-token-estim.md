---
id: T43
title: "AgentBridge reliability: fix latency accumulation + token estimate staleness + batch reasoning-token logging + GLM XML parser validation"
type: feat
status: pending         # pending | in-progress | blocked | done
priority: P2
progress: 0
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T43"
created: 2026-12-08
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

Fix four reliability bugs in `AgentBridge.ts` that waste turns during exploration:
- **Latency accumulation**: "Average latency" climbs monotonically 12.9s→99.6s across iterations despite each call being 2–11s; running average accumulates old samples instead of computing per-call average.
- **Token estimate staleness**: Prompt token count frozen at 7845 across iterations 9–13 while context changes; provider omits usage reporting on tool-call turns.
- **Per-token logging**: Every reasoning token dispatched as UI chunk without batching (~100ms batching reduces volume).
- **GLM XML parser coverage**: Strategy 7 parser exists at `AgentBridge.ts:4849` but needs edge-case validation and priority vs Strategy 6 documented.

## Plan

- [ ] Fix latency accumulation: change `averageToolDurationMs` computation in `recordToolCall()` to true running average (not cumulative sum). Ensure the metric resets or reflects per-iteration correctly.
- [ ] Fix token estimate staleness: ensure prompt token count updates from provider response across iterations; add provider usage reporting on tool-call turns.
- [ ] Batch reasoning-token logging/dispatch ~100ms to reduce per-token UI volume. Collect tokens in a buffer and flush on interval.
- [ ] Validate GLM XML parser (Strategy 7 at `AgentBridge.ts:4849`): test edge cases (unclosed tags, mixed formats) and document priority vs Strategy 6.
- [ ] Add/update unit tests for latency and token estimate fixes.

## Acceptance criteria

- [ ] AC1 — Latency warning is a true per-call moving average, not monotonically climbing (evidence: test output)
- [ ] AC2 — Token prompt estimate updates across iterations, not frozen at 7845 (evidence: test output)
- [ ] AC3 — Reasoning-token logging batched ~100ms, not per-token (evidence: file lines / test output)
- [ ] AC4 — GLM XML parser Strategy 7 edge cases covered; priority vs Strategy 6 documented (evidence: test output)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green (`tsc --noEmit`)
- [ ] `@task:T43` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T43)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated

## Log

### [2026-12-08] — Started
- created task file via `npm run task:new` (allocated T43)

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T43` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T43)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
