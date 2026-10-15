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

## 4b. Verified provider-name leaks (grep evidence)

The principle in §1 is stated, but the codebase does **not** fully obey it yet. Grep of `provider === '...'` / `providerType === '...'` across `src/agent` and `src/providers` produced these concrete leaks:

| File | Line | Leak | Correct home |
|------|------|------|--------------|
| `src/agent/AgentTabManager.ts` | 728–736 | `if (provider === 'deepseek') … else if (provider === '3d-llm') … else if (provider === 'mistral') … else` → picks `defaultModel` string | **Layer B data**: `ProviderProfile.defaultModel` field, read generically |
| `src/agent/LocalAgentProvider.ts` | 241–245 | `if (provider === '3d-llm' && id === 'deepseek-web-v3') → fix model id` | **Layer B data**: migration map in profile, not FSM |
| `src/agent/LocalAgentProvider.ts` | 250–254 | `if (provider === '3d-llm') { contextLength = 64000 }` | **Layer B data**: `maxContextTokens` in profile |
| `src/providers/*` | 438 | `providerType === 'ollama' ? '/api/tags' : '/v1/models'` | **Correct** — this is *provider implementation*, allowed to know itself |
| `src/agent/SettingsPanel.ts` | 731–732 | `<option value="ollama">`/`"deepseek"` | **Correct** — UI enumeration, not FSM logic |

### Reading the split
- **`AgentTabManager` + `LocalAgentProvider` leaks are real violations** — they are *policy* (which default model, what context window) encoded as *name branches*. Each new provider needs a new `if` (exactly the anti-pattern in §1, line 81).
- **`providers/*` and `SettingsPanel` are NOT violations** — a provider knowing its own HTTP endpoint is Layer-D (implementation), and a settings `<option>` list is presentation. The rule only forbids the **orchestration core** from branching on names.

### Minimal fix (data, not branches)
Move both leaks into `ProviderProfile`:
```ts
interface ProviderProfile {
  defaultModel: string;                 // replaces AgentTabManager:728–736
  maxContextTokens: number;             // replaces LocalAgentProvider:250–254
  staleModelAliases?: Record<string,string>; // replaces LocalAgentProvider:241–245
  pricing: { inputPer1k: number; outputPer1k: number } | null;
}
```
Then `AgentTabManager`/`LocalAgentProvider` read the profile field unconditionally — zero provider-name `if`s, and `3d-llm`'s hardcoded 64k/`deepseek-chat` becomes ordinary profile data.

---

## 4c. Reconciliation: TWO live Layer-B interfaces (verified)

A code search revealed the codebase has **two** capability interfaces, both imported and consumed — not one:

| Interface | File | Keyed by | Consumed by | Nature |
|-----------|------|----------|-------------|--------|
| `LLMProviderCapabilities` | `src/types/provider-types.ts` | provider *instance* via `getCapabilities()` | `AgentBridge`, all `src/providers/*` | runtime contract |
| `ProviderProfile` + `PROVIDER_PROFILES` | `src/providers/ProviderProfile.ts` | `ProviderId` record | `AgentBridge` (`getProviderProfile`) | static registry |

**Both now carry `pricing | null`** (commits `2360489`, `6a665c4`).

### Canonical choice for policies
Future Layer-C policies (`CostCapPolicy`, `TokenBudgetPolicy`) should read **`ProviderProfile` (the static registry)** — it is already keyed by `ProviderId`, already imported by `AgentBridge`, and is the natural home for cross-provider policy data (`sessionPolicy.compactionThreshold` already lives there).

`LLMProviderCapabilities` stays as the **per-instance runtime** contract (streaming, tool-call format) that the provider answers about *itself*.

### Naming mismatch to resolve
`ProviderId` = `'3dllm'` (no hyphen), but the leak branches test `'3d-llm'` (hyphen). Any lookup keyed by `ProviderId` must normalize this, or `PROVIDER_PROFILES['3d-llm']` is `undefined`. **This is a live bug-risk in the planned refactor.** CONFIRMED: `getProviderProfile` (`ProviderProfile.ts:80–83`) does `PROVIDER_PROFILES[key] ?? PROVIDER_PROFILES.ollama` — an unknown key silently returns the **Ollama** profile, not an error. So `getProviderProfile('3d-llm')` yields Ollama's data (temperature 0.8, 2048 tokens). Any policy keyed through this function must first normalize `'3d-llm' → '3dllm'`, or it will read the wrong provider's `pricing`/settings without any warning. **Fix the key mapping before wiring policies.**

---

## 5. Decision rule (one-liner)

> Ask: *"Does this concern change based on who the provider is, or based on what the user wants?"*
> - Changes by **provider** → Layer B (flag) + Layer C (policy reads flag).
> - Changes by **neither** → Layer A (generic core).
> - Changes by **user preference only** (e.g. budget amount) → Layer C parameter, not B.

---

