# Tool-Call Pipeline & State Machine — Deep Analysis + Implementation Plan

> Status: **IN PROGRESS** — fixes tracked below.
> Scope: `vscode-app/src/agent/` tool dispatcher, validator, parser, state machine.

---

## 0. Evidence (historical — re-verified against current code)
- `list_directory({path, recursive})` succeeds.
- `search_files({pattern:"…"})` → **succeeds** in current `FileTools.ts` (handler does `args.pattern || args.query`; see FileTools.ts:210-217).
- Historical `INVALID_ARGS` on `search_files` was the **validator stripping `pattern` before dispatch**, not the tool rejecting a valid call.

**Conclusion (revised):** the tool layer accepts well-formed calls. The historical `INVALID_ARGS` symptom originates **upstream** in the validator/dispatcher (a parameter gets dropped before the handler runs). Re-verify after the sanitizer/validator layer is fixed. Do **not** cite the old evidence as proof the tool is broken.

---

## 1. Pipeline stages (reconstructed)

| # | Stage | Responsibility | Current state |
|---|---|---|---|
| 1 | Output Parser | Extract JSON block(s) from LLM text | Fragile, no balanced-brace scan |
| 2 | Sanitizer | Strip DSML/fences/prose | **Present at message layer** (strip XML/file_action) — verify coverage of tool-call payloads |
| 3 | Schema Validator | Enforce required args, types | **Over-strict — rejects valid calls** |
| 4 | Repair Service | Coerce, drop extras, split, reroute | **Missing** |
| 5 | Dispatcher | Route to tool impl | OK, inherits bad input |
| 6 | Tool Impl | read_file / apply_edits / run_terminal | Hard gates (50 KB, regex len) |
| 7 | Result Formatter | Truncate, line-number, cap | Silent truncation |
| 8 | State Machine | Phase, retries, snapshots | **No recovery phase, no failure classifier** |

---

## 2. Symptom → root-stage mapping

| Todo # | Symptom | Real stage | Root cause |
|---|---|---|---|
| 1 | stray DSML tags | 2 Sanitizer | No sanitizer before validation. |
| 2 | search_files INVALID_ARGS | 3 Validator | Tool accepts `pattern || query` (FileTools.ts:211); reject path is upstream validator. Re-verify after sanitizer. |
| 3 | apply_edits refuses >50 KB | 4 Repair | No transparent reroute to write_file. |
| 4 | read_file truncation | 3/7 defaults | Silent default offset/limit. |
| 5 | Windows quoting | 6 Tool impl | Shell wrapping double-escapes. |
| 6 | temp scripts wrong cwd | 6 Tool impl | Process cwd, not workspaceRoot. |
| 7 | MANY_RESULTS abort | 6 Tool impl | Cap is abort, not paginate. |
| 8 | force-write helper | 4 Repair | Duplicate of #3. |
| 9 | log raw payload | 1/2 | Belongs at parser. |
| 10 | retry policy | 8 State machine | No transient/deterministic classifier. |

---

## 3. Architectural findings

### A. Eight items collapse into two missing components
- **Tool-Call Repair Service** (stage 4): subsumes #1, #3, #4, #7, #8.
- **Recovery Phase + Failure Classifier** (stage 8): subsumes #10 and ends the retry loop.

### B. The "model emits bad calls" framing is partially false
Only #1 is genuinely model-facing. The rest are pipeline defects.

### C. Missing phases
Current: `REASONING → BELIEF_REVISION → ACTION`.
Required: add `RECOVERY` after failed tool calls, with structured repair affordances.

### D. Todo-list contradictions
- #2 (reject malformed) vs #7 (allow long patterns by splitting) — must be reconciled by stage 4.
- #3 and #8 are the same feature.
- #10 without a classifier worsens the loop.

---

## 4. Implementation plan (dependency-ordered)

### Layer 0 — Parser hygiene
- [ ] **T1** Sanitize DSML / fences / leading prose before validation.
- [ ] **T9** Log `(raw, sanitized, verdict, stage)` on every call, keyed by stage.

