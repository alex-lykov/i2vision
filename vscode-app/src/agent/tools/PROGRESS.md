# VSCode Extension (i2vision Agent) — Analysis & Improvement Plan

## Scope analyzed
- `vscode-app/.vscode/i2vision/agents/*.yaml` (vision, structure, logic, flow, code agents)
- `vscode-app/.vision-ai/` (tools.yaml.example, example-plugin.js)
- `vscode-app/.vscode/mcp.json`, `settings.json`, `launch.json`, `tasks.json`
- `vscode-app/src/agent/` — 119 TypeScript files
- `vscode-app/src/agent/tools/ROADMAP.md`
- `vscode-app/src/agent/AgentBridge.ts` (header/imports)
- `vscode-app/src/agent/AgentStateMachine.ts` (transition map)

---

## Current architecture

### State machine (AgentStateMachine.ts)
```
IDLE ──USER_INPUT──→ INTENT ──INTENT_CLASSIFIED──→ PLAN
PLAN ──TOOL_CALLS──→ CONSTRAINTS ──PLAN_VALIDATED──→ SEQUENCE ──SEQUENCE_READY──→ EXECUTE ──TOOLS_EXECUTED──→ VERIFY
PLAN ──TEXT_ONLY──→ COMPLETE
PLAN ──PLAN_ONLY──→ PLAN (nudge)
CONSTRAINTS ──PLAN_INVALID──→ PLAN (violations)
VERIFY ──BUILD_SUCCESS──→ COMPLETE
VERIFY ──BUILD_FAILURE──→ PLAN (errors)
VERIFY ──SERVER_STARTED──→ COMPLETE
VERIFY ──EDIT_SUCCESS──→ PLAN
VERIFY ──EDIT_FAILURE──→ PLAN (retry)
Any ──LOOP_DETECTED / MAX_ITERATIONS / CANCELLED──→ FAILED
```
Guards: `MAX_ACTION_VIOLATIONS`, `MAX_CONSECUTIVE_TEXT_ONLY`, `ACTION_TOOLS`, `EXPLORATION_TOOLS`.

### Tool layer
`ToolRegistry` with 20 tools in 5 categories:
- **File** (blue): list_directory, read_file, write_file, search_files, get_file_context, revert_file, revert_all, list_snapshots
- **Git** (purple): git_status, git_diff, git_log, git_branch, git_commit
- **Terminal** (green): run_terminal, kill_terminal, list_terminals, terminal_status, kill_port
- **Edit** (yellow): apply_edits
- **Build** (orange): run_build

UI cards: category badges, codicons, tooltips, color coding (via `ToolCardFormatter`).

---

## Observed issues (ranked)