## 6. Concrete refactor target — VERIFIED against source

### 6.1 What the types already give us (`types/provider-types.ts`, read directly)

```ts
// ALREADY EXISTS — verified:
export interface LLMResponse {
  text: string; model: string; provider: string;
  reasoning?: string;
  tool_calls?: {...}[];
  usage?: { promptTokens: number; completionTokens: number; totalTokens?: number };  // :62–66
  [key: string]: any;
}
```

**Findings:**
- ✅ `LLMResponse.usage` already carries `promptTokens / completionTokens / totalTokens` (`:62–66`) — **token accounting data exists at the response level.** Token budget (Layer C) can be built with **zero provider changes.**
- ✅ `LLMResponse.provider` (`:50`) is present but is a **string** — this is the *identity* that must **never** be branched on in the FSM (Layer-leak risk).
- ❌ **No `pricing` / `costPer1k` field exists** in the read range of `provider-types.ts`. So **cost cap cannot be computed today** — Layer B must be extended with `pricing: {...} | null`.
- ⚠ `LLMRequest` (`:32–45`) has `maxTokens` per-request — a per-call cap, **not** a session budget. Session budget is still missing.

### 6.1b `LLMProviderCapabilities` — the actual Layer-B contract (`provider-types.ts:75–97`)

```ts
export interface LLMProviderCapabilities {
  streaming: boolean;
  nativeToolCalls: boolean;
  structuredMessages: boolean;
  sessionManagement: boolean;
  contextCompaction: boolean;
  authRequired: boolean;
  maxContextLength: number;          // ← Layer B context window
  chatEndpoint: string;
  healthEndpoint?: string;
}
```

**Critical confirmation from the source comment (`:70–73`):**
> *"Declares what a provider supports. AgentBridge reads these capabilities to adapt its behavior ... **instead of checking provider strings**."*

➡ **The capability-flag architecture is ALREADY the intended design.** Layer B exists and is explicitly meant to prevent provider-name branching. The split I described is not a proposal — it is the *documented intent*, partially realized.

**But the contract is missing the cost/token-budget dimensions:**

| Layer-B field | Present? | Note |
|---------------|----------|------|
| `streaming` | ✅ | |
| `nativeToolCalls` | ✅ | tool-call format |
| `structuredMessages` | ✅ | |
| `sessionManagement` | ✅ | server-side state |
| `contextCompaction` | ✅ | **delegated compaction** — Layer C decision exists |
| `authRequired` | ✅ | ⚠ not a cost proxy — do not abuse |
| `maxContextLength` | ✅ | **token budget window — usable today** |
| `pricing \| null` | ❌ **MISSING** | cost cap cannot be computed |
| `supportsCostAccounting` | ❌ **MISSING** | derived flag |

### 6.2 Gap closure status (revised)

| Layer B flag | Exists today? | Evidence | Action |
|--------------|---------------|----------|--------|
| `usage` (token counts) | ✅ yes | `provider-types.ts:62–66` | wire a `TokenBudgetPolicy` (Layer C) |
| `maxContextTokens` | ⚠ partial | `maxTokens` per-request only (`:40`) | add per-model window |
| `pricing \| null` | ❌ no | absent from types | **must add** for cost cap |
| `provider` (identity) | ✅ yes | `:50` | must NOT be branched on |
| `tool_calls` format | ✅ yes | `:54–61` | normalize via Layer B `toolCallFormat` |

### 6.3 Ordered action list (next step)

1. **Add `pricing: {inputPer1k; outputPer1k} | null` to the provider profile type.** `null` = free (Ollama / free DeepSeek / 3d-llm).
2. **Implement `TokenBudgetPolicy` first** — it needs no new data (`usage` already exists). Highest ROI, zero provider changes.
3. **Implement `CostCapPolicy` second** — no-ops while `pricing === null`; activates only when a paid profile registers prices.
4. **Grep gate:** `provider.name ===` / `provider === 'ollama'` in `src/agent` — any hit = Layer leak → move to a Layer-C policy reading a flag.
5. **FSM constructor** must accept a `ProviderProfile` object, never a provider name string.

> **Net:** token budget is *unblocked today* (data exists). Cost cap is *blocked on adding one nullable field*. Both stay as Layer-C policies — never as provider-name branches in `AgentStateMachine`.

---

## 7. Benefits of this split

- **Zero provider `if`-chains** in the core FSM → no combinatorial growth.
- **New provider = new data**, not new code (register a `ProviderProfile`).
- **Free vs paid** handled by one nullable field, tested once.
- **Loop/turn safety never accidentally disabled** when a provider is free.
- **Testability:** Layer A tested once; Layer C tested per capability combination; Layer B is pure data.

---

*Answer to: "cost cap is not important for free deepseek chat" — correct, and this doc shows how to express that as data (`pricing: null`) rather than a provider-specific branch, while keeping turn/loop safety universal.*
