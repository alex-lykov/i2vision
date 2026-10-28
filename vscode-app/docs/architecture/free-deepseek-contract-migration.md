# FreeDeepSeek Proxy Contract — Migration Plan

Status: **PLANNED** (2026-10-27) — client-side edits pending; proxy-side steps tracked as external.

Related: [`web-search-card.md`](../web-search-card.md) · [`session-management.md`](./session-management.md) · [`provider-architecture.md`](./provider-architecture.md)

---

## 0. Scope & non-goals

**In scope**
- The wire contract between `vscode-app` and the FreeDeepSeek chrome-extension proxy (`{proxy}/v1/chat/completions`).
- The **6 client edits** in `vscode-app/src/providers/3dllm/FreeDeepSeekProvider.ts` (505 lines).

**Out of scope / non-goals**
- **The proxy itself is not in this workspace.** It lives in `d:\dev\AI\FreeDeepseekAPI\`. Steps 1–3 below are *external* edits; they are specified here but cannot be applied from this repo.
- **`ThreeDLlmProvider.ts` must not change.** It keeps its own 11-alias flow; it independently contains the same `?? thinking_enabled` / `?? search_enabled` pattern (L73–74) and is deliberately untouched.
- **The `SessionManager` interface is not redefined.** The proxy web-session cache (§3) is orthogonal to AgentBridge session management. See `session-management.md` — DeepSeek remains `NullSessionManager` at the AgentBridge layer.
- Alias deprecation (§7 Phase D) is out of scope for this migration.

---

## 1. Wire contract

### 1.1 Request → `POST {proxy}/v1/chat/completions`

```jsonc
{
  "model": "deepseek-v4.1-flash",   // logical model (FREE_DEEPSEEK_REAL_MODEL, L34)
  "options": {                       // NEW — explicit capability flags
    "search": true,
    "thinking": true,
    "vision": false
  },
  "messages": [ { "role": "user", "content": "…" } ],
  "stream": true,
  "temperature": 0.2, "top_p": 0.95, "max_tokens": 4096,
  "tools": [ /* optional */ ],

  // --- legacy compatibility (still sent today) ---
  "model": "deepseek-chat-search",  // alias is what is sent TODAY (L204)
  "thinking_enabled": true,          // L216–218, with alias fallback
  "search_enabled": true,            // L220–222, NO alias fallback (see §4g)

  // --- new for session cache ---
  "session_id": "conv-<hash>"        // optional; proxy derives if absent
}
```

> **Correction vs. the original design draft:** the draft showed `"model": "deepseek-chat"` as the *new* real base id. That is wrong for this client. `FREE_DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash'` (L34). The client exposes **one logical model** and derives an **alias** from the option toggles (`resolveProxyAlias`, L79–93). The alias is what is transmitted today (L204). `options` is additive; the alias remains the fallback path.

**Normalization rule (proxy side):**
```
thinking  = options.thinking ?? thinking_enabled ?? aliasHasReasoner(model)
search    = options.search   ?? search_enabled   ?? aliasHasSearch(model)
vision    = options.vision   ?? false
baseModel = stripCapabilitySuffix(model)   // 'deepseek-reasoner-search' → 'deepseek-chat'
```
Aliases remain accepted **only as fallback**, matching `ALIAS_PRESETS` (L64–76).

**Alias mapping (already documented in `web-search-card.md` §2.1 — do not duplicate there, cross-link):**

| thinking | search | alias |
|---|---|---|
| false | false | `deepseek-chat` |
| true | false | `deepseek-reasoner` |
| false | true | `deepseek-chat-search` |
| true | true | `deepseek-reasoner-search` |

### 1.2 Response (non-stream)

```jsonc
{
  "choices": [{ "message": {
      "content": "…",
      "reasoning_content": "…"
  }}],
  "sources": [ { "title": "…", "url": "…", "snippet": "…" } ],
  "usage": { "prompt_tokens": 0, "completion_tokens": 0 }
}
```