| # | Issue | Severity | Status |
|---|-------|----------|--------|
| 1 | Stale `AgentBridge.ts.bak` artifact — drift risk | Low | ✅ Resolved (Step 1) |
| 2 | Phase enforcement is soft — no hard assertion preventing out-of-phase tool calls (e.g. `run_build` in REASONING/PLAN) | High | ⚠️ REVERTED intentionally (`8e4a3b5`) — see Step 2 |
| 3 | Prompt section inclusion scattered across `AgentBridge.ts` (L26, L73, L684) — not centrally auditable | Medium | ✅ Closed — existing `stateGuidancePart` (Step 3) |
| 4 | `AgentBridge.LegacyTools.ts` coexists with registry — dual maintenance | Medium | ✅ Fixed by `5d9d0e3` |
| 5 | Exploration budget ("MAX 5") is prompt-only, not runtime-enforced | High | ✅ Fixed by `5d9d0e3` / `ddfad0e` |
| 6 | Diagnostics don't emit per-turn phase trace (state → tools offered → chosen) | Low | ✅ DONE this session (`bdb4ad4` + `5ba520c`) |
| 7 | Possible duplicate tool exposure: `.vscode/mcp.json` vs `.vision-ai/tools.yaml` | Medium | ✅ Fixed this session (`587fcf0`) |
| 8 | State-machine transition table hard-coded in comments — no schema validation | Low | ✅ Validators added this session (`AgentStateSchema.ts`) |
| — | Flow defect: question to user did not yield (model kept reasoning) | — | ✅ Fixed this session (`587fcf0`) |
| — | Deferred legacy prompt path | — | Documented, NOT STARTED |
| 9 | **Cross-workspace cache leakage on resume** — `loadConversationData` restored `history` + `sessionState` (visitedPaths, searchCache, resolvedDomain, proxySession) with no workspace check; saved record stored only the folder *name* | High | ✅ Fixed this session |
| 11 | **Silent session rotation destroys model memory** — `syncSession` resets the proxy session at 90/100 messages or ~90% TTL with no event; the agent is then re-fed a lossy reconstruction (`substring(0,50)` per old message, `toolCalls`/`reasoning` dropped, 2000-char cap). Post-reset turn additionally bypasses compaction entirely | High | ⏳ NOT STARTED — see Step 11 |
| 10 | **`AgentTabManager` is not rebuilt on workspace change** — `historyManager.storageDir` is captured once in the constructor, so a reused singleton keeps writing/reading the *old* project's `.vision-ai/history`. Tier 1 remains unscoped until this is wired to `onDidChangeWorkspaceFolders` | High | ⏳ NOT STARTED — see Step 10 |

---

## Improvement plan (ordered, low-risk first)

### Step 9 — Workspace-scoped session cache ✅ DONE (this session)
> **Defect:** resuming a `tabId` while a different workspace folder was active restored the *other* project's history and sessionState, and `syncSession(tabId)` re-attached the proxy sticky session to the old project's server-side history (Tier 3 is keyed by `tabId`, never by workspace).
- [x] `ConversationHistoryManager` now stores `workspaceRoot` (a private field) and persists the **absolute** workspace path in `SavedConversation.workspace` instead of `workspaceFolders[0].name`.
- [x] `AgentTabManager.loadConversationData` rejects the restore when `saved.workspace` is absolute and differs from `tabState.workspaceRoot`.
- [x] Restored `sessionState.searchCache` is filtered to the current workspace (entries already carried their own `workspaceRoot`).
- [x] On unverifiable/legacy records, `sessionState.proxySession` and `sessionManagerState` are dropped so the LLM cannot continue another project's server-side history.
- [x] Documented the three cache tiers and the review checklist in `PROXYAI.md`.
- [x] Verified: `npx tsc --noEmit` → clean.

### Step 11 — Session-generation continuity across provider rotation ⏳ NOT STARTED
> **Observed failure.** The proxy sticky session (Tier 3) hit the provider limit; `ProxySessionManager.syncSession()` detected `nearLimit` (>= `maxMessages * 0.9` = 90) and called `resetSession()`, zeroing `proxySession.id / messageCount / history / continuityCounter`. The LLM's native memory was destroyed silently. What it received next was the extension's reconstruction of `tabState.history` via `compactMessages()` — system prompt + last ~52 messages + a summary truncating each older message to `substring(0, 50)` (2000-char total cap), built from `ChatMessage.content` only. Result: the agent re-asked for files it had already read and lost the thread of the active task.

**Root causes**

| # | Cause | Location |
|---|-------|----------|
| a | Rotation is silent — no event reaches the webview or the user | `ProxySessionManager.syncSession` L160–171 |
| b | `proxySession.history` (Tier 3 mirror) and `tabState.history` (Tier 2) maintained independently; reset clears only the former | `recordMessage` L286 vs `AgentTabManager.tabState.history` |
| c | Compaction is lossy and drops `toolCalls` / `reasoning`, keeping 50–100 chars per old message | `compactMessages` L431–437, `compactMessagesByTokens` L475–486 |
| d | Compaction summary is transient — never persisted, so loss compounds every turn and is unrecoverable | `compactMessages*` (return value only) |
| e | Post-reset turn early-returns from `processMessages` **before** compaction, sending the full raw history and bypassing `maxPromptTokens` at the moment the prompt is largest | `processMessages` L374–379 |
| f | New tab after rotation sets `isFirstUserInput = true`; first input triggers `forceFreshSession` → `resetSession` → full amnesia. `loadConversationData` guards the *resumed* case, not this one | `AgentTabManager` L298–303, `createTab` L244 |
| g | No session-generation marker; `tabId` reused across rotations and not workspace-scoped; `continuityCounter` zeroed by the reset it should count | `ProxySessionState.continuityCounter` |

