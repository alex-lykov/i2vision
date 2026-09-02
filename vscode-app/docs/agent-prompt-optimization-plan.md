# Agent Prompt Optimization Plan

## Executive Summary

**Goal:** Reduce token usage by 30-40% per agent iteration by eliminating redundant prompt content.

**Current State:** System prompt (1,300-1,700 tokens) is rebuilt and re-sent in EVERY llm call, wasting ~15,000 tokens per 10-iteration session.

**Target State:** System prompt sent only once, compressed tool definitions, conditional nudges.

**Expected Impact:**
- 2,000-2,500 tokens saved per iteration
- 20+ iterations possible before context limits (vs current 10-15)
- Reduced latency (fewer tokens to process)
- Lower API costs (if using paid providers)

---

## Status Update (2026-09-02)

### Done
- Optimization #1: System prompt now sent only once per fresh conversation (`AgentBridge.ts` lines 797-810).

### Remaining (TODO)
- **Optimization #2:** Compressed tool definitions for the 3dllm provider (priority 1)
- **Optimization #3:** Conditional nudges (priority 2)
- Provider capability flags for tool format selection (priority 3)

---

## Optimization #1: Send System Prompt Only Once (HIGH PRIORITY) - DONE

### Implemented in `AgentBridge.ts` lines 797-810:
```typescript
let messages: LLMMessage[] = [];
const hasExistingHistory = history && history.length > 0;
const isFreshConversation = forceFreshSession || (!hasExistingHistory && !this._sessionState);
if (isFreshConversation) {
  messages.push({ role: 'system', content: contextEnhancedPrompt });
}
```

## Optimization #2: Compressed Tool Definitions for 3dllm (TODO)

### Problem
Current tool descriptions in the system prompt are verbose, with duplicated JSON format instructions and long tips.

Token breakdown (3dllm provider):
- Rules + Constraints: ~500 tokens
- **Tool descriptions: >1,000 tokens** (dominates the prompt)
- Examples: ~150 tokens

Target: pressed tool definitions to ~300 tokens.

### Implementation steps:
1. In `ProviderPromptConfig.ts` `3'llm` section, replace the verbose `toolCallingFormat` with a minimal version.
2. Compress tool descriptions: one line per tool, no tips/important notes, collapse duplicate parameter formats.
3. Move the full tool descriptions to a separate reference (only sent on demand).

### Evaluation criteria:
- System prompt token count from ~1,600 to <800
- Tool call accuracy not regressed.
- No lost tool functionality

---

## Optimization #3: Conditional Nudges (TODO)

### Problem
Static rules are always included even when the model already complies (e.g., "Use forward slashes").

### Implementation steps:
1. Add a `nudgeTriggers` config section for each provider.
2. Track model behavior patterns (tool call errors, path style) in the agent loop.
3. Inject nudges only when the relevant pattern is detected in the previous iteration.

### Evaluation criteria:
- Nudges appear only after misbehavior, not every iteration.
- Token savings from conditional nudges: ~200-300 per iteration.
- No regression in completion rate.

---

## Next Steps
1.  Implement Optimization #2 (compressed tool definitions) in `ProviderPromptConfig.ts`.
2.  Implement Optimization #3 (conditional nudges) in `AgentBridge.ts`.
3.  Update this plan after each step completes.

_Created: 2026-08-31 _
_Last updated: 2026-09-02_
_Status: Optimization #1 done; #2 and #3 ready for implementation_
