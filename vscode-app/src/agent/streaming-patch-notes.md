# DeepSeek Streaming Task - Corrected Status (evidence-based)

## Verified facts
- `git_status`: working tree clean, no uncommitted changes.
- `git_log` top commit: d677f13 (state-machine work) — no streaming commit exists.
- `search_files "onToken"` across vscode-app/src: only a false positive (`completionTokens` substring). No real onToken usage.

## Corrected status
| Item | State |
|---|---|
| Root cause: DeepSeek buffers SSE | Confirmed |
| Provider onToken emission | Absent |
| callLLMStreaming adapter wiring | Not done |
| Main loop uses streaming path | Unresolved |
| End-to-end streaming | Not working |

## Remaining work
1. Provider: re-add `request.onToken?.(delta.content)` / `onReasoning` inside the SSE delta loop in DeepSeekProvider.ts; run `tsc --noEmit`; commit.
2. Adapter: forward `onToken` through `llmAdapter.callLLMStreaming` (AgentBridge.LLMAdapter.ts L168) into the provider request options.
3. Loop: in AgentBridge.ts (~L1377, and the streaming wrapper ~L3007), subscribe to the streaming generator and yield live `{type:'text'}` chunks.

## Blocker
AgentBridge.ts is read-locked; apply_edits has a proven failure mode on >50 KB CRLF files — use the Node-script edit route.

## Lesson
Uncommitted edits vanish. "done ✅" claims must be verified against git and grep, not assumed.
