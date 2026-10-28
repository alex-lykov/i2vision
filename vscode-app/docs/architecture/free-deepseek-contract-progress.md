# FreeDeepSeek Contract — Progress Tracker

Status: **IN PROGRESS** (2026-10-27) — all 6 client edits (C-a/C-b/C-c/C-e/C-f/C-g) applied, `tsc --noEmit` clean; proxy steps (P1–P3) remain external.

Plan: [`free-deepseek-contract-migration.md`](./free-deepseek-contract-migration.md)

---

## Step table

| Step | Where | Change | Status | Verify |
|---|---|---|---|---|
| **P1** | proxy `server.js` request parser | Normalize §1.1; accept `session_id` (precedence `session_id` → `user` → hash) | ⬜ pending (external) | curl old body (flags) vs new body (`options`) → identical downstream |
| **P2** | proxy emitter + non-stream path | `sources` top-level in non-stream JSON **and** terminal `done` chunk | ⬜ pending (external) | curl search on → assert `sources` array |
| **P3** | proxy auth path | Stale login → `401 {code:"session_expired"}`, never empty 200 | ⬜ pending (external) | expire cookie → 401 not 200 |
| **C-a** | `FreeDeepSeekProvider.ts` L203–210 | `body.options = { search, thinking, vision }` | ✅ done | unit + tsc |
| **C-b** | `FreeDeepSeekProvider.ts` L203–210 | `body.session_id` | ✅ done | unit + tsc |
| **C-c** | signature L477 · call L263 | `toResponse(…, sources)` + call site | ✅ done | tsc |
| **C-e** | after L437 | Empty-200 guard → typed `session_expired` | ✅ done | manual (expired cookie) |
| **C-f** | L245–255 | Parse `code` from `errorText` → `err.code` | ✅ done | manual (401) |
| **C-g** | L220–222 | Mirror alias fallback onto `search_enabled` (parity with L216) | ✅ done | unit |
| **E2E** | runtime | search + thinking → reasoning deltas, content deltas, terminal `sources` | ⬜ pending | manual |

Legend: ⬜ pending ·  in-progress · ✅ done · ⚠️ blocked

---

## Pre-flight facts (verified — do not re-derive)

- **File size:** `FreeDeepSeekProvider.ts` = 505 lines. All relevant spans read.
- **Logical model:** `FREE_DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash'` (L34). Alias derived by `resolveProxyAlias` (L79–93) and sent as `body.model` (L204).
- **Already implemented (do NOT redo):**
  - `sources` harvest in `streamResponse` — L391–401 (accepts `references`/`citations`, top-level or `choices[0]`, `url|link|href`, `snippet|text|content`).
  - `sources` on terminal chunk — L467–474.
  - 401 fail-fast — L307 `isTransient` excludes 401; L308–309 throws immediately.
  - `onActivity` search-card wrapper — L268–299 (consumes terminal chunk at L288–290; fallback at L294–296).
- **Test constraints:** `__tests__/FreeDeepSeekProvider.test.ts` L90–125 asserts the *alias in the body* for `search:true` / `search_enabled:true` / `search:false`. Do not touch `resolveProxyAlias`; these must stay green.
- **L217 guard is a no-op but load-bearing** (`thinkingEnabled` always boolean). Do not "fix".

---

## Verification commands

```bash
cd vscode-app
node ./node_modules/typescript/bin/tsc --noEmit -p ./
npm run compile
```

Test target:
```
vscode-app/src/providers/3dllm/__tests__/FreeDeepSeekProvider.test.ts
```

---

## Corrections log

| Date | Earlier claim | Verified reality |
|---|---|---|
| 2026-10-27 | "Fix flag asymmetry at L164–165" | L164–165 already symmetric. Real asymmetry is **L216 vs L220–222**. |
| 2026-10-27 | "Client edits = 3" | **6** (C-a…C-g). |
| 2026-10-27 | "sources-in-chunk + 401 fail-fast are edits" | Both **already implemented** → dropped from edit list. |
| 2026-10-27 | Request `model:"deepseek-chat"` | Real logical model is `deepseek-v4.1-flash` (L34); alias is derived. |
| 2026-10-27 | Plan §4 session cache contradicts `session-management.md` | No contradiction — proxy web-session cache is orthogonal to AgentBridge `SessionManager`. |
| 2026-10-27 | "~95% implemented" | Stream **response** contract is close; **request** contract, non-stream `sources`, and `err.code` are not. |

---

## Journal

- **2026-10-27** — Plan + progress docs created. No code changed yet. All 6 client anchors verified against source.
- **2026-10-27** — Cross-reference added to `session-management.md` (NullSessionManager section) clarifying that the proxy web-session cache is orthogonal to the AgentBridge `SessionManager`; the DeepSeek ❌ row remains accurate.
