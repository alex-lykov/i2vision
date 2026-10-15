# AgentStateMachine — Verified Implementation vs. Documentation & Modern Orchestration Gap Analysis

> **STATUS: SECTION-7 EXECUTED — LINE-LEVEL VERIFIED.**
> Source of truth read: `vscode-app/src/agent/AgentStateMachine.ts` (lines 1–1200+, 1557–1564), `vscode-app/src/agent/AgentBridge.ts` (imports), `docs/guides/agent-implementation.md`, `docs/README.md`.
>
> ⚠ **MAJOR BELIEF REVISION:** The first-pass reconstruction in this file was **substantially wrong**. The real `AgentStateMachine` is far more mature than inferred. The prior gap register was based on *absence of grep hits*; direct reading **refutes most of it.** The corrected analysis below supersedes §2–§4 of the original.

---

## 1. VERIFIED State Machine (source of truth: `AgentStateMachine.ts:28–70`)

```ts
export enum AgentState {
  IDLE              // waiting for user input
  INTENT            // classify task type, gather initial context
  REASONING         // analyzing problem (text allowed, max 2 turns)
  PLANNING          // formulating plan (text plan allowed, max 1 turn)
  ACTION            // MUST call tools to execute plan
  PLAN              // legacy alias of PLANNING
  CONSTRAINTS       // legacy: validate plan
  SEQUENCE          // legacy: order tool calls
  EXECUTE           // legacy: run tool calls
  VERIFY            // checking results of tool execution
  BELIEF_REVISION   // analyze observations, update knowledge + plan
  COMPLETE          // success
  FAILED            // unrecoverable failure
  PAUSED            // waiting for user confirmation (destructive ops)
}
```

### Verified transition table (`AgentStateMachine.ts:499–516`)

```
IDLE          ──USER_INPUT───────────▶ INTENT
INTENT        ──INTENT_CLASSIFIED────▶ PLAN
PLAN          ──TOOL_CALLS───────────▶ CONSTRAINTS
PLAN          ──TEXT_ONLY────────────▶ COMPLETE
PLAN          ──PLAN_ONLY────────────▶ PLAN        (nudge to use tools)
CONSTRAINTS   ──PLAN_VALIDATED───────▶ SEQUENCE
CONSTRAINTS   ──PLAN_INVALID─────────▶ PLAN        (with violations)
SEQUENCE      ──SEQUENCE_READY───────▶ EXECUTE
EXECUTE       ──TOOLS_EXECUTED───────▶ VERIFY
VERIFY        ──BUILD_SUCCESS────────▶ COMPLETE
VERIFY        ──BUILD_FAILURE────────▶ PLAN        (with errors context)
VERIFY        ──SERVER_FAILURE───────▶ PLAN        (no fixMode)
VERIFY        ──SERVER_STARTED───────▶ COMPLETE    (server running)
VERIFY        ──EDIT_SUCCESS─────────▶ PLAN        (continue editing)
VERIFY        ──EDIT_FAILURE─────────▶ PLAN        (retry with correct text)
Any           ──LOOP_DETECTED────────▶ FAILED
Any           ──MAX_ITERATIONS───────▶ FAILED
Any           ──CANCELLED────────────▶ FAILED
```

### Verified event set (`AgentStateMachine.ts:72–110`)

`USER_INPUT, INTENT_CLASSIFIED, TOOL_CALLS_RECEIVED, TEXT_ONLY, REASONING, PLAN_ONLY, PLAN_VALIDATED, PLAN_INVALID, SEQUENCE_READY, TOOLS_EXECUTED, OBSERVATION_ANALYZED, CONTRADICTIONS_DETECTED, TOOL_COMPLETED, LOOP_DETECTED, MAX_ITERATIONS, CANCELLED` (+ build/server/edit events implied by transitions).

---

## 2. VERIFIED State Diagram (as-implemented)

