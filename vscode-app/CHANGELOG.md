# Changelog

## [Unreleased]

### Added
- **(T6) Live "Agent Tasks" window.** The agent tab now has an **Agent Tasks** panel (opened from the tasks button, title `Agent Tasks (T)`) that lists every execution in the current session with a coloured status badge (pending / running / completed / failed / cancelled), the tool currently running, a progress percentage, and started/updated times. The panel has a text filter, All/Active status toggles, a Refresh button, a Clear-completed action, and per-task Focus / Cancel / Retry tools. The list is fed by a new in-memory registry in `AgentTabManager` (`registerTask` / `updateTask`) that is wired into `processUserInput`: a task is registered when a request starts (`running`), updated as each tool call begins (`Running <tool>`, progress 50%), and closed as `completed`, `failed` or `cancelled` at the matching lifecycle exit. Every transition pushes a `tasks_list` message to the webview via `sendTasksToWebview()`, so the panel updates live.

### Fixed
- **Malformed `{"name":"X":{...}}` tool call ended the turn silently.** When the model emitted a near-miss tool-call shape in the text channel — `{"name":"search_files":{"pattern":"…","path":"…"}}`, i.e. the parameter object placed directly under the tool name instead of under an `"arguments"` key — the text-channel parser found no `"arguments"` object, produced zero tool calls, and `processStreaming` finished the turn as a plain `TEXT_ONLY` response (`turn-end … tools=0`). `AgentBridge.parseToolCallsFromText` now runs `repairNameColonBraceShape()` before the brace-balancing pass, rewriting the malformed shape to the canonical `{"name":"X","arguments":{...}}` so the intended call is extracted and executed instead of the turn ending. Logs `[TOOL-CALL-REPAIR] name:brace shape normalised to name+arguments` when the rewrite fires.
- **(T5) Blank SVG icons in agent output cards.** Inline SVGs from `src/webview/components/AgentIcons.ts` rendered as empty outlines in the webview — most visibly the copy button in the card header, and the tool-call / thinking / diff section headers — while surrounding text and emoji rendered normally. Three concrete causes were addressed in one change: (1) `resources/agent-tab.html` had a single `svg` selector, `.copy-card-button svg{… fill:currentColor …}`, and because a CSS declaration outranks the `fill="none"` presentation attribute, every stroke-only icon inside that button was forced to `fill:currentColor` and painted blank — the new `svg.agent-icon` rule pins `fill:none; stroke:currentColor; width:14px; height:14px` for every icon and a child-selector pass (`path, circle, line, polyline, polygon, rect`) keeps the outline semantics regardless of the parent; `fill:currentColor` was dropped from `.copy-card-button svg`. (2) every icon string now carries an explicit `xmlns="http://www.w3.org/2000/svg"` so re-serialisation paths (`cloneNode`, `insertAdjacentHTML`, the scroll-button rebuild) can no longer create a non-namespaced element that renders nothing. (3) `AgentOutputCard.getSectionIcon()` mixed platform-dependent emoji (`✏️`, `❌`) with SVG in the same slot — `apply` and `error` now return SVG icons (`ICONS.apply` was added), and the default branch no longer inserts a literal bullet. Copy button, tool-call summary, thinking summary, diff header, status chips and expand toggle all use the same `class="agent-icon"` markup and render identically in light and dark themes.
- **(T1) `sync-check` resolved the tracker root to a subproject instead of the repository root.** When `npm run sync:check` was invoked from `vscode-app/`, `nearestRoot()` walked up from `cwd` and returned the first ancestor containing either `tasks/` or `.git` — but it checked `tasks/` first. A stray `vscode-app/tasks/` folder therefore silently redefined the tracker root to the subproject, so real `@task:` tags in the repo were invisible and `@doc:` anchors resolved against the wrong base. The resolver now does two passes: `.git` (the authoritative repo root) wins, `tasks/` is only a fallback for non-git projects. Two follow-on false positives were also fixed in the same change: `readFiles()` now scans code files only (`.ts/.tsx/.js/.jsx`) because markdown legitimately documents `@task:T4` / `@doc:FILE#anchor` as examples, and the checker's own `__filename` is excluded so its header docstring does not self-flag. Verified by `node vscode-app/scripts/sync-check.js` resolving `root=D:\proj\AI\i2-vision` from both `vscode-app/` and the repo root.
- **Agent ignored an explicit `FINAL ANSWER:` and kept looping.** The turn-exit gate in `AgentBridge` required `hasDoneWork` (>=2 tool calls) before accepting a completion response, so a correct `FINAL ANSWER:` emitted after a single `read_file` was rejected and re-emitted twice more (a 30 s turn that should have ended at iteration 3). An explicit `FINAL ANSWER[:.]` marker now bypasses the tool-call threshold; weaker completion markers (`## Summary`, `I have updated...`, etc.) still require 2+ tool calls to avoid premature exits.
- **`HARD STOP` log lines did not stop the agent.** Three guards claimed to terminate the turn but only logged/reset counters and kept looping:
  - `HARD STOP: 5 consecutive tool errors` reset `_consecutiveToolErrors` and `continue`d, so the 11:15:15 runaway ran 30+ more iterations. It now dispatches `MAX_ITERATIONS`, yields `done`, and returns.
  - The global text-only hard stop `continue`d instead of returning; it now terminates.
  - `ctx.consecutiveTextOnly` was never incremented in states without a `TEXT_ONLY` transition. `BELIEF_REVISION` defines none, so the counter stayed `0` forever (logged `consecutiveTextOnly: 0` on three consecutive iterations) and the backstop could never fire. The default text-only branch now increments the streak and force-ends the turn at `MAX_CONSECUTIVE_TEXT_ONLY`.