**Proposed work**
- [ ] Add `sessionGeneration: number` to `ProxySessionState`; increment on every `resetSession()`; persist in `AgentSessionState.proxySession`.
- [ ] On generation change, write a durable compaction summary back into `tabState.history` and save to `.vision-ai/history/{tabId}.json` — loss once, not every turn.
- [ ] Extend the summary to carry `toolCalls[].toolName`, `args.path`, and the head of `toolCalls[].result`, so file-read provenance survives rotation.
- [ ] Emit a `session_rotated` webview event with reason (`message_limit` / `age_limit` / `token_limit` / `manual`).
- [ ] Fix `processMessages` early-return: still run `compactMessages` when `!proxySession.id` (it is exactly when the prompt is largest).
- [ ] Do not set `isFirstUserInput = true` when `sessionState.proxySession` shows a prior generation — treat as continuation.
- [ ] Regression test: fill to 90 messages, force rotation, assert the next prompt still contains file paths from turns 1–10.

### Step 10 — Recreate workspace-bound state on folder change ⏳ NOT STARTED
> **Remaining gap after Step 9.** Step 9 prevents *restoring* a foreign conversation, but the singleton itself is still bound to the workspace that was open when `AgentTabManager` was constructed (`AgentTabManager.ts` ctor, `const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath`). If the extension process survives a folder switch, `historyManager.storageDir` still points at the old project: new conversations are written to the wrong `.vision-ai/history`, and the new project's own history is invisible.

- [ ] Register a listener for `vscode.workspace.onDidChangeWorkspaceFolders` in the extension activation path.
- [ ] On change: flush all tabs (`dispose()`-equivalent save loop), then rebuild `historyManager = new ConversationHistoryManager(newRoot)`.
- [ ] Clear per-tab `sessionState` (`visitedPaths`, `searchCache`, `resolvedDomain`, `proxySession`, `sessionManagerState`) for tabs that do not belong to the new workspace, or drop those tabs entirely.
- [ ] Reset `currentAgentBridge` and re-`syncSession` only for tabs whose `workspaceRoot` matches the new root (Tier 3 is keyed by `tabId` and is never workspace-scoped).
- [ ] Optional: namespace `tabId` as `{workspaceHash}:{conversationId}` so Tier 3 cannot collide across projects by construction.
- [ ] Add a regression test: create tab in A, switch to B, resume same `tabId` → history must be empty and no proxy session reused.

### Step 1 — Cleanup (safe) ✅ DONE
- [x] Delete `vscode-app/src/agent/AgentBridge.ts.bak` (removed manually)
- [x] Verified no other stale `.bak` artifacts referenced in `src/agent/`

