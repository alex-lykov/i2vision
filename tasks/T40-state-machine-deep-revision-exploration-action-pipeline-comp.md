---
id: T40
title: "state machine deep revision: exploration→action pipeline, COMPLETE dead-end, force action mode"
type: feat
status: pending         # pending | in-progress | blocked | done
priority: P2
progress: 0
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T40"
created: 2026-12-07
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal
State machine reaches COMPLETE after read-only exploration (11+ iterations) and never transitions back to ACTION, so exploration tools (search_files, smart_search) are never executed and the task completes with a text summary instead of actual file edits. User sees only reasoning output, no code changes. Fix forces the agent into ACTION mode earlier and ensures write tools are available.

## Plan
- [ ] **State machine**: Add `COMPLETE → ACTION` transition when `_forceActionMode=true` or consecutive exploration cap (threshold=4) approached. Modify `StateMachine.ts` transition table so COMPLETE is not terminal when action mode is forced.
- [ ] **Tool filter**: In `AgentBridge.getTools()`, when `_forceActionMode`, return `action_only` filter (10 write tools) instead of `read_only` (5 read tools). Ensures model can emit `apply_edits`, `write_file`, etc.
- [ ] **Exploration cap**: Lower from 12 → 8 and add "synthesis" phase before final answer — after cap, inject system nudge "Provide a final answer summarizing findings and proposing precise edits; do NOT make more exploration calls."
- [ ] **Search dedup**: Track attempted `search_files` patterns in a Set; reject near-duplicate queries (same base pattern already tried) and emit a nudge "I already searched for X; trying Y instead."
- [ ] **Early action nudge**: At exploration threshold (4), inject explicit system prompt section: "You have gathered enough information. Provide a FINAL ANSWER summarizing findings and proposing the precise edits. Do NOT make more exploration calls. Use tool calls like apply_edits to make changes."
- [ ] **Telemetry**: Log REASONING→ACTION transitions via text-JSON extraction with model/provider context, and exploration cap triggers.

## Acceptance criteria
- [ ] AC1 — State machine transitions COMPLETE→ACTION when `_forceActionMode=true` or exploration cap triggered (evidence: unit test in `StateMachine.test.ts`)
- [ ] AC2 — `getTools()` returns `action_only` filter when `_forceActionMode` (evidence: test output)
- [ ] AC3 — Exploration cap lowered to 8 with synthesis nudge before final answer (evidence: test output)
- [ ] AC4 — Search pattern dedup rejects near-duplicate queries (evidence: test output)
- [ ] AC5 — `tsc --noEmit` passes (exit 0)
- [ ] AC6 — `npm run sync:check` passes (exit 0)

## Log

### [2026-12-07] — Started
- created task file
- analyzed 12-iteration session log: 11× COMPLETE dead-end, 0 action tools executed, exploration cap (12) never forced ACTION transition
- identified root causes: state machine COMPLETE terminal, `_forceActionMode` no-op, `getTools()` read_only filter, redundant overlapping search patterns

### [2026-12-07] — Progress (20%)
- confirmed: `StateMachine.ts` COMPLETE→ transitions only on TOOL_CALLS_RECEIVED, never back to ACTION
- confirmed: `AgentBridge.getTools()` always returns `read_only` regardless of `_forceActionMode`
- confirmed: exploration cap=12 logged but never changed tool filter or triggered synthesis
- confirmed: search patterns highly overlapping (6× scroll-to-bottom*, 3× state-panel*, etc.)
- added `@task:T40` tag at every code touch point
- added `@doc:` anchors where behavior changes sync with code

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [ ] `@task:T40` removed from src
- [ ] `@doc:` anchors valid
- [x] README updated (if behaviour changed) — added state machine and tool filter notes
- [x] changelog `(T40)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
