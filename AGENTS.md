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

## Code tags

Greppable inline tags connect code to tasks and docs. `search_files` finds them as plain text (no extra tooling needed).

| Tag | Purpose | Example |
|---|---|---|
| `@task:TNNN` | link code to `tasks/TNNN-*.md` | `// @task:T4` |
| `@doc:FILE#anchor` | code that must stay in sync with a doc section | `// @doc:README.md#tool-calling` |
| `@stage:<name>` | pipeline stage (matches TOOL_CALL_ANALYSIS §1) | `// @stage:validator` |
| `@symptom:<name>` | link to a known symptom row | `// @symptom:search_files-INVALID_ARGS` |
| `@anchor:<name>` | stable handle for a non-obvious location (replaces `L2535`-style refs) | `// @anchor:result-compression` |
| `@verify:YYYY-MM-DD` | last re-verified date (analysis docs) | `// @verify:2026-10-18` |

Rules:
- Add `@task:TNNN` at every code touch point when a task starts; remove it at close or convert to `@anchor:` if the location is long-lived.
- `@doc:` is mandatory where code implements behaviour described in README/changelog.
- Replace line-number refs (`File.ts L2535`) with `@anchor:` — lines rot, anchors don't.
- Refresh `@verify:` when re-checking an analysis doc.

Use `search_files("@task:T4")`, `search_files("@stage:validator")`, `search_files("@doc:README.md")` to slice the codebase.

### Docs root resolution (current layout + override)

**Current layout (this repo):** docs artefacts — `tasks/`, `journal.md`,
`progress.md` — live inside `vscode-app/`, next to the extension source. That
is why `npm run sync:check` (run from `vscode-app/`) reports
`root=<repo>/vscode-app`. The tracker described in the next section lives in
`vscode-app/tasks/`; the two statements are the same location.

The procedure is also **project-agnostic**: the same `sync:check` works when
the extension is opened on a *different* project, by resolving the target root
in this order:

1. `--root <path>` / `--root=<path>` CLI argument
2. `SYNC_ROOT` environment variable
3. `process.cwd()` — the folder opened in VSCode (here: `vscode-app/`)
4. nearest ancestor of `cwd` that contains `tasks/` or `.git`

Source tree defaults to `<root>/src` when present, otherwise `<root>` itself
(`node_modules`, `out`, `dist`, `build`, `.git` skipped). Override with
`--src <path>` or `SYNC_SRC`.

To adopt the procedure in another project, place `tasks/`, `journal.md`,
`progress.md` at that project's root and either copy `scripts/sync-check.js`
into it or invoke the extension's script with `--root <project>`.

## Task lifecycle

The tracker lives in `vscode-app/tasks/` (tasks-as-code + append-only journal). See `tasks/README.md` for the full procedure and Definition of Done.

- **Start** — copy `tasks/_template.md` to `tasks/TNNN-slug.md`, fill frontmatter, add `@task:TNNN` in code.
- **Checkpoint** — bump `progress:`, prepend a `## Log` entry, keep tags, commit `wip(TNNN): ...`.
- **Close** — run the Definition of Done: remove `@task:` tags, verify `@doc:` anchors, update `README.md` and `changelog.md`, set `status: done`, `git mv` to `tasks/done/`, prepend `journal.md`, update `progress.md`, run `npm run sync:check` + `tsc --noEmit`, commit `feat(TNNN): ...`.
- **Never** mark a task done with a failing `sync:check` or `tsc`.
- **Never** rewrite history in `journal.md` or past changelog sections — append only.