- **Reasoning disappeared after the first agent iteration.** `AgentBridge` incremented `_consecutiveToolCallsWithoutResponse` on every tool-only LLM response; once it reached 3, `useStreaming` was latched to `false` for the remainder of the turn. Reasoning arrives on the streaming channel (`chunk.reasoning`), so the latch silently suppressed all reasoning after iteration 3. The counter is now reset to 0 whenever the provider returns a working `AsyncGenerator`, so a streaming-capable provider is never downgraded mid-turn. The counter still protects genuinely non-streaming providers.
- **(T6) Agent Tasks panel was always empty.** The modal shell, toolbar and renderer existed but nothing populated the `agentTasks` registry, so the window always showed "No active agent tasks." The registry now has a producer (`registerTask` / `updateTask` in `AgentTabManager`) called from `processUserInput`, and `sendTasksToWebview()` is invoked on every state change. Cancelling via the task card's Cancel tool marks the entry `cancelled` and stops the running agent.
- **Duplicate reasoning cards in the webview.** `appendReasoningCard` in `resources/agent-tab.html` was create-only: every `reasoning` message built a new `div.reasoning-card`. It now coalesces into a single open card via a `reasoningElement` singleton (mirroring `streamingElement` for text), keeping raw text in `dataset.rawText` and tolerating delta, cumulative-prefix, and cumulative-suffix wire shapes. `finalizeReasoning()` is called at every turn boundary (`user_message`, `assistant_response`, `error`, `stopped`, `processing_done`, `clear_conversation`) and `appendToolCard` nulls `reasoningElement` so reasoning that resumes after a tool call starts a fresh card.

## [1.0.0] - 2024

### Added
- Agent-based AI assistance with configurable agents
- Real-time streaming progress updates
- Tool calling: read_file, write_file, list_directory, search_files, run_command, get_file_context
- Smart loop detection with nudge strategy
- Plan detection to force tool execution
- Blocked commands for long-running servers
- Workspace-aware path resolution
- Extension isolation (workspaceRoot ≠ extensionRoot)

### Changed
- Removed `tool_calls` from assistant messages (Ollama compatibility)
- Added `tool_call_id` linking for proper tool result association
- Simplified error messages and removed temporary comments
- Improved documentation structure

### Fixed
- Ollama 400 errors from incompatible message format
- Infinite tool call loops
- Plan-only responses without execution
- Directory not found handling
- Empty result formatting