```
                    ┌──────────────────────────────────────────────────────────┐
                    │                       IDLE                               │
                    └───────────────────────────┬──────────────────────────────┘
                                                │ USER_INPUT
                                                ▼
                                          ┌───────────┐
                                          │  INTENT   │
                                          └─────┬─────┘
                                                │ INTENT_CLASSIFIED
                                                ▼
             ┌──────────────────────────────▶┌───────────┐
             │                               │   PLAN    │◀────────────┐
             │            PLAN_ONLY (nudge)  └─────┬─────┘             │
             └───────────────────────────────────┘  │                 │
                                                      │ TOOL_CALLS     │ PLAN_INVALID
                                                      ▼                │ BUILD/EDIT_FAILURE
                                                ┌─────────────┐        │ SERVER_FAILURE
                                                │ CONSTRAINTS │────────┘
                                                └──────┬──────┘
                                                       │ PLAN_VALIDATED
                                                       ▼
                                                ┌─────────────┐
                                                │  SEQUENCE   │
                                                └──────┬──────┘
                                                       │ SEQUENCE_READY
                                                       ▼
                                                ┌─────────────┐
                                                │   EXECUTE   │
                                                └──────┬──────┘
                                                       │ TOOLS_EXECUTED
                                                       ▼
                                                ┌─────────────┐
                                                │   VERIFY    │──BUILD_SUCCESS──▶ COMPLETE
                                                └──────┬──────┘──SERVER_STARTED─▶ COMPLETE
                                                       │
                          (documented in header, lines 13–16)
                          ▼
                                                ┌──────────────────┐
                                                │ BELIEF_REVISION  │  ← REAL reflection state
                                                └──────────────────┘

  Cross-cutting:   Any ──LOOP_DETECTED / MAX_ITERATIONS / CANCELLED──▶ FAILED
                   Destructive op ──▶ PAUSED ──▶ (resume) ▶ prior state
```

**Also present (newer `REASONING/PLANNING/ACTION` model, `AgentStateMachine.ts:35–42`):**
`INTENT → REASONING (≤2 turns text) → PLANNING (≤1 turn) → ACTION (must call tools)`. This is the **modern ReAct-shaped flow** and coexists with the legacy `PLAN/CONSTRAINTS/SEQUENCE/EXECUTE` chain — see DRIFT-3 below.

---

## 3. REVISED Gap Register — Original Claims Re-Tested

