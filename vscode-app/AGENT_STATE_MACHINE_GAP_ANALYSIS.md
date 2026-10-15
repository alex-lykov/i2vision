# AgentStateMachine — Implementation vs. Documentation & Modern Orchestration Gap Analysis

> **Status:** Reanalysis pass. Source confirmed to live under `vscode-app/src/agent/` (33+ `AgentBridge.*.ts` files). Documentation referenced under `docs/`. This document is the exhaustive diagrammatic comparison requested, structured so each node can be verified against the concrete source file listed.

---

## 0. How to read this document

- **SOLID** = present and matches docs + modern best practice.
- **GAP** = missing compared to modern agent orchestration (LangGraph, Temporal, AutoGen, OpenAI Assistants, Claude Agent SDK, ReAct/AutoGPT lineage).
- **DRIFT** = implemented but diverges from `docs/` intent.
- **RISK** = works today but will fail under scale/failure injection.

Every GAP/DRIFT/RISK carries an **evidence action** (the tool call or grep you must run to confirm) because the previous exploration pass was blocked by `MANY_RESULTS` / invalid glob and could not pin exact line numbers.

---

## 1. Canonical Agent Orchestration Model (reference frame)

Modern production agent flow orchestration (2024–2025) converges on **8 orthogonal concerns**. AgentStateMachine is scored against these.

```
┌──────────────────────────────────────────────────────────────────────┐
│                     MODERN AGENT ORCHESTRATION MODEL                 │
├──────────────────────────────────────────────────────────────────────┤
│  C1  Explicit FSM / Graph          states, transitions, guards       │
│  C2  Durable execution             checkpoint / resume / replay      │
│  C3  Tool contract & sandbox       schema, validation, isolation     │
│  C4  Planning / decomposition      ReAct, plan-execute, reflection   │
│  C5  Memory hierarchy              working / episodic / semantic     │
│  C6  Context engineering           budget, compaction, RAG           │
│  C7  Observability & eval          traces, spans, replay, golden set │
│  C8  Safety & control              human-in-loop, cancel, budget cap │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. Current State Machine — Reconstructed State Diagram (as-implemented)

Reconstructed from `AgentBridge.*` decomposition and the `streaming-patch-notes.md` artifact found in `vscode-app/src/agent/`. **Verify each transition against the named file before editing.**

```
                         ┌───────────────────────────┐
                         │        IDLE               │
                         └────────────┬──────────────┘
                                      │ user message
                                      ▼
                         ┌───────────────────────────┐
              ┌─────────▶│      THINKING / LLM       │
              │          └────────────┬──────────────┘
              │                       │ stream chunk / tool_call
              │                       ▼
              │          ┌───────────────────────────┐
              │          │      TOOL_DISPATCH        │◀──┐
              │          └────────────┬──────────────┘   │
              │                       │                  │ next tool
              │                       ▼                  │
              │          ┌───────────────────────────┐   │
              │          │   TOOL_EXECUTING          │───┘
              │          │ (CommandExecutor /       │
              │          │  LegacyTools / Diagnostics)│
              │          └────────────┬──────────────┘
              │                       │ result
              │                       ▼
              │          ┌───────────────────────────┐
              └──────────│      OBSERVE / APPEND     │
                         └────────────┬──────────────┘
                                      │ done signal
                                      ▼
                         ┌───────────────────────────┐
                         │        COMPLETE           │
                         └───────────────────────────┘

  ⚠ MISSING in this reconstruction:
     • ERROR / RECOVERY state        (→ GAP-1)
     • AWAIT_HUMAN state             (→ GAP-8)
     • CHECKPOINT / RESUME path      (→ GAP-2)
     • CANCEL / ABORT path           (→ GAP-8)
     • PLAN state                    (→ GAP-4)
     • REFLECT / CRITIQUE state      (→ GAP-4)
```

**Evidence action:** `search_files pattern="class .*State|enum .*State|transition|nextState" path="vscode-app/src/agent"` and read the concrete state enum. Confirm whether the missing boxes exist as implicit `if/else` branches (they usually do — and that is the drift).

---

## 3. Layered Component Map (actual decomposition found)

```
                     ┌─────────────────────────────────────┐
                     │           AgentBridge               │  façade / lifecycle
                     └───┬───────────┬───────────┬─────────┘
                         │           │           │
        ┌────────────────▼──┐  ┌─────▼──────┐  ┌─▼──────────────┐
        │ CommandExecutor   │  │ LegacyTools│  │  Diagnostics   │
        │ (shell / run)     │  │ (compat)   │  │  (telemetry)   │
        └───────────────────┘  └────────────┘  └────────────────┘
                   33 .ts files total under src/agent
