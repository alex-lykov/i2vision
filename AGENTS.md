you're currently working on vscode extension (subproject in vscode-app folder). 
during each task you can analyze the prompts(messages), state machine, flow and tool calls functionalities of the vscode extension project itself in order to improve step by step the overall behavior.

## Build / Verify (canonical)

Run TypeScript checks with the LOCAL compiler (registry `tsc` / `npx tsc` are hijacked stubs):

```
cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./
```

Full build: `cd vscode-app && npm run compile` (runs `tsc -p ./` + resource copy).

## Documentation

The subproject keeps its docs inside `vscode-app/`:

- `vscode-app/README.md` — user-facing documentation: features, requirements, installation (VSIX / from source), quick start, the 5 pre-configured agents (Coding, Logic, Flow, Structure, Vision), agent YAML configuration (`.vscode/i2vision/agents/*.yaml`), commands table, and the built-in tool reference.
- `vscode-app/changelog.md` — chronological record of changes. Keep an `## [Unreleased]` section at the top for pending work; add a new version section when releasing. Every entry should be a bullet grouped under `### Added` / `### Changed` / `### Fixed`, describing behaviour (what the user observes), not just internal symbols.

### How to work with the docs

1. **Read before editing.** Open `README.md` and `changelog.md` before touching behaviour so new work is reflected consistently.
2. **Keep README in sync with the code.** When adding/removing a tool, command, agent, config field, or requirement, update the matching section of `README.md` (Features list, Tool Calling, Commands, Agents, Configuration, Requirements). The README still describes the original 6 tools — extend it whenever the tool surface changes.
3. **Record every behavioural change in the changelog.** Add bullets under `## [Unreleased]`. Focus on observable behaviour: loop/termination gates, streaming/reasoning output, webview rendering, tool errors, provider compatibility. Reference the affected module (e.g. `AgentBridge`, `resources/agent-tab.html`, state machine states like `TEXT_ONLY` / `BELIEF_REVISION`) so future readers can trace the fix.
4. **Verify docs build with the code.** Run the TypeScript check above before committing docs alongside code changes so examples (tool names, paths, config keys) match the real implementation.
5. **Use relative, forward-slash paths** in examples (`vscode-app/...`) — never absolute Windows paths.
6. **Commit docs with the change.** Documentation updates belong in the same commit as the code they describe; use clear messages (e.g. `docs: document new apply_edits tool`).