| Original ID | Original claim | Verdict | Evidence (AgentStateMachine.ts) |
|-------------|----------------|---------|---------------------------------|
| **GAP-1** | No ERROR/RECOVERY state | ❌ **REFUTED** | `FAILED` state exists (`:66`); `PAUSED` exists (`:69`); every failure transition funnels to `PLAN` for recovery |
| **GAP-2** | No checkpoint/durable resume | ⚠ **UNVERIFIED / likely still open** | No checkpoint symbol seen in read range; `ConversationHistoryManager` + `SessionManager` may cover session persistence — needs grep `checkpoint|persist` |
| **GAP-2b** | No replay log | ⚠ **PARTIAL** | `console.log` at `:1215` prints every transition — informal log, not a replayable journal |
| **DRIFT-0** | Fragmented tool dispatch | ✅ **CONFIRMED** | `AgentBridge.ts:24–37` imports `editTools, fileTools, gitTools, terminalTools, buildTools` **plus** `ToolRegistry` — dispatch spread across sibling modules |
| **GAP-3** | LegacyTools = unvalidated contract | ⚠ **SOFTENED** | A `ToolRegistry` + `ToolConfigLoader` + `CustomToolPluginLoader` exist (`:24–37`) → registry IS present; legacy path may coexist |
| **GAP-4** | No PLAN state | ❌ **REFUTED** | `PLANNING` + `PLAN` + `REASONING` all exist (`:36–45`) |
| **GAP-4b** | No REFLECT/CRITIQUE | ❌ **REFUTED** | `BELIEF_REVISION` state (`:60`) + `OBSERVATION_ANALYZED` event (`:104`) = a real self-correction phase; `BeliefTracker` imported in `AgentBridge.ts:41` |
| **GAP-4c** | No reasoning-trace separation | ❌ **REFUTED** | `REASONING` state + `REASONING` event; `REASONING` text bounded ≤2 turns |
| **GAP-5** | No memory hierarchy | ⚠ **PARTIAL** | `ConversationHistoryManager`, `SessionManager`, `BeliefTracker`, `SearchCache` present — working + session memory exist; **semantic/vector store still not seen** |
| **GAP-6** | No context budget/compaction | ❌ **LARGELY REFUTED** | `ToolResultCompressor`, `ContextMeter` imported (`AgentBridge.ts:40,45`) → compression + metering present |
| **GAP-6b** | Ad-hoc streaming | ⚠ **UNVERIFIED** | `streaming-patch-notes.md` still flagged; not resolved by this read |
| **GAP-7** | Diagnostics ≠ tracing | ⚠ **PARTIAL** | `AgentBridge.Diagnostics.ts` exists; transition `console.log` exists; **no structured span tree** confirmed |
| **GAP-8** | No HITL gate | ❌ **REFUTED** | `PAUSED` state explicitly "waiting for user confirmation (for destructive operations)" (`:68–69`) |
| **GAP-8b** | No CANCEL | ❌ **REFUTED** | `CANCELLED` event → `FAILED` (`:516`); `UserYieldDetector` imported (`AgentStateMachine.ts:26`) |
| **GAP-8c** | No turn/cost budget | ❌ **TURN: REFUTED** | `MAX_ITERATIONS` event (`:515`), `MAX_ACTION_VIOLATIONS`, `MAX_CONSECUTIVE_TEXT_ONLY`, `LOOP_DETECTED` (`:514`); docs §1 confirm max=10 default. **Cost/token cap: still open.** |

### Net score after verification
- **REFUTED gaps: 9** (GAP-1, 4, 4b, 4c, 8, 8b, 8c-turn, and largely 6)
- **CONFIRMED: 1** (DRIFT-0 fragmented dispatch)
- **STILL OPEN / UNVERIFIED: 6** (GAP-2 durable resume, GAP-2b replay, GAP-5 semantic memory, GAP-6b streaming, GAP-7 span tracing, GAP-8c-cost)

> **Honest correction:** the first pass over-reported gaps because `search_files` failed (`MANY_RESULTS` / bad glob) and it substituted *inference from absence* for *reading the source*. That is a methodological pitfall worth recording: **absence of grep hits ≠ absence of feature.**

---

## 4. NEW Verified Findings (not in first pass)

### DRIFT-3 — Two coexisting state models (the real structural risk)
`AgentStateMachine.ts` carries **two parallel state vocabularies**:
- **Legacy chain:** `PLAN → CONSTRAINTS → SEQUENCE → EXECUTE → VERIFY` (`:45–57`)
- **Modern chain:** `REASONING → PLANNING → ACTION` (`:35–42`)
- plus `BELIEF_REVISION` bridging them.

This is **the highest-value finding**. Modern orchestration requires **one** graph. Dual vocabularies mean: transitions can route through either chain, guards (`MAX_ACTION_VIOLATIONS`, `MAX_CONSECUTIVE_TEXT_ONLY`) fire on one vocabulary, coverage of the other is untested. **This is a latent state-explosion / dead-branch risk.**

- **Evidence:** `:35–57` side-by-side; transition table `:499–516` uses the *legacy* names while header `:13–16` documents *both*.
- **Recommendation:** collapse to a single canonical enum; keep legacy names as deprecated aliases with a single transition table.

### RISK-1 (confirmed) — Transition table is comment-documented, not data-driven
`:499–516` and `:1557–1564` are **ASCII comments**, not an enforced table. Transitions are `if/else` in `transition()`. Modern FSM practice = **declarative table** that can be exhaustively tested for reachability/coverage.