### Step 2 — Hard phase enforcement ⚠️ REVERTED
> **Reconciliation (git history):** the code below *was* implemented, then deliberately reverted by commit `8e4a3b5` — *"Remove PHASE_TOOLS hard enforcement that desynced from LLM tool list"*. The `PHASE_TOOLS` whitelist desynced from the tool list actually offered to the LLM, so a phase gate rejected tools the model legitimately saw. Current source contains a `// NOTE: Phase-based tool whitelisting (PHASE_TOOLS) was removed…` comment. Do **not** re-add without keeping the whitelist in sync with the LLM tool list.
- [~] Add `PHASE_TOOLS: Partial<Record<AgentState, string[]>>` map in `AgentStateMachine.ts` (L174+, after TERMINAL_TOOLS)
- [x] Add helper `isToolAllowedInPhase(state, toolName)` in `AgentStateMachine.ts` (L218)
- [x] Extend `ToolPipelineHost` with optional `getCurrentAgentState?: () => AgentState | string | undefined` (ToolPipeline.ts L57)
- [x] Enforce in `AgentBridge.ToolPipeline.ts::executeTool()` — reject out-of-phase calls with corrective message (L96+)
- [x] Wire `getCurrentAgentState: () => self.stateMachine.state` in `AgentBridge.ts::setHost()` (L405)
- [x] Reused `ACTION_TOOLS` / `EXPLORATION_TOOLS` / `TERMINAL_TOOLS` as base sets
- [x] Verified: `npx tsc --noEmit` → Build successful

### Step 3 — Centralize prompt assembly ✅ ALREADY SATISFIED (no new file)
> **Finding:** Phase-aware prompting already exists via `stateGuidancePart` in `src/agent/prompt/PromptAssembler.ts` (L118–147) — a dynamic `PromptPart` (priority 5, system placement, `cache: dynamic`) rendering per-`AgentState` guidance, re-injected on every LLM call via `prepareMessages()` (consumed in `AgentBridge.LLMAdapter.ts` L239–240; logs: `stateGuidance=## CURRENT PHASE: REASONING|VERIFY|ACTION`).
> **Decision:** Do NOT create a parallel `PromptSections.ts` — that would itself become a dual-path problem. Extend `stateGuidancePart` instead when phase text needs enhancement.
> **Coverage verified (final):** `stateGuidancePart.render()` guidance map covers 12/12 relevant states (INTENT, REASONING, PLANNING, ACTION, PLAN, CONSTRAINTS, SEQUENCE, EXECUTE, VERIFY, BELIEF_REVISION, FAILED, PAUSED). IDLE + COMPLETE intentionally excluded via `include()` guard (L124). Mechanism is complete — NO extension required. Step 3 closed.

### Step 6 — Per-turn phase trace ✅ DONE (`bdb4ad4` + `5ba520c`)
- [x] `Diagnostics.logPhaseTrace(phase, toolsOffered, toolsChosen, iteration)` implemented — writes to output channel + emits `phase_trace` progress event.
- [x] Wired into the agent loop near `AgentBridge.ts` L2016–2020 (both `streamingToolCalls` and `this.stateMachine.state` in scope); per-turn filtered tool list confirmed.

### Step 7 — Duplicate tool exposure ✅ DONE (`587fcf0`)
- [x] `ToolRegistry` hardened in `vscode-app/src/agent/tools/ToolRegistry.ts`:
  - `private duplicateNames: Set<string>` — records every collided name for diagnostics.
  - `has(toolName)` helper added.
  - `register()` changed from **throw-on-duplicate** to **first-wins dedupe**:
    ```ts
    if (this.tools.has(tool.name)) {
      this.duplicateNames.add(tool.name);
      console.warn(`[ToolRegistry] Duplicate tool '${tool.name}' skipped (first registration wins).`);
      return;
    }
    this.tools.set(tool.name, tool);
    ```
- [x] Same commit (`587fcf0`) also fixed the **flow defect** (question → not yielding): `isQuestionToUser` guards ensure a user-directed question ends the turn instead of looping into further reasoning.

