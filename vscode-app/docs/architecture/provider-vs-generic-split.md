# Provider-Specific vs. Generic Architecture (CURRENT STATE)

**Status:** Active — single source of truth for the provider/generic split.
**Last verified against code:** provider-types.ts, ProviderProfile.ts, AgentTabManager.ts, LocalAgentProvider.ts

> Supersedes the former root-level `PROVIDER_VS_GENERIC_SPLIT.md` (removed; this file is now the single source).
> Answers: *which orchestration concerns belong in the generic core, which are gated by provider data?*

---

## 1. Governing principle

> **The orchestration core NEVER branches on provider *name* — only on capability *flags*.**
> Mechanism = generic (always present). Policy = generic code parameterized by provider data.

A free provider does not delete the cost-cap code; it sets `pricing = null` so the policy self-disables. One code path, many configurations.

---

## 2. Three-layer taxonomy

| Layer | Code home | Status |
|-------|-----------|--------|
| **A — Generic Core** | `AgentStateMachine` + guards (`MAX_ITERATIONS`, `LOOP_DETECTED`, `CANCELLED`, `PAUSED`) | exists, always-on |
| **B — Capability data** | `PROVIDER_PROFILES` in `src/providers/ProviderProfile.ts` (keyed by `ProviderId`) | exists; **now carries `pricing`** |
| **C — Policies** | `CostCapPolicy` / `TokenBudgetPolicy` / `RetryPolicy` (to build) | read Layer B only; no-op when flag disables |

---

## 3. Two live Layer-B interfaces (verified)

| Interface | File | Keyed by | Consumed by | Nature |
|-----------|------|----------|-------------|--------|
| `LLMProviderCapabilities` | `src/types/provider-types.ts` | provider *instance* via `getCapabilities()` | `AgentBridge`, all `src/providers/*` | runtime contract |
| `ProviderProfile` + `PROVIDER_PROFILES` | `src/providers/ProviderProfile.ts` | `ProviderId` record | `AgentBridge` (`getProviderProfile`) | static registry |

**Canonical choice for policies:** `ProviderProfile` (static registry). It is already keyed by `ProviderId`, already imported by `AgentBridge`, and already holds policy-shaped data (`sessionPolicy.compactionThreshold`).
`LLMProviderCapabilities` stays the per-instance runtime contract.

---

## 4. Current Layer-B data (`ProviderProfile`)

```ts
interface ProviderProfile {
  id: ProviderId; // 'mistral' | 'ollama' | 'deepseek' | 'free-deepseek' | '3dllm' | 'inception' | 'openai'
  modelDefaults: { temperature; maxTokens; topP; stop? };
  /** One fact per axis; consumers never branch on a provider name. */
  tooling: {
    functionChannel: 'native' | 'prompt' | 'none';
    wireToolShape: 'openai-functions' | 'none';
  };
  search?: {
    executor: 'server' | 'proxy' | 'client' | 'none';
    serverTools?: ('deepseek_web_search' | 'deepseek_read_url')[];
    coexistWithFunctions?: boolean;
    systemRule?: string;
  };
  prompt?: { systemRole?; toolRules? };
  sessionPolicy: { compactionThreshold; resetOnProviderChange };
  pricing: { inputPer1k: number; outputPer1k: number } | null; // null = free
}
```

All four profiles currently set `pricing: null` (free tier: ollama, deepseek, 3dllm, mistral).

---

## 5. Free-provider example (cost cap no-op)

| Provider | `pricing` | Cost cap | Turn cap |
|----------|-----------|----------|----------|
| Local Ollama | `null` | auto no-op | still active |
| DeepSeek free tier | `null` | auto no-op | still active |
| 3dllm (free) | `null` | auto no-op | still active |
| DeepSeek paid API | `{...}` | active | active |
| Claude / GPT | `{...}` | active | active |

**Cost ≠ compute.** Turn cap and loop detector stay live even for free providers — a free model can burn unbounded wall-clock time and loop forever. Only the monetary dimension disables.

```ts
class CostCapPolicy {
  constructor(private budgetUsd: number, private profile: ProviderProfile) {}
  shouldHalt(spentUsd: number): boolean {
    if (this.profile.pricing === null) return false; // free → no-op
    return spentUsd >= this.budgetUsd;
  }
}
```

---

## 6. Verified provider-name leaks (to refactor)

| File | Line | Leak | Correct home |
|------|------|------|--------------|
| `src/agent/AgentTabManager.ts` | 728–736 | `if (provider === 'deepseek') … else if ('3d-llm') … else if ('mistral') …` → defaultModel | Layer B `defaultModel` |
| `src/agent/LocalAgentProvider.ts` | 241–245 | `if (provider === '3d-llm' && id === 'deepseek-web-v3')` → fix id | Layer B `staleModelAliases` |
| `src/agent/LocalAgentProvider.ts` | 250–254 | `if (provider === '3d-llm') { contextLength = 64000 }` | Layer B `maxContextTokens` |

**NOT violations (correct as-is):**
- `src/providers/*` — a provider knowing its own HTTP endpoint (Layer-D implementation).
- `src/agent/SettingsPanel.ts:731–732` — UI `<option>` enumeration, not FSM logic.

---

## 7. Bug found & fixed

`getProviderProfile` did `PROVIDER_PROFILES[key] ?? PROVIDER_PROFILES.ollama` → an unknown key (e.g. `'3d-llm'` with hyphen vs canonical `'3dllm'`) **silently returned the Ollama profile** (wrong temperature, tokens, pricing). Fixed by normalizing the key before lookup.

---

## 8. Next actions (ordered)

1. Add `defaultModel`, `maxContextLength`, `staleModelAliases` to `ProviderProfile`.
2. Replace the three leak sites with unconditional profile reads.
3. Build `TokenBudgetPolicy` first (data already exists: `LLMResponse.usage` + `maxContextLength`).
4. Build `CostCapPolicy` second (self-disables on `pricing === null`).
5. Add lint guard: no `=== '<provider>'` under `src/agent/` (except `SettingsPanel`).
6. FSM takes a `ProviderProfile` object, never a provider string.

---

## 9. Related docs

- `docs/architecture/agent-state-machine-gap-analysis.md`
- `docs/architecture/agent-state-machine.md`
- `docs/architecture/provider-architecture.md`
