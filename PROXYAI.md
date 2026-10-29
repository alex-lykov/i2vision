# ProxyAI Instructions

Describe goals, conventions, risky areas, and review rules here.

---

## Agent Session Caching & Workspace Scoping

**Risky area.** The extension keeps three tiers of cache. Only Tier 1/2 are workspace-scoped, and only if `AgentTabManager` is rebuilt per workspace. Tier 3 (proxy sticky session) is keyed by `tabId` and is **not** workspace-scoped.

| Tier | Location | Scope | Workspace-safe? |
| :--- | :--- | :--- | :--- |
| 1. In-memory | `AgentTabManager.tabs`, `currentAgentBridge` (`SearchCache`, `ContextMeter`, `SessionManagerBridge._pendingMessages`) | process lifetime | ⚠️ only if `AgentTabManager` is recreated |
| 2. Disk | `{workspaceRoot}/.vision-ai/history/{tabId}.json` (`ConversationHistoryManager`) | per workspaceRoot | ⚠️ dir captured once in ctor; `load()` does **not** validate `saved.workspace` |
| 3. Proxy | `FreeDeepseekAPI` / `WebDeepSeek` sticky session, keyed by `agentId == tabId` | global | ❌ never scoped |

### Rules

1. `ConversationHistoryManager` captures `storageDir` from `workspaceRoot` **at construction**. Never reuse a manager instance across a workspace switch — recreate it.
2. `AgentTabManager.loadConversationData()` **must** reject a saved conversation whose `workspace`/`workspaceRoot` does not match the active workspace; otherwise `history`, `sessionState.visitedPaths`, `sessionState.searchCache`, `resolvedDomain`, `lastTokenUsage`, and `proxySession` leak across projects.
3. `searchCache` entries carry their own `workspaceRoot` (`AgentSessionState.searchCache[].workspaceRoot`). On restore, filter to the current workspace.
4. Tier 3 is the dangerous one: resuming a `tabId` in a different workspace will re-attach the LLM to the *other project's* server-side history via `syncSession(tabId)`. `tabId` must therefore encode the workspace (or the proxy session must be explicitly reset on workspace mismatch) before Tier 3 is reused.

### Review checklist for cache changes

- [ ] Does the change touch `loadConversationData`, `ConversationHistoryManager.load/save`, or `syncSession`?
- [ ] Is the active `workspaceRoot` compared against the value persisted in the conversation / sessionState / searchCache entry?
- [ ] On mismatch: drop Tier 1 `sessionState`, drop `searchCache` entries with foreign `workspaceRoot`, and **do not** reuse the proxy sticky session.
