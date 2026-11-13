---
id: T4
title: "Fix stale AGENTS.md context reload on new session"
type: fix
status: blocked         # pending | in-progress | blocked | done
priority: P2
progress: 95
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T4"
created: 2026-10-29
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

On a fresh chat session, the agent sometimes receives a **stale AGENTS.md / .i2vision/goal.md block** in its system prompt — so edits made to those files between sessions are invisible until the extension host is restarted. After this fix, every fresh session re-reads project context from disk before the prompt is built, and the cache is invalidated at exactly one ordered point (unconditionally, including `'Null'` session managers).

Root cause (evidence-backed): `ProjectContextProvider` (`src/providers/ProjectContextProvider.ts` L128‑133) is stateless, so the only cache is `AgentBridge._projectContextBlock` (L206). Its invalidation was broken three ways:
1. **Ordering** — `processStreaming` built the prompt before `executeAgentLoop` busted the cache, so the first turn of a new session always got the stale block.
2. **Gating** — the bust only ran under `forceFreshSession && sessionManager.name !== 'Null'`, and only after a successful `await resetSession()`; it was skipped for `'Null'` managers and skipped if `resetSession` threw.
3. **Missing path** — the `isFreshConversation` branch reset the proxy session but never cleared `_projectContextBlock`; and `process()` called `executeAgentLoop` without a `forceFreshSession` argument at all.

## Plan

- [x] `processStreaming`: clear `_projectContextBlock` / `_fileReadCache` / `_searchCache` BEFORE `buildSystemPrompt` when `forceFreshSession` is set (`@task:T4`).
- [x] `process()`: clear the same caches before `buildSystemPrompt` (it always starts a new run) (`@task:T4`).
- [x] `executeAgentLoop` `isFreshConversation` branch: clear `_projectContextBlock` / `_fileReadCache` / `_searchCache` unconditionally, BEFORE `await sessionManager.resetSession(...)` (`@task:T4`).
- [x] Remove the post-await bust inside the `forceFreshSession` block so there is one ordered invalidation point.
- [x] Tag each site with `// @task:T4`.
- [x] Verify `npm run compile` is green.
- [ ] (follow-up) Document cache-invalidation invariant in AGENTS.md if not already covered.

## Log

### [2026-11-13] — Parked as `blocked` (waiting on human verification)
- No code work remains: the cache-invalidation fix is in place and
  `npm run compile` was green on 2026-10-29. The only open item is the manual
  extension-host check, which cannot be performed from the agent side.
- `status: in-progress` → `blocked` so the backlog reflects reality: this is not
  active work, it is waiting on a person.
- Follow-ups recorded for whoever closes it:
  1. run the fresh-session check **twice** — once with a real session manager and
     once with the `'Null'` session manager (root cause #2);
  2. the `docs:` frontmatter still holds the template placeholder
     `README.md#section-anchor` — replace it with the real heading anchor (or drop
     the entry) before `sync:check` at close;
  3. decide whether the plan item `(follow-up) Document cache-invalidation
     invariant in AGENTS.md` is in scope or should become its own task.
- To unblock: confirm in a real extension host, tick the DoD boxes, close.

### [2026-10-29] — Code complete, awaiting real-environment verification
- code changes are in place and `npm run compile` is green; DoD items are intentionally deferred until the fix is confirmed in a real extension host.
- remaining verification: a fresh chat session must pick up edited `AGENTS.md` / `.i2vision/goal.md` without an extension-host restart (repeat with a `'Null'` session manager to cover root cause #2).
- DoD boxes stay unchecked and the file stays in `tasks/` until that manual check passes.

### [2026-10-29] — Started
- created task file via `npm run task:new`
- diagnosis: cache invalidation was broken by ordering, gating and a missing code path

### [2026-10-29] — Implemented
- `src/agent/AgentBridge.ts`:
  - added pre-prompt cache invalidation in `processStreaming` (guarded by `forceFreshSession`) — `@task:T4`
  - added pre-prompt cache invalidation in `process()` (always fresh run) — `@task:T4`
  - moved cache invalidation into the `isFreshConversation` branch, before `await resetSession(...)`, unconditional w.r.t. `'Null'` — `@task:T4`
  - deleted the post-await bust in the `forceFreshSession` block
- `cd vscode-app && npm run compile` → green (tsc + copy-resources OK) ...

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T4` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T4)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