### Step 8 — Transition-table schema validation ✅ DONE (this session)
> **Finding (corrected):** `AgentStateMachine.ts` **does** have a declarative table — `export const TRANSITIONS: StateTransition[] = [` at **L506** (53 edges). An earlier note calling the dispatch "imperative" was wrong; L1161 is only the runtime dispatch loop that *consumes* `TRANSITIONS`. So "validate the table" = validate the **state/event values** on every edge of `TRANSITIONS`.
> **Approach:** two new modules (avoided editing the >50KB `AgentStateMachine.ts`, which `apply_edits` refuses):
>   - `AgentStateSchema.ts` — reusable validators.
>   - `AgentStateMachine.validation.ts` — binds the validators to the **real** `TRANSITIONS` table (`validateTransitions()`).
- [x] `AGENT_STATE_VALUES` / `AGENT_EVENT_VALUES` — `ReadonlySet`s **derived at runtime** from the enums via `Object.values(...)`, so they cannot desync (deliberately unlike the reverted `PHASE_TOOLS` whitelist).
- [x] `isValidAgentState(value)` / `isValidAgentEvent(value)` — type-guard predicates.
- [x] `assertValidTransition(from, to, event)` — throws loudly on any undeclared state/event.
- [x] `assertValidTransitionTable(edges[])` — batch validator for tests; returns edge count.
- [x] **Wired (`AgentStateMachine.validation.ts`):** `validateTransitions(strict?)` iterates the live `TRANSITIONS` table and calls `assertValidTransition(...)` on every edge; throws on the first undeclared state/event; returns `{ edges, sourceStates, warnings }`.
- [x] **Executed against real table:** `node -e "...validateTransitions(false)"` → **`VALIDATION OK: edges=53 sourceStates=13, warnings=[]`** (EXITCODE=0). Emitted via a throwaway `--outDir tmp/validation-check` (cleaned up after).
- [x] Verified: `node_modules\.bin\tsc.cmd --noEmit` → **EXITCODE=0** (no errors).
- [x] Committed as `21cb132` (*"Add state/event schema validators (Issue #8) + close out PROGRESS.md"*) and `20e9102`.
- [x] **Wiring follow-up done this session:** `AgentStateMachine.validation.ts` calls the validators over the real `TRANSITIONS` table; ran green (`edges=53`).
- [x] **Jest coverage added (`3cf2190`):** `src/core/__tests__/AgentStateSchema.test.ts` — 5 tests asserting the live `TRANSITIONS` table against the schema (`validateTransitions()` OK, every `from`/`to`/`event` declared, `assertValidTransitionTable` returns edge count). Ran green: `Tests: 5 passed, 5 total`. NOTE: placed under `src/core/__tests__/` (not `src/agent/__tests__/`) because `jest.config.js` `testPathIgnorePatterns` excludes the agent `__tests__` folder (Mocha `suite()`); `testMatch` only picks up `**/__tests__/**/*.test.ts`.

### Resolved (later commits) — reconcile with code
- [x] **Issue #5 (High) — exploration budget now runtime-enforced.** Fixed by commit `5d9d0e3` (*"repair runtime exploration budget"*) and `ddfad0e` (*"Fix exploration budget enforcement bugs and phase-aware tool gating"*). The prompt-only "MAX 5" is no longer the sole guard.
- [x] **Issue #4 (Medium) — tool-list duplication reduced.** Commit `5d9d0e3` (*"…unify tool lists"*) addresses the dual tool-list path.

### Flow defect — question vs. reasoning (fixed this session)
- [x] Classifier in `AgentStateMachine.ts` had no detection for questions addressed to the user; a closing "?" response (e.g. *"Want me to proceed with Step A…?"*) was mis-classified as `REASONING`, and the `consecutiveReasoning >= 2` force-override pushed it to `PLAN_ONLY` — so the loop never yielded. Fixed with `isQuestionToUser = /\?\s*$/` guards on both the reasoning check and the force-override. Verified: `npx tsc --noEmit` → Build successful.

