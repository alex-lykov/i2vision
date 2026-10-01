# Prompt Optimization Refactoring Plan for 3D LLM Provider

> Created: 2026-09-30
> Goal: Fix architectural issues in prompt construction, message preparation, and token optimization
> Principle: Each step must be independently testable — verify functionality before proceeding

## Step 1: Resolve `nativeToolCalls` Capability Conflict

**Problem:** `getProviderCapabilities('3d-llm')` returns `nativeToolCalls: false` but `ThreeDLlmProvider.getCapabilities()` returns `true`. AgentBridge uses the `false` value (tools embedded in system prompt), which is correct for the proxy. The provider declaration is wrong.

**Change:**
- `ThreeDLlmProvider.ts`: Change `nativeToolCalls: true` → `false` with comment "Proxy prompt-emulates tools; inject into system prompt"
- Verify `getProviderCapabilities()` and `ThreeDLlmProvider.getCapabilities()` return identical values

**Test:** Send a task to the agent. Verify:
- Tools are embedded in system prompt (not in API body `tools` field)
- Model receives and uses tool definitions correctly
- No behavioral change from current working state

---

## Step 2: Fix Path Strategy Contradiction in YAML

**Problem:** `3dllm.yaml` says "RELATIVE paths with forward slashes" while `deepseek.yaml` says "Absolute paths only". The model already uses relative paths successfully in 3D LLM sessions.

**Change:**
- `3dllm.yaml`: Keep relative paths (confirmed working by test logs)
- `deepseek.yaml`: Change to relative paths to match (or keep absolute if DeepSeek direct API requires it — verify first)
- Remove any path contradictions within each file

**Test:** Send a task that requires file operations. Verify:
- Model uses relative paths (e.g., `vscode-app/src/agent/AgentBridge.ts`)
- Tools resolve paths correctly
- No "file not found" errors from path confusion

---

## Step 3: Align Fallback Config with YAML

**Problem:** `ProviderPromptConfigLoader.getDefaultConfig('3dllm')` is substantially different from actual `3dllm.yaml` — more verbose, contradictory path instructions, different rule count. If YAML file is missing, fallback produces a different prompt.

**Change:**
- `ProviderPromptConfigLoader.ts`: Replace `getDefaultConfig('3dllm')` with a copy of `3dllm.yaml` content
- Ensure fallback matches YAML exactly (same rules, same path strategy, same constraints)

**Test:** Temporarily rename `3dllm.yaml`, restart extension, send a task. Verify:
- Fallback prompt works correctly
- Same path strategy as YAML
- Same behavioral rules
- Restore YAML file after test

---

## Step 4: Remove Debug Code from ProviderPromptBuilder

**Problem:** `ProviderPromptBuilder.ts` lines 93-104 have `console.log` and `console.error` for YAML type checking — debug code in production.

**Change:**
- Remove or convert to `this.log()` / `outputChannel.appendLine()` 
- Remove `buildWithDefaults()` stub (throws error) or implement it properly

**Test:** Send a task. Verify:
- No console.log output in debug console
- System prompt builds correctly
- No behavioral change

---

## Step 5: Unify Message Preparation Paths

**Problem:** The primary streaming path (`AgentBridge.executeAgentLoop → cli.callLLM` directly) bypasses `LLMAdapter.prepareMessages()`, meaning `compactToolTurnMessages()`, `trimMessagesToBudget()`, and the layered prompt assembler only run on the non-streaming fallback path.

**Change (incremental):**

### Step 5a: Move `compactToolTurnMessages()` optimization into the streaming path
- After tool results are added to messages in `executeAgentLoop`, call `compactToolTurnMessages()` to reduce message bloat
- This is the most impactful optimization — prevents sending full history after every tool call

**Test 5a:** Send a task with multiple tool calls. Verify:
- Message count stays bounded after each tool call
- No duplicate tool results in messages
- Model still has enough context to continue working

