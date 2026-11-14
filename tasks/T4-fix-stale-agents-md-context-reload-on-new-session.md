---
id: T4
title: "Fix stale AGENTS.md context reload on new session"
type: fix
status: blocked         # pending | in-progress | blocked | done
priority: P2
progress: 95
docs:
  - README.md#agentsmd
  - README.md#project-context-freshness
tags:
  - "@anchor:project-context-invalidation"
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

- [x] `processStreaming`: clear `_projectContextBlock` / `_fileReadCache` / `_searchCache` BEFORE `buildSystemPrompt` when `forceFreshSession` is set (`@anchor:project-context-invalidation`).
- [x] `process()`: clear the same caches before `buildSystemPrompt` (it always starts a new run) (`@anchor:project-context-invalidation`).
- [x] `executeAgentLoop` `isFreshConversation` branch: clear `_projectContextBlock` / `_fileReadCache` / `_searchCache` unconditionally, BEFORE `await sessionManager.resetSession(...)` (`@anchor:project-context-invalidation`).
- [x] Remove the post-await bust inside the `forceFreshSession` block so no session start busts the cache after `buildSystemPrompt`.
- [x] Tag each site with `// @anchor:project-context-invalidation`.
- [x] Verify `npm run compile` is green.
- [x] Document the cache-invalidation invariant in README `## AGENTS.md` → `### Project-context freshness` (`vscode-app/README.md:154`), same commit as this change. Not promoted to a separate task: the invariant is the whole point of T4 and belongs where users look for AGENTS.md behaviour.

## Log

### [2026-11-14] — Close-time bookkeeping done; still `blocked` on the host check
- `@task:T4` tags in `src` were converted to
  `@anchor:project-context-invalidation` (`AgentBridge.ts:857`, `:910`, `:1025`)
  so the task can be closed without the "already done" violation. The same
  mentions in this file (Plan, Log) were converted too.
- `docs:` placeholder `changelog.md#unreleased` replaced with the real heading
  anchor `README.md#project-context-freshness`; `README.md#agentsmd` kept.
- Documented the invariant: `vscode-app/README.md` →
  `### Project-context freshness` cites the three session-start sites and the
  mid-session file watcher (`AgentBridge.ts:3138-3152`). The follow-up plan item
  is now closed as in-scope.
- Added a checkable `## Acceptance criteria` section. The two criteria that
  need a real extension host are intentionally left unchecked — this task is
  not closeable from the agent side.
- Close path proven in a throwaway `--root` fixture: with the two host boxes
  unchecked the gate fails (`T4-...md:101` and `:102 - acceptance criterion not
  checked`); with them ticked and `status: done` + `commits:` set it exits 0.
- `node vscode-app/scripts/sync-check.js` → `sync:check ok` (from both
  `vscode-app/` and the repo root); `npx tsc --noEmit` → 0; `t7-gate-proof.js` →
  `PROOF OK`.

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
  - added pre-prompt cache invalidation in `processStreaming` (guarded by `forceFreshSession`) — `@anchor:project-context-invalidation`
  - added pre-prompt cache invalidation in `process()` (always fresh run) — `@anchor:project-context-invalidation`
  - moved cache invalidation into the `isFreshConversation` branch, before `await resetSession(...)`, unconditional w.r.t. `'Null'` — `@anchor:project-context-invalidation`
  - deleted the post-await bust in the `forceFreshSession` block
- `cd vscode-app && npm run compile` → green (tsc + copy-resources OK) ...

## Acceptance criteria

Code-level (verified now):

- [x] `process()` clears `_projectContextBlock`, `_fileReadCache` and `_searchCache` before building the system prompt — evidence: `AgentBridge.ts:857-862`, cleared before `buildSystemPrompt` at `AgentBridge.ts:863`.
- [x] `processStreaming()` clears the same three caches before `buildSystemPrompt` when `forceFreshSession` is set — evidence: `AgentBridge.ts:910-917`.
- [x] The `isFreshConversation` branch clears them unconditionally (no `'Null'` gate, no dependence on `resetSession` succeeding) and does so before `await sessionManager.resetSession(...)` — evidence: `AgentBridge.ts:1025-1035`.
- [x] No post-await cache bust remains inside the `forceFreshSession` block, so the session-start paths do not bust the cache after the prompt is built — evidence: `findstr /N /C:"this._projectContextBlock = undefined" vscode-app\src\agent\AgentBridge.ts` returns exactly four sites: `:860` (`process()`), `:914` (`processStreaming()` fresh session), `:1029` (`isFreshConversation`), and `:3145` (the `registerProjectContextWatcher` change/create/delete handler at `AgentBridge.ts:3138-3152`, an independent mid-session invalidation, not a post-prompt bust).
- [x] `@task:T4` no longer appears in `src` (converted to `@anchor:project-context-invalidation`) — evidence: `findstr /S /N "@task:T4" vscode-app\src` returns no matches.
- [x] TypeScript build is green — evidence: `npx tsc --noEmit` in `vscode-app` exits 0; `node vscode-app/scripts/sync-check.js` prints `sync:check ok`.
- [x] The invariant is documented where AGENTS.md behaviour is explained — evidence: `README.md#project-context-freshness` (`vscode-app/README.md:154`).

Manual, in a real extension host (agent cannot perform):

- [ ] Fresh chat session picks up an edited `AGENTS.md` / `.i2vision/goal.md` without restarting the extension host.
- [ ] The same fresh-session check passes when the session manager is `'Null'` (root cause #2).

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green — `npx tsc --noEmit` exits 0
- [x] `@task:T4` removed from src — converted to `@anchor:project-context-invalidation`
- [x] `@doc:` anchors valid — `README.md#agentsmd`, `README.md#project-context-freshness` both resolve
- [x] README updated — `### Project-context freshness` at `vscode-app/README.md:154`
- [ ] changelog `(T4)` bullet added
- [x] sync:check passes — `sync:check ok`
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