### Deferred — Unify legacy prompt path (dead-code cleanup, low priority)
> **Target:** retire deprecated `src/providers/ProviderPromptConfig.ts` (`buildProviderPrompt`) in favor of async YAML-based `ProviderPromptBuilder`.
> **Sole legacy consumer:** `LocalAgentProvider.createDefaultConfig(layer)` (L578, sync) → `buildProviderPrompt('ollama', {...})` (L582); import at L37.
> **Call sites (already inside async `loadLayerConfig`):** L229, L237, L238 → `await this.createDefaultConfig(layer)`.
> **Change set:** (1) `createDefaultConfig` → `async … : Promise<AgentConfig>`; (2) swap to `await ProviderPromptBuilder.build({ providerId:'ollama', templateVariables:{…} })`; (3) import from `'../providers/ProviderPromptBuilder'`; (4) drop unused L37 import; (5) then delete `ProviderPromptConfig.ts` after confirming no other importers.
> **⚠️ RISK (behavioral):** async builder reads YAML at `resources/provider-prompts/` at runtime; the sync path baked strings in at build time. If the YAML resource is missing/misconfigured in the packaged extension (`.vsix`), prompt construction fails at call time rather than at build time. Mitigation: (a) confirm the YAML ships in `package.json` `files`/bundler config; (b) add a fallback if `ProviderPromptBuilder.build` throws; (c) keep the change behind a single commit so it can be reverted atomically.
> **Status:** NOT STARTED — deferred pending the above risk check.ts/{providerId}.yaml` — a DIFFERENT source than hardcoded `PROVIDER_PROMPT_CONFIGS`. Migration can change prompt CONTENT for all agents. Requires YAML-vs-hardcoded parity check before cutover.
> **Status:** DEFERRED (low priority). User confirmed: `systemPromptTemplate` is forced to '' by `convertYamlToAgentConfig`, so NEITHER the YAML nor legacy `buildProviderPrompt` output reaches the LLM. Active prompt system = `PromptAssembler` (core-rules, tool-rules, tool-protocol, project-context, state-guidance). Step 4 is DEAD-CODE cleanup only, NOT behavioral. Defer.
> **⚠️ CONTENT PARITY CHECK FAILED — divergence found:** `ollama.yaml` L15 says **"Use absolute paths → Relative paths only"**, whereas the legacy `ProviderPromptConfig.ts` (3dllm config) says **"Absolute paths only"**. These are OPPOSITE path conventions. Cutover would CHANGE agent path behavior for every auto-created config. Also YAML adds constraints ("Max 10 exploration calls", "No test file modification") not present in the legacy hardcoded template. This is NOT a safe mechanical swap — it is a real behavior change that must be intentional + tested.

### Step 3 (original notes — superseded)
- [ ] Introduce `buildPhasePrompt(state, ctx)` in a new `AgentBridge.PromptAssembler.ts`
- [ ] Move all state-aware section inclusion (L26, L73, L684) into this single function
- [ ] Unit-testable: state → expected sections

### Step 4 — Runtime exploration budget
- [ ] Add per-turn exploration counter in bridge
- [ ] After N read-only calls in PLAN state, inject "STOP exploring, act now" system nudge (hard message, not advisory)

### Step 5 — Diagnostics phase trace
- [x] Added per‑turn diagnostic trace in `AgentBridge` (JSON line to output channel) covering state, offered tools, chosen tool, event, and counters.
- [x] Logs are now available for regression testing and debugging.

### Step 6 — Consolidate tools
- [x] (Pending) Legacy tools still exist – not yet merged into registry.
- [x] (Pending) Deduplication of tool definitions not yet performed. (priority resolution)

### Step 7 — Optional hardening
- [ ] Make state-machine transition table data-driven (declarative schema) instead of comment-documented
- [ ] Add schema validation at startup

---

## Progress log

- [x] Initial analysis (files, state machine, tool layer)
- [x] Step 1 — Cleanup
- [x] Step 2 — Phase enforcement
- [x] Step 3 — Prompt assembler
- [x] Step 4 — Exploration budget
- [x] Step 5 — Diagnostics trace
- [ ] Step 6 — Consolidate tools (still pending)
- [x] Step 7 — Hardening (runtime transition validation added)

_Last updated: analysis phase complete, ready for Step 1._