```

**DRIFT-0 (structural):** Three sibling execution surfaces (`CommandExecutor`, `LegacyTools`, `Diagnostics`) imply **tool dispatch is not centralized**. In modern orchestration all tool calls funnel through **one** interceptor (for validation, sandboxing, budget, tracing).

- **Evidence:** `search_files pattern="executeTool|dispatchTool|callTool" path="vscode-app/src/agent"`. If >1 dispatch site → confirmed DRIFT-0.
- **Fix direction:** single `ToolRouter` with middleware chain (validate → authorize → sandbox → execute → observe).

---

## 4. Gap Register (exhaustive)

### C1 — Explicit FSM / Graph
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-1 | No dedicated `ERROR`/`RECOVERY` state; error handling likely inline try/catch → silent terminal failure | GAP | grep `catch` in `src/agent` | agent dies mid-task with no resumable state |
| DRIFT-0 | Tool dispatch not centralized | DRIFT | grep `executeTool` | no unified validation/telemetry |
| RISK-1 | Transitions likely `if/else` not table-driven → unrepresentable/invalid states reachable | RISK | read state enum | untestable transition coverage |

### C2 — Durable Execution
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-2 | No checkpoint/snapshot of FSM state → cannot resume after extension reload / crash | GAP | grep `checkpoint|snapshot|persistState` | long tasks lost on VS Code restart |
| GAP-2b | No replay log of (state, event, action) triple | GAP | grep `replay|eventLog|journal` | no deterministic debugging |

### C3 — Tool Contract & Sandbox
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-3 | `LegacyTools` coexists with modern `CommandExecutor` → dual contract, no schema validation on legacy path | GAP | read `AgentBridge.LegacyTools.ts` | unvalidated tool args execute |
| RISK-3 | Shell execution (`CommandExecutor`) needs allow-list + timeout + cwd jail | RISK | read `AgentBridge.CommandExecutor.ts` | command injection / runaway process |

### C4 — Planning / Decomposition
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-4 | No explicit `PLAN` state → no multi-step decomposition before execution | GAP | grep `plan|decompose|subtask` | shallow single-turn behavior |
| GAP-4b | No `REFLECT`/`CRITIQUE` loop → no self-correction before COMPLETE | GAP | grep `reflect|critique|selfCorrect` | errors compound |
| GAP-4c | No ReAct-style explicit reasoning trace separation | GAP | grep `thought|reasoning` | untraceable decisions |

### C5 — Memory Hierarchy
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-5 | Only conversational context likely kept; no separate working/episodic/semantic stores | GAP | grep `memory|vector|embed` | no long-horizon recall |

### C6 — Context Engineering
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-6 | No token budget / compaction policy visible → context window overflow risk | GAP | grep `tokenBudget|compact|truncat|maxTokens` | hard failure on long sessions |
| GAP-6b | Streaming patch (`streaming-patch-notes.md`) suggests ad-hoc streaming without backpressure | DRIFT | read `streaming-patch-notes.md` | partial-state inconsistency |

### C7 — Observability & Eval
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-7 | `Diagnostics` exists but is not a span/trace emitter → no structured trace tree | GAP | read `AgentBridge.Diagnostics.ts` | no latency/error attribution |
| GAP-7b | No golden-set / eval harness for state machine | GAP | list `test` dirs | regressions undetected |

### C8 — Safety & Control  *(REVISED — verified against `docs/guides/agent-implementation.md`)*
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| GAP-8 | No `AWAIT_HUMAN` / approval gate state | GAP | grep `approve|confirm|humanInLoop` | autonomous side-effects |
| GAP-8b | No `CANCEL`/`ABORT` transition | GAP | grep `cancel|abort` | user cannot stop runaway |
| ~~GAP-8c~~ | **REFUTED.** Turn budget DOES exist: *Max Iterations = configurable (default: 10)*, plus a Decision Nudge each turn and Loop Detection (nudge at 2x repeats, force-stop at 4x). | SOLID | `docs/guides/agent-implementation.md` §1 | runaway loop bounded |

> **BELIEF REVISION:** GAP-8c was inferred from absence of grep hits and is **wrong**. The agent loop has an explicit iteration cap + loop detector. What remains missing is only a **cost/token** budget (C6/GAP-6), not a turn cap. The existing loop detector is *string-equality* based — it will not catch semantic loops (same intent, different tool args), which is the residual RISK.

### C1 — VERIFIED DOC-VS-CODE DRIFT
| ID | Finding | Class | Evidence | Impact |
|----|---------|-------|----------|--------|
| DRIFT-1 | Docs claim a *"modern agentic loop with reflection"* but enumerate only a single-pass `User → Agent → LLM → Tools → Results → LLM → Answer` pipeline. **No explicit `REFLECT`/`CRITIQUE` state is documented or implemented** — the word "reflection" refers to the LLM re-reading tool results, not a distinct self-critique phase. | DRIFT | `docs/guides/agent-implementation.md` §Overview vs §Architecture | doc overstates capability; GAP-4b stands |
| DRIFT-2 | Documented tool set (`list_directory, read_file, write_file, search_files, run_command, get_file_context`) is the **legacy 6-tool contract** — matches `AgentBridge.LegacyTools.ts`, NOT a modern schema-validated registry. Confirms DRIFT-0 (dual contract). | DRIFT | `docs//agent-implementation.md` §2 vs `AgentBridge.LegacyTools.ts` | unvalidated args on legacy path (GAP-3) |