### Step 5b: Move `trimMessagesToBudget()` into the streaming path
- Before each `cli.callLLM()` call in the streaming path, check token budget and trim if needed
- Use the same `estimateTokens()` and `trimMessagesToBudget()` from LLMAdapter

**Test 5b:** Send a long task that generates many messages. Verify:
- Messages are trimmed when approaching 80% of context window
- System prompt is preserved after trimming
- Recent tool results are preserved
- Model can continue working after trim

### Step 5c: Remove the non-streaming fallback's separate `prepareMessages()` call
- Since streaming now handles all optimizations, the non-streaming path should use the same message array
- Eliminate the dual-path divergence

**Test 5c:** Compare logs between streaming and non-streaming paths. Verify:
- Same message array sent to CLI in both cases
- Same prompt optimizations applied
- No duplicate system prompt content

---

## Step 6: Integrate ContextMeter into Agent Loop

**Problem:** `ContextMeter` has comprehensive token tracking but is only used in `AgentTabManager` for UI display. The agent loop uses three separate estimation heuristics (chars/3.5, chars/4, chars/4) that aren't synchronized.

**Change:**
- Wire `ContextMeter.recordTokenUsage()` into `AgentBridge` after each LLM response (streaming and non-streaming)
- Use `ContextMeter.getContextUsage()` for compaction decisions instead of `estimateTokens()`
- Remove dead import in `ProxySessionManager`

**Test:** Send a multi-iteration task. Verify:
- ContextMeter shows accurate token usage in UI
- Compaction triggers at correct thresholds
- No discrepancy between UI display and actual compaction decisions

---

## Step 7: Clean Up Legacy Code

**Problem:** Multiple legacy systems coexist with the active YAML-based system.

**Changes:**
- Remove `ProviderPromptConfig.ts` (308 lines) — duplicates YAML+Builder system
- Remove XML tool extraction strategies (0b, 0c, 1, 2b, 4, 5, 6, 7, 8) from `ThreeDLlmProvider` — YAML explicitly prohibits XML format
- Keep only JSON extraction (strategy 2, 3) and "Calling:" format (strategy 4) as fallback
- Remove `hasNativeTools` deprecation — just remove the parameter since it's always `false`
- Remove dead `ContextMeter` import from `ProxySessionManager`

**Test:** Send tasks that exercise tool calling. Verify:
- JSON tool calls still extracted correctly
- No XML format fallback needed (model follows YAML instructions)
- No behavioral change from Step 6

---

## Risk Assessment

| Step | Risk | Mitigation |
|---|---|---|
| 1 | Very low — aligns declaration with existing behavior | Verify no code depends on `ThreeDLlmProvider.getCapabilities().nativeToolCalls === true` |
| 2 | Low — YAML change only | Test both file read and edit operations |
| 3 | Low — fallback only triggers if YAML missing | Test with renamed YAML, restore after |
| 4 | Very low — cosmetic | Verify prompt builds correctly |
| 5a | Medium — changes message array in main loop | Verify message count and model behavior |
| 5b | Medium — changes token budget logic | Verify trimming preserves critical context |
| 5c | Low — removes redundant code path | Compare logs between paths |
| 6 | Medium — changes compaction triggers | Verify compaction at correct thresholds |
| 7 | Medium — removes fallback strategies | Test tool calling thoroughly |

## Dependency Graph

```
Step 1 (nativeToolCalls) ──┐
                           ├──→ Step 5 (unify paths) ──→ Step 6 (ContextMeter)
Step 2 (YAML paths) ──┐   │                              ──→ Step 7 (cleanup)
                      ├───┤
Step 3 (fallback) ───┘   │
                           │
Step 4 (debug code) ──────┘
```

Steps 1-4 are independent and can be done in any order.
Step 5 depends on Step 1 (need to know if tools are in prompt or API body).
Step 6 depends on Step 5 (need unified paths for consistent token tracking).
Step 7 depends on Steps 5-6 (remove legacy only after new system is verified).