### Layer 1 — Validator
- [ ] **T2** Relax extra-key rules; coerce types; do not reject well-formed calls.

### Layer 2 — Repair Service (new module)
- [x] **T3** Auto-reroute `apply_edits` → `write_file` when target > 50 KB. — *done differently, see §6: fixed the root cause (line-ending tolerant matching) instead of rerouting.*
- [ ] **T4** Drop default `limit`/`offset` on `read_file` unless explicitly requested.
- [ ] **T7** Split over-long patterns instead of aborting; paginate `search_files`.
- [x] **T8** Expose `force_write` helper as part of the repair service. — *done differently, see §6.*

### Layer 3 — Tool impl
- [ ] **T5** Wrap `run_terminal` in `cmd /c`, avoid nested quotes, cd to workspaceRoot.
- [ ] **T6** Absolute paths for temp scripts (`${workspaceRoot}/vscode-app/...`).

### Layer 4 — State machine
- [ ] **T10** Add failure classifier (transient vs deterministic) + Recovery phase + structured error envelope.
  - **T10.1 (done)** Misbehavior handler must NOT dispatch the triggering `TEXT_ONLY` event while in `ACTION`; `ACTION --TEXT_ONLY--> COMPLETE` is a terminal trap that silently drops the tool filter to `read_only` forever. Also reset `_consecutiveTextResponsesWithoutToolCalls` after a successful context rebuild, and keep the recovery nudge free of literal JSON examples (the model mirrors them back as text → re-detected as misbehavior).

---

## 5. Instrumentation to confirm before/after fixes
1. Per-call log: `(raw payload, sanitized payload, validator verdict, stage index)`.
2. Counter per failure code × tool; promote "same edit retried N times" to first-class metric.
3. Tag every `read_file` result `truncated: default | explicit`.
4. Replay failing `search_files "DSML"` against validator in isolation.

---

## 6. Progress log
- **2026-10-16** — Deep analysis complete; plan committed to this file.
- Pending: implement T1–T10.
- **2026-10-17** — Temporary "read-only tools only" unblock (see §7). All T1–T10 still pending.
- **2026-10-17** — **T3/T8 done.** Root cause was NOT file size: `countOccurrences`/`replace` in `ApplyEditsTool.ts` were raw `indexOf`/`String.replace`, so LF searches never matched CRLF files → `NOT_FOUND` → `EditTools.ts` rewrote that into the bogus "struggled with this large file" message. Added `findTolerantMatches()` (line-ending + trailing-whitespace tolerant, span-based) and `adaptNewlines()`; matcher falls back to tolerant span only when exactly 1 match. `EditTools.ts` large-file branch now reports the real `failureMessages` instead of blaming size. Verified: LF search into CRLF content applies and preserves `\r\n`. Still open: T1, T2, T4–T7, T9, T10.

---

## 7. TEMPORARY WORKAROUNDS (revert before full fix)

These edits unblock the action tools (`apply_edits`, `write_file`, `run_terminal`)
in `REASONING`/`PLANNING`/`PLAN`. They are **not** part of the real fix and must
be reverted once §4 Layers 2–4 land.

| # | File / line | Change | Why it is temporary |
|---|---|---|---|
| 1 | `AgentBridge.ts` `getToolFilterForState()` L742‑745 | `REASONING`/`PLANNING`/`PLAN` → `undefined` (was `'read_only'`) | **Root cause of the block.** The real fix is a proper `RECOVERY` phase (§3C) plus a filter that widens instead of narrows. |
| 2 | `AgentBridge.ts` L2493 (loop escalation) | `_forceActionMode = false` (was `true`) | Loop detection should terminate via `LOOP_DETECTED`, not poison the tool list. |
| 3 | `AgentBridge.ts` L2535 (over-exploration) | assignment commented out | Same latch problem; over-exploration should nudge, not hard-lock tools. |
| 4 | `AgentBridge.ts` L2622 (hard stop) | assignment commented out | Same latch problem. |
| 5 | `AgentBridge.ToolPipeline.ts` L109‑110 | hard `{error}` → soft `result` string | The `if (this.host._forceActionMode)` gate at L105 still refuses the tool; this only removes the misleading error text. Real fix = Layer 1 validator + Layer 2 repair service. |
| 6 | `AgentBridge.ts` L2567‑2568 | thresholds `30/15`→`200/100`, `5/3`→`50/25` | Makes stall detection unreachable — masks the missing `RECOVERY` phase. |
| 7 | `AgentBridge.ts` L2583 | `if (currentIterationToolCalls.length > 0)` (was `currentCallHasMutation`) | **Breaks the stall counter**: `_consecutiveExplorations` resets on any tool call, including pure exploration. Must revert. |

