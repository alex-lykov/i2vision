# FreeDeepSeek Contract — Progress Tracker

Status: **IN PROGRESS** (2026-11-15) — client edits C-a…C-j applied (**C-j done**: the live SSE parser forwards `sources`; `AgentBridge` collects them per turn, attaches them to the `done` chunk, and `AgentTabManager` renders the synthetic `web_search` card). Proxy steps (P1–P3) remain external. Live webview = `agent-tab.html`.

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
| **C-h** | `resources/webview.js` L493–516, L615 | Dedicated `.search-card` renderer (splits `web_search` out of generic tool cards) | ✅ done | manual |
| **C-i** | `resources/webview-styles.js` L48–71 | `.search-card` / `.search-section` CSS | ✅ done | manual (inert for agent-tab view — see C-j) |
| **C-j** | `src/cliIntegration.ts` `parseSSEStream` | `sources`/`references`/`citations` (top-level or per-choice) normalized by `normalizeSearchSources()` and yielded on the chunk; `LLMChunk`/`LLMResponse` carry `sources`; `AgentBridge` collects them per turn and puts them on the `done` chunk; `AgentTabManager` renders the synthetic `web_search` card once per turn (`_syntheticSearchCardSent`) | ✅ done | tsc + `src/agent/__tests__/serverSideSearch.test.ts` |
| **E2E** | runtime | search + thinking → reasoning deltas, content deltas, terminal `sources` | ⚠️ blocked on **P2** only | live UI `agent-tab.html` renders the search card from `tool_start`/`tool_complete`; real citations now only need the proxy to emit `sources` (P2) |

Legend: ⬜ pending ·  in-progress · ✅ done · ⚠️ blocked

---

## Pre-flight facts (verified — do not re-derive)

- **File size:** `FreeDeepSeekProvider.ts` = 505 lines. All relevant spans read.
- **Logical model:** `FREE_DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash'` is a UI/caller name only. It is **never sent**: the proxy answers `400 invalid_model` for it. The wire model is `FREE_DEEPSEEK_WIRE_MODEL = 'deepseek-chat'` (Flash family) or `FREE_DEEPSEEK_EXPERT_WIRE_MODEL = 'deepseek-v4-pro'` (Expert tier), chosen by `resolveProxyAlias(model, mode)`; thinking / search never change it.
- **Already implemented (do NOT redo):**
  - `sources` harvest in `streamResponse` — L391–401 (accepts `references`/`citations`, top-level or `choices[0]`, `url|link|href`, `snippet|text|content`).
  - `sources` on terminal chunk — L467–474.
  - 401 fail-fast — L307 `isTransient` excludes 401; L308–309 throws immediately.
  - `onActivity` search-card wrapper — L268–299 (consumes terminal chunk at L288–290; fallback at L294–296).
- **Test constraints:** `__tests__/FreeDeepSeekProvider.test.ts` pins the wire contract: the sent `model` is always one of the proxy's served ids (Flash base id or Expert id), thinking / search never change it, and each toggle reaches the body.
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
| 2026-10-28 | "Search card invisible = external P2 only" | **Wrong.** `resources/webview.js::renderResponseCard` had **no** dedicated search card — only generic `.tool-call-card`. Added **C-h** (renderer L493–516, injection L615) + **C-i** (styles L48–71). Card renders when `web_search` with `sources` reaches `response.toolCards`; real citations still need external **P2**. |
| 2026-10-28 | "C-h/C-i in `webview.js` fixed the card" | **Wrong file for the runtime view.** Live agent-tab webview is `resources/agent-tab.html` (inline script); it already special-cases `web_search` in `appendToolCard` L1089–1097 / `updateToolCard` L1124–1148. `webview.js` edits are inert here. |
| 2026-10-28 | "Card invisible = external P2 only" (again) | **Also wrong.** Live SSE path is `cliIntegration.ts` (log `[SSE-DIAG]` lives only there); its yield L663–673 omits `sources` → `chunk.sources` in `AgentTabManager` is always `undefined` → producer guard L451 never fires. Client fix **C-j** is required regardless of P2. |
| 2026-11-17 | "`deepseek-v4.1-flash` is the id the proxy serves" (T14) | **Wrong.** Live `GET /v1/models` lists `deepseek-chat`, `deepseek-v3`, `deepseek-default`, `deepseek-reasoner`, `deepseek-r1`, `*-search`, `deepseek-expert`, `deepseek-v4-pro` only; a request naming the logical id answers `400 invalid_model`. Wire model is now a served id (T15). |

---

## Journal

- **2026-11-17** — **Wire contract corrected (T15).** T14's "real id" claim was wrong: the proxy's live `GET /v1/models` and `POST /v1/chat/completions` were probed directly and `deepseek-v4.1-flash` answers `400 invalid_model` on every turn. The wire model is now a served base id — `deepseek-chat` for the Flash family, `deepseek-v4-pro` for the Expert tier (`mode: flash | expert`) — while `thinking` / `search` / `vision` stay request options (+ mirrored `*_enabled` and the `options` block). The profile's picker lists only served ids and migrates the retired logical name on load; the retired names still route to this provider, never to the official API. A live `CLI.callLLM` probe now gets past model validation and stops at the proxy's own `500` DeepSeek Web-auth error (`PoW … Auth may be expired … npm run auth`) — an external condition, not a client bug.
- **2026-11-17** — **Regression fixed (T14).** The provider had drifted back to the 3dllm alias scheme: `body.model` carried `deepseek-chat` / `deepseek-reasoner` / `*-search` and the option flags were no longer derived from the toggles. The option flags were restored with `thinking` / `search` / `vision` (+ mirrored `*_enabled` and the `options` block) as request options; a legacy alias only seeds the presets. *(Superseded by T15: the id pick is not the logical name.)*
- **2026-10-27** — Plan + progress docs created. No code changed yet. All 6 client anchors verified against source.
- **2026-10-27** — Cross-reference added to `session-management.md` (NullSessionManager section) clarifying that the proxy web-session cache is orthogonal to the AgentBridge `SessionManager`; the DeepSeek ❌ row remains accurate.
- **2026-11-15** — **C-j implemented.** `parseSSEStream` normalizes and yields `sources`; the non-streaming path carries them too. `AgentBridge` keeps them in a per-turn `searchSources` and attaches them to every success `done` chunk; `AgentTabManager` emits the synthetic `web_search` card during streaming and skips the `done` fallback when it already did. Separately, `web_search` is no longer offered for providers whose profile lacks server-side search (`AgentBridge.isToolUsable()`), which removes the no-op tool loop observed on the official DeepSeek provider. E2E now depends only on **P2**.
- **2026-10-28** — Re-analysis after runtime test. Verified: live webview = `agent-tab.html` (search-card renderer already present L1089/L1124); producer `AgentTabManager` case `done` (L451–456) and consumers `tool_start`/`tool_complete` (L726–733) match. Root cause of invisible card = `sources` never reaches `AgentTabManager`: the live SSE parser in `cliIntegration.ts` (L663–673) yields no `sources`. Added **C-j**; E2E remains gated on C-j + P2.