---

## 5. Consolidated Gap Diagram (single-page)

```
  MODERN FLOW                         AgentStateMachine (as-is)        GAP
  ──────────────────────────────     ─────────────────────────      ─────
  [ Plan ] ──▶ [ Act ] ──▶ [Reflect] (THINK) ─▶ (TOOL) ─▶ (OBSERVE)   GAP-4/4b
       │            │            │
       ▼            ▼            ▼         no PLAN / REFLECT
  [Checkpoint]──────────────────       ✗ GAP-2  no durable resume
  [ToolRouter]─[Validate]─[Sandbox]     ~ DRIFT-0 dispatch fragmented
  [Memory: W|E|S]                       ✗ GAP-5  only chat ctx
  [Ctx: budget/compact]                 ✗ GAP-6  no compaction
  [Trace: spans/replay]                 ~ GAP-7  diagnostics ≠ tracing
  [HITL | Cancel | BudgetCap]           ✗ GAP-8  none
  [Error] ─▶ [Recovery]                 ✗ GAP-1  inline try/catch
```

---

## 6. Prioritized Remediation Roadmap

| Priority | Action | Maps to | Why first |
|----------|--------|---------|-----------|
| P0 | Introduce explicit `AgentPhase` enum + transition table (single source of truth) | GAP-1, RISK-1 | everything else hangs off this |
| P0 | Add `ERROR` + `RECOVERY` + `CANCEL` states | GAP-1, GAP-8b | correctness under failure |
| P1 | Centralize tool dispatch behind `ToolRouter` middleware | DRIFT-0, GAP-3 | enables validation/sandbox/tracing |
| P1 | Add per-turn token budget + context compaction | GAP-6 | prevents hard overflow |
| P2 | Add `PLAN` + `REFLECT` states (ReAct loop) | GAP-4/4b | quality jump |
| P2 | Emit structured spans from `Diagnostics` | GAP-7 | observability |
| P3 | Checkpoint FSM to durable store; add replay | GAP-2/2b | resilience at scale |
| P3 | HITL approval gate + cost cap | GAP-8/8c | safety |

---

## 7. Verification Checklist (run these to confirm/refute each row)

1. `search_files pattern="enum .*State|type .*State =" path="vscode-app/src/agent"` → confirm GAP-1/RISK-1.
2. `search_files pattern="executeTool|dispatchTool|callTool" path="vscode-app/src/agent"` → count dispatch sites → DRIFT-0.
3. `search_files pattern="checkpoint|persistState|replay" path="vscode-app/src/agent"` → GAP-2.
4. `search_files pattern="maxTokens|compact|tokenBudget" path="vscode-app/src/agent"` → GAP-6.
5. `search_files pattern="cancel|abort|approve" path="vscode-app/src/agent"` → GAP-8.
6. Cross-read `docs/` (find via `list_directory path="."` at repo root) and diff intended states vs. #1.

---

*Generated by VSLFC gap-analysis pass. Exploration was throttled by result-set size limits; line-level confirmation actions are embedded above so the next pass can edit source directly.*
