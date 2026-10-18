# Changelog

## [Unreleased]

### Fixed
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
