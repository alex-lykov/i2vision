# Project journal

Append-only history. Newest entries at the top. Never rewrite past entries
(use `git revert` if a record is wrong, don't edit it).

Format:

```
## YYYY-MM-DD — TNNN: short title
- Outcome: ...
- Key decision: ...
- Commit: <sha>
- Task: tasks/done/TNNN-slug.md
```

---

<!-- new entries below this line, newest first -->

## 2026-10-31 — T5: Fix blank SVG icons in agent tab
- Outcome: every inline agent SVG now renders as a visible outline icon in every container (copy button, section headers, status chips, expand toggles), colour driven deterministically by `currentColor`. Root causes fixed: `.copy-card-button svg{fill:currentColor}` overrode the `fill="none"` presentation attribute (removed); every icon string lacked `xmlns` (added via shared `NS` constant + `class="agent-icon"`); emoji fallbacks in `AgentOutputCard.getSectionIcon` replaced with `ICONS.apply` / `ICONS.error`. Follow-up polish: the 4 header buttons (New Chat / Settings / Agent Tasks / History) upgraded from solid-fill custom paths to a coherent Lucide-style outline family (viewBox 0 0 24 24, stroke 1.8, round caps/joins), with a higher-specificity `.btn-icon svg.agent-icon` stroke rule so the global `.btn-icon svg{fill:currentColor;stroke:none}` no longer force-fills them.
- Blocker fixed en route: a malformed `{"name":"X":{}}` tool-call shape (missing `"arguments"`) ended turns as TEXT_ONLY with 0 tools; repaired in `AgentBridge.parseToolCallsFromText` via `repairNameColonBraceShape()` (`@anchor:tool-call-repair`).
- Key decision: one deterministic `svg.agent-icon` CSS rule beats fighting per-container presentation attributes; icons carry `class="agent-icon"` + `xmlns` so they survive `cloneNode` / `insertAdjacentHTML` re-serialisation in the webview.
- Commit: d13f2e1
- Task: tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md

## 2026-10-29 — T2: task creation — triage gate and scripted ids
- Outcome: tasks are no longer hand-copied. `_inbox.md` captures candidates; `npm run task:new -- "title" --type ...` allocates `max(TNNN)+1` across `tasks/` + `tasks/done/` and scaffolds the file.
- Key decision: not every question is a task — promote only when it spans more than one turn **and** yields an artifact. Analysis work uses `type: spike`, whose DoD is a written `## Outcome` plus a link to where the decision landed durably; a spike whose answer lives only in its own file is not done.
- Commit: 45ac754
- Task: tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md

## 2026-10-29 — docs: task lifecycle & tag vocabulary
- Outcome: introduced `tasks/` tracker, code-tag vocabulary, and `sync:check`.
- Key decision: tasks-as-code + append-only journal; no external kanban required.
- Commit: 5389805
- Task: `tasks/README.md`