Client reads `content` / `reasoning_content` / `usage` at L259–264, then calls `toResponse(text, alias, reasoning, json.usage)`. **`sources` is currently dropped on this path** — see §4c.

### 1.3 Response (stream, SSE)

```
data: {"choices":[{"delta":{"reasoning_content":"…"}}]}
data: {"choices":[{"delta":{"content":"…"}}]}
data: {"choices":[{"delta":{"content":""}}],"sources":[…],"done":true}
data: [DONE]
```

**Already implemented.** `streamResponse` harvests refs at L391–401 (accepts `references` / `citations`, top-level or `choices[0]`, plus `url|link|href`, `snippet|text|content`), and emits them on the terminal chunk at L467–474:
```ts
yield { done: true, toolCalls: …, tokenUsage: …, sources: sources.length > 0 ? sources : undefined };
```
The `onActivity` wrapper consumes exactly that at L288–290. The truthful no-citations fallback is L294–296.

---

## 2. Proxy internal components (external repo)

| Component | Responsibility |
|---|---|
| **Router** `POST /v1/chat/completions` | Parse body, normalize (§1.1), resolve session |
| **ModelResolver** | `baseModel + {thinking,search,vision}` → DeepSeek Web model + toggles |
| **SessionStore** | Web session cookie/token, chat page handle, recent turns |
| **Driver** | Drive the deepseek.com tab: select model, toggle search/thinking, send prompt |
| **NetworkTap / DOMTap** | Capture `reasoning_content`, `content`, `references` |
| **Translator** | Map DeepSeek Web payload → §1.2 / §1.3 |
| **Emitter** | Stream chunks; terminal `done` carrying `sources` |
| **AuthGuard** | Stale login → `401 {code:"session_expired"}`, never empty 200 |

---

## 3. Shared session cache (proxy-side only)

```ts
interface ProxySession {
  sessionId: string;        // request.session_id || sha1(messages.slice(0,-1))
  webSessionToken: string;
  tabId?: number;
  baseModel: string;
  lastActivityAt: number;
  turns: Array<{ role; content; reasoning?; sources? }>;
  ttlMs: number;
}
```

**Additive — the existing per-`user` map is untouched.** Verified in the external `server.js`: `sessions = new Map()` keyed by `user`, `SESSION_TTL_MS = 2h`, `MAX_MESSAGE_DEPTH = 100`, `MAX_HISTORY_LENGTH = 15`, `MAX_HISTORY_CHARS = 10000`. No 30-min idle LRU exists today.

**Key precedence:** `session_id` → `user` → `sha1(messages.slice(0,-1))`.
**Eviction:** keep 2h/100-msg for the legacy `user` path; 30-min idle sweep only for `session_id`-keyed entries. On evict/auth failure → drop token, mark expired.

> **Orthogonality note:** this cache is a *web-session* cache inside the proxy. It is **not** the AgentBridge `SessionManager`. `session-management.md` correctly classifies DeepSeek as `NullSessionManager` at the AgentBridge layer; that remains true.

**Why it matters:** `baseModel` is stored so toggles are re-applied only on change; the Driver reuses one page per session (no reload); the tap attaches once per session so the SSE pump is continuous.

---

## 4. Client edits — **6**, code-verified

File: `vscode-app/src/providers/3dllm/FreeDeepSeekProvider.ts`

| # | Edit | Anchor | Current state |
|---|---|---|---|
| **a** | Send `body.options = { search, thinking, vision }` | body object **L203–210** | ❌ absent |
| **b** | Send `body.session_id` | body object **L203–210** | ❌ absent |
| **c** | `toResponse(…, sources)` + call site | signature **L477**, call **L263** | ❌ absent (`(text, model, reasoning, usage)`) |
| **e** | Empty-200 guard: nothing streamed AND nothing buffered → typed `session_expired` | after **L437** | ❌ absent |
| **f** | Parse `code` from `errorText` → `err.code` | **L245–255** | ❌ absent (only `err.status` set at L255) |
| **g** | Mirror the alias fallback onto `search_enabled` | **L220–222** vs **L216** | ❌ asymmetry |