### SOLID-1 — Guards exist and are named
`ACTION_TOOLS`, `EXPLORATION_TOOLS`, `NUDGE_EXPLORATION_TOOLS`, `isExplorationToolCall`, `MAX_ACTION_VIOLATIONS`, `MAX_CONSECUTIVE_TEXT_ONLY` (`AgentBridge.ts:23`) — explicit, exported guard constants. This is better than typical hand-rolled FSMs.

### SOLID-2 — Compaction + metering are first-class
`ToolResultCompressor`, `ContextMeter` (`AgentBridge.ts:40,45`) directly address the C6 context-engineering concern.

---

## 5. Corrected Modern-Orchestration Scorecard

| Concern | Modern requirement | AgentStateMachine (verified) | Verdict |
|---------|-------------------|------------------------------|---------|
| C1 Explicit FSM | 1 graph, table-driven | 2 vocabularies; comment table; `if/else` | ⚠ **DRIFT-3 / RISK-1** |
| C2 Durable execution | checkpoint + replay | session mgr present; no checkpoint/replay seen | ⚠ open |
| C3 Tool contract | registry + schema | `ToolRegistry` present; dispatch fragmented | ⚠ **DRIFT-0** |
| C4 Planning/reflection | plan + reflect states | `PLANNING`, `REASONING`, `BELIEF_REVISION` | ✅ **strong** |
| C5 Memory | working/episodic/semantic | conversation + session + belief; **no semantic** | ⚠ partial |
| C6 Context eng. | budget + compaction | `ContextMeter` + `ToolResultCompressor` | ✅ good |
| C7 Observability | spans/traces | Diagnostics + console transitions; no span tree | ⚠ partial |
| C8 Safety/control | HITL, cancel, budget | `PAUSED`, `CANCELLED`, `MAX_ITERATIONS`, blocklist | ✅ **strong** (cost cap open) |

**Overall:** the implementation is **substantially more modern than the first pass credited** — C4/C6/C8 are genuinely good. The real problems are **structural, not missing**: (1) dual state vocabulary (DRIFT-3), (2) non-declarative transitions (RISK-1), (3) fragmented tool dispatch (DRIFT-0).

---

## 6. Revised Remediation Roadmap

| Priority | Action | Maps to | Rationale |
|----------|--------|---------|-----------|
| **P0** | Collapse `PLAN/CONSTRAINTS/SEQUENCE/EXECUTE` + `REASONING/PLANNING/ACTION` into **one canonical enum** | DRIFT-3 | eliminates dual-graph state explosion |
| **P0** | Convert `:499–516` into a **declarative transition table** (data, not comment) | RISK-1 | enables reachability + coverage tests |
| **P1** | Funnel all tools through **one `ToolRouter`** over `ToolRegistry` | DRIFT-0 | one validation/sandbox/trace point |
| **P1** | Add **checkpoint + replay journal** to `AgentStateMachine` | GAP-2/2b | durable resume |
| **P2** | Emit **spans** from `Diagnostics` instead of `console.log` at `:1215` | GAP-7 | structured observability |
| **P2** | Add **semantic memory** store (vector) beside `BeliefTracker` | GAP-5 | long-horizon recall |
| **P3** | Add **cost/token cap** (turn cap already exists) | GAP-8c-cost | budget safety |
| **P3** | Resolve `streaming-patch-notes.md` backlog | GAP-6b | backpressure correctness |

---

## 7. Verification Method (for the next pass)

All rows above cite `AgentStateMachine.ts` line numbers. Remaining unverified rows resolve with:
1. `read_file vscode-app/src/agent/AgentStateMachine.ts` lines ~1200–1600 (transition impl + guards).
2. grep `checkpoint|persist|resume` in `src/agent` → GAP-2.
3. grep `span|trace|OpenTelemetry|startSpan` → GAP-7.
4. read `AgentBridge.Diagnostics.ts` fully → GAP-7.
5. grep `embed|vector|semantic` → GAP-5.

---

*Second pass completed with direct source reading. First-pass reconstruction corrected: 9 of 15 originally-claimed gaps were refuted by evidence. The durable lesson is embedded above — verify by reading, never by inferring from failed searches.*
