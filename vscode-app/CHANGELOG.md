# Changelog

## [Unreleased]

### Fixed
- **(T1) `sync-check` resolved the tracker root to a subproject instead of the repository root.** When `npm run sync:check` was invoked from `vscode-app/`, `nearestRoot()` walked up from `cwd` and returned the first ancestor containing either `tasks/` or `.git` — but it checked `tasks/` first. A stray `vscode-app/tasks/` folder therefore silently redefined the tracker root to the subproject, so real `@task:` tags in the repo were invisible and `@doc:` anchors resolved against the wrong base. The resolver now does two passes: `.git` (the authoritative repo root) wins, `tasks/` is only a fallback for non-git projects. Two follow-on false positives were also fixed in the same change: `readFiles()` now scans code files only (`.ts/.tsx/.js/.jsx`) because markdown legitimately documents `@task:T4` / `@doc:FILE#anchor` as examples, and the checker's own `__filename` is excluded so its header docstring does not self-flag. Verified by `node vscode-app/scripts/sync-check.js` resolving `root=D:\proj\AI\i2-vision` from both `vscode-app/` and the repo root.
- **Agent ignored an explicit `FINAL ANSWER:` and kept looping.** The turn-exit gate in `AgentBridge` required `hasDoneWork` (>=2 tool calls) before accepting a completion response, so a correct `FINAL ANSWER:` emitted after a single `read_file` was rejected and re-emitted twice more (a 30 s turn that should have ended at iteration 3). An explicit `FINAL ANSWER[:.]` marker now bypasses the tool-call threshold; weaker completion markers (`## Summary`, `I have updated...`, etc.) still require 2+ tool calls to avoid premature exits.
- **`HARD STOP` log lines did not stop the agent.** Three guards claimed to terminate the turn but only logged/reset counters and kept looping:
  - `HARD STOP: 5 consecutive tool errors` reset `_consecutiveToolErrors` and `continue`d, so the 11:15:15 runaway ran 30+ more iterations. It now dispatches `MAX_ITERATIONS`, yields `done`, and returns.
  - The global text-only hard stop `continue`d instead of returning; it now terminates.
  - `ctx.consecutiveTextOnly` was never incremented in states without a `TEXT_ONLY` transition. `BELIEF_REVISION` defines none, so the counter stayed `0` forever (logged `consecutiveTextOnly: 0` on three consecutive iterations) and the backstop could never fire. The default text-only branch now increments the streak and force-ends the turn at `MAX_CONSECUTIVE_TEXT_ONLY`.
- **Reasoning disappeared after the first agent iteration.** `AgentBridge` incremented `_consecutiveToolCallsWithoutResponse` on every tool-only LLM response; once it reached 3, `useStreaming` was latched to `false` for the remainder of the turn. Reasoning arrives on the streaming channel (`chunk.reasoning`), so the latch silently suppressed all reasoning after iteration 3. The counter is now reset to 0 whenever the provider returns a working `AsyncGenerator`, so a streaming-capable provider is never downgraded mid-turn. The counter still protects genuinely non-streaming providers.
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