**Consequence for §2 and §3A:** those sections assume the stall counter and
`_forceActionMode` latch still function. While items 5–7 are in place they do
not, so the gap analysis temporarily describes a different system.

**Verified compiled artifact** (`out/agent/AgentBridge.js`) contains the
`return undefined` change and zero live `_forceActionMode = true` sites.

**Compile note:** `cd vscode-app && npm run compile` failed in one shell
(`PACKAGE_MANAGER_FAILED`); the local compiler emitted correctly via
`node ./vscode-app/node_modules/typescript/bin/tsc -p ./vscode-app`.

---

## 8. Live session evidence (2026-10-18)

Task: "find TOOL_CALL_ANALYSIS.md and analyse the progress" — a trivial read task
that consumed **6 tool calls, 34.6s, and 6 re-reads of the same file**.

### Confirmed symptoms (matches §2 mapping)
| Obs | Log line | Root stage | Maps to |
|---|---|---|---|
| **Premature `COMPLETE`** after only 2 tool calls (search_files + read_file) | `BELIEF_REVISION → COMPLETE` then all later turns `state=COMPLETE` | 8 State machine | new gap (see below) |
| **Silent read_file truncation** — file is 8122 chars, but each result is trimmed to **2000 chars** before history | `Tool result compressed: 8932 → 8042 (truncate)` + `Tool result added to history: read_file → 2000 chars` | 3/7 defaults | **#4** |
| **Same file re-read 6×** — every turn `[CACHE HIT] ...TOOL_CALL_ANALYSIS.md (8122 chars)` | 5 consecutive cache hits | 7 Result formatter → 4 Repair | **#4** (truncation causes loop) |
| **Stall detector unreachable** — exploration count reached 6 but `limit=200`, every turn `Skipping auto-nudge` | `Consecutive exploration #6 (task=explore, limit=200)` | 8 (workaround #6) | §7.6 |
| **Filter widened then clamped** — `toolFilter=all` in REASONING/BELIEF_REVISION, `read_only (12/21)` at COMPLETE | `getTools() ... toolFilter=all` vs `toolFilter=read_only` | 8 (workaround #1) | §7.1 |
| **Rate limiter adds ~3s/turn** — 5× ~2980ms waits; avg latency 17.2s | `LLM rate limit: waiting 2980ms` | — | latency |
| **Model gives up** — final turn emits text (3076 chars, 0 tool calls) from partial content | `Completed in 5296ms | text: 3076 chars | tool_calls: 0` | 8 | **#10** |

### New finding — premature COMPLETE transition
After `search_files` + one `read_file`, the machine jumped `BELIEF_REVISION → COMPLETE`
even though the task ("analyse the progress") was clearly unfinished. Once in
`COMPLETE`, only the 12 read-only tools are offered and every subsequent turn stays
`COMPLETE` — the agent can never return to `REASONING`/`ACTION`. This is the concrete
mechanism behind the observed explore-forever loop: truncation forces re-reads, and
the premature COMPLETE both hides that fact and locks the tool set.

### Implication for priority
1. **T4 (read_file default truncation) is the highest-impact fix** — it is the *direct*
   trigger of the re-read loop, independently of any repair service.
2. A **premature-COMPLETE guard** belongs with T10: `COMPLETE` must require a final
   answer *after* the latest tool result, not merely "some tool calls succeeded".
3. Reverting §7 workarounds (#1, #6) is confirmed necessary — the live run shows the
   filter widening and the `limit=200` threshold both silently masking the loop.