### 4g — the real asymmetry

```ts
216: const thinkingEnabled = reqOpts.thinking ?? reqOpts.thinking_enabled ?? /reasoner|think/i.test(alias);
217: if (thinkingEnabled !== undefined) body.thinking_enabled = thinkingEnabled;
220: if (reqOpts.search !== undefined || reqOpts.search_enabled !== undefined) {
221:   body.search_enabled = reqOpts.search ?? reqOpts.search_enabled;
222: }
```
`thinking_enabled` has an **alias-derived fallback**; `search_enabled` has **none** and is only sent when the caller stamped it. Consequence: a `deepseek-chat-search` alias can be sent with **no** `search_enabled` field. Fix: mirror the `/search/i.test(alias)` fallback.

> The guard at L217 can never be false (`thinkingEnabled` is always boolean thanks to `?? regex.test()`). Harmless and **load-bearing** for the reasoner alias — do not "fix" it.

### Dropped from the original draft (already implemented)

| Claimed edit | Reality |
|---|---|
| Pass `sources` through terminal stream chunk | **Already done** — L391–401 harvest, L467–474 emit |
| 401 fail-fast / bypass retry | **Already done** — L307 `isTransient` excludes 401, L308–309 throws immediately |

Only the typed `err.code` half of the old item (f) survives.

---

## 5. Proxy steps (external repo `d:\dev\AI\FreeDeepseekAPI\`)

| Step | Where | Change | Verify |
|---|---|---|---|
| **1** | `server.js` request parser | Normalize per §1.1; accept `session_id` with key precedence | curl old body (flags) and new body (`options`) → identical downstream behaviour |
| **2** | `server.js` emitter + non-stream path | Emit `sources` top-level in non-stream JSON **and** on terminal `done` chunk | curl with search on → assert `sources` array present |
| **3** | `server.js` auth path | Stale login → `401 {code:"session_expired"}`, never empty 200 | expire cookie → assert 401, not 200 |

---

## 6. Verification

- **Client:** `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` then `npm run compile`.
- **Unit tests:** `vscode-app/src/providers/3dllm/__tests__/FreeDeepSeekProvider.test.ts` L90–125 asserts the **alias in the request body** (`deepseek-chat-search` / `deepseek-chat`) for `search:true`, `search_enabled:true`, `search:false`. Adding `options`/`session_id` must not disturb `resolveProxyAlias`; these three must stay green.
- **Proxy:** replay a captured DeepSeek Web SSE through the Translator → assert §1.2 / §1.3 schema; unit-test the normalization table (alias ↔ options equivalence).
- **E2E:** search + thinking → reasoning deltas, content deltas, terminal `sources` array (or the L294–296 truthful fallback).

---

## 7. Compatibility phases

- **Phase A (proxy):** accept alias+flags (today) *and* `model+options` (new); normalize. No client change required.
- **Phase B (proxy):** emit `sources` on terminal chunk + non-stream body; `session_id` support; AuthGuard 401.
- **Phase C (client):** the 6 edits in §4.
- **Phase D (later):** deprecate alias-only path once all clients send `options`.

---

## 8. Correction log

| # | Earlier claim | Verified reality |
|---|---|---|
| 1 | "Fix flag asymmetry at L164–165" | L164–165 is already symmetric. The real asymmetry is **L216 vs L220–222**. |
| 2 | "Client edits = 3" | **6** (§4). |
| 3 | "Client edits = 6 incl. sources-in-chunk + 401 fail-fast" | Both already implemented → **6** different edits. |
| 4 | Request `model:"deepseek-chat"` | Real model is `deepseek-v4.1-flash` (L34); alias is derived. |
| 5 | Plan §4 session cache contradicts `session-management.md` | No contradiction — proxy web-session cache is orthogonal to `SessionManager`. |
| 6 | "~95% implemented" | Response *stream* contract is close; the **request** contract, non-stream `sources`, and `err.code` are not. |
