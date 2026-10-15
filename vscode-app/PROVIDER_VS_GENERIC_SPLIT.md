# Provider-Specific vs. Generic Functionality Split

> Companion to `AGENT_STATE_MACHINE_GAP_ANALYSIS.md`. Answers: *which orchestration concerns belong in the generic `AgentStateMachine` core, and which must be gated by the provider profile?* Worked example: **cost cap is a no-op for free providers (local Ollama, free DeepSeek / 3d-llm tier).**

---

## 1. The governing principle

> **The state machine must NEVER branch on provider *name* — only on capability *flags*.**
>
> Mechanism = generic (always present). Policy = generic code parameterized by a provider profile.

This is the same separation as:
- OS kernel (mechanism) vs. `sysctl` tunables (policy)
- TCP stack (mechanism) vs. socket options (policy)

A provider that is free does not delete the cost-cap *code*; it sets `pricing = null` so the *policy* self-disables. One code path, many configurations.

---

## 2. Three-layer taxonomy

```
┌──────────────────────────────────────────────────────────────────────┐
│ LAYER A — GENERIC CORE  (AgentStateMachine, no provider knowledge)   │
│   • state graph / transitions        • tool registry + router         │
│   • turn cap (MAX_ITERATIONS)        • loop detector                  │
│   • context metering + compaction    • belief/reflection states       │
│   • cancellation / PAUSED gate       • observability spans            │
│   → ALWAYS ON. Zero provider imports.                                 │
├──────────────────────────────────────────────────────────────────────┤
│ LAYER B — CAPABILITY FLAGS  (ProviderProfile — pure data)             │
│   supportsToolCalling  supportsStreaming  supportsVision             │
│   maxContextTokens     pricing|null       supportsSystemPrompt       │
│   rateLimit            toolCallFormat      supportsCostAccounting     │
│   → DATA ONLY. No logic. Serialized per provider.                     │
├──────────────────────────────────────────────────────────────────────┤
│ LAYER C — POLICIES  (generic code, reads Layer B)                     │
│   CostCapPolicy        if pricing === null → no-op                    │
│   TokenBudgetPolicy    reads maxContextTokens                         │
│   RetryPolicy          reads rateLimit                                │
│   StreamingPolicy      if !supportsStreaming → buffer mode            │
│   → LOGIC, but provider-agnostic. Activated/disabled by flags.        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Classification of every orchestration concern

| Concern | Layer | Why |
|---------|-------|-----|
| State transitions | **A** | invariant of the task lifecycle |
| Turn cap (`MAX_ITERATIONS`) | **A** | runaway-protection is universal — even free providers loop infinitely |
| Loop detection | **A** | universal; a free provider can still spin forever |
| Tool registry / router | **A** | task mechanics; format comes from B |
| Context metering (token count) | **A** | *window* is universal; the *limit value* comes from B |
| Context compaction | **A** | universal pressure-management |
| Belief / reflection | **A** | reasoning quality, provider-independent |
| Cancel / PAUSED | **A** | user control, provider-independent |
| Observability spans | **A** | debugging, provider-independent |
| **Cost cap ($)** | **C** | **only meaningful if `pricing !== null`** ← your example |
| Token budget (context window) | **C** | value from `maxContextTokens` |
| Retry / backoff | **C** | depends on provider `rateLimit` |
| Streaming vs buffered | **C** | depends on `supportsStreaming` |
| Tool-call wire format | **B** | `toolCallFormat: openai\|anthropic\|none` |
| Vision / multimodal | **B** | `supportsVision` |
| System-prompt handling | **B** | some providers fold it into first user turn |

---

## 4. Worked example — the cost cap

### Anti-pattern (what to avoid)
```ts
// ❌ WRONG: core branches on provider name
if (provider.name === 'deepseek-free') {
  // skip cost accounting
}
```
This leaks provider identity into the FSM and every new free provider needs a new `if`.

### Correct pattern
```ts
// Layer B — ProviderProfile (data)
interface ProviderProfile {
  pricing: { inputPer1k: number; outputPer1k: number } | null; // null = free
  supportsCostAccounting: boolean;                              // derived: pricing !== null
  maxContextTokens: number;
  // ...
}

// Layer C — CostCapPolicy (generic logic)
class CostCapPolicy {
  constructor(private budgetUsd: number, private profile: ProviderProfile) {}

  shouldHalt(spentUsd: number): boolean {
    if (this.profile.pricing === null) return false;  // free → no-op
    return spentUsd >= this.budgetUsd;
  }
}
```

### Provider configurations
| Provider | `pricing` | Cost cap behavior | Turn cap behavior |
|----------|-----------|-------------------|-------------------|
| Local Ollama | `null` | **auto no-op** | still active (loop safety) |
| DeepSeek free tier | `null` | **auto no-op** | still active |
| 3d-llm (free) | `null` | **auto no-op** | still active |
| DeepSeek paid API | `{...}` | active | active |
| Claude / GPT | `{...}` | active | active |

**Key insight from your example:** the *turn cap* and *loop detector* (Layer A) remain **essential even for free providers** — a free model can burn unbounded wall-clock time and generate infinite loops. Only the *monetary* dimension (Layer C, cost cap) is disabled. **Cost ≠ compute.** Free money ≠ free time.

---

## 5. Decision rule (one-liner)

> Ask: *"Does this concern change based on who the provider is, or based on what the user wants?"*
> - Changes by **provider** → Layer B (flag) + Layer C (policy reads flag).
> - Changes by **neither** → Layer A (generic core).
> - Changes by **user preference only** (e.g. budget amount) → Layer C parameter, not B.

---

## 6. Concrete refactor target

Current evidence from `AgentBridge.ts:19`:
```ts
import {getProviderCapabilities} from '../types/provider-types';
```
Already a `ProviderCapabilities` concept exists. **Action:** verify it models `pricing|null` and `supportsCostAccounting`; if the FSM has any provider-name branch, move it into a Layer-C policy that reads this flag. The FSM constructor should receive a `ProviderProfile`, never a provider name.

### Immediate checks
1. `read_file vscode-app/src/types/provider-types.ts` — confirm `pricing`/capabilities fields.
2. grep `provider.name ===` and `=== 'ollama'|'deepseek'` in `src/agent` — any hit is a Layer leak.
3. Confirm `AgentStateMachine` constructor takes a profile object, not a provider string.

---

## 7. Benefits of this split

- **Zero provider `if`-chains** in the core FSM → no combinatorial growth.
- **New provider = new data**, not new code (register a `ProviderProfile`).
- **Free vs paid** handled by one nullable field, tested once.
- **Loop/turn safety never accidentally disabled** when a provider is free.
- **Testability:** Layer A tested once; Layer C tested per capability combination; Layer B is pure data.

---

*Answer to: "cost cap is not important for free deepseek chat" — correct, and this doc shows how to express that as data (`pricing: null`) rather than a provider-specific branch, while keeping turn/loop safety universal.*
