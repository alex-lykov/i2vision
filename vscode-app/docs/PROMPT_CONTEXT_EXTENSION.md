# Extending Prompt Generation with Project Context

## Problem

The current prompt pipeline has two layers:

1. **Static provider prompts** — loaded from `resources/provider-prompts/{providerId}.yaml`
   via `ProviderPromptConfigLoader`, or the legacy `PROVIDER_PROMPT_CONFIGS` in
   `ProviderPromptConfig.ts`. These encode the *universal* VSLFC rules and the
   tool-calling contract.
2. **Per-task context** — a small set of interpolated variables
   (`${projectName}`, `${currentFile}`, `${task}`) injected at call time.

What is missing is a **workspace-scoped, persistent context layer**:

- The generic *goal* of the current work (what we are trying to build right now).
- The *project description* / conventions (from `AGENTS.md` or equivalent).

Without this layer every session restarts from a blank slate: the agent knows the
VSLFC rules, but not *what project it is working on* or *why*.

## Solution: `ProjectContextProvider`

A new module `src/providers/ProjectContextProvider.ts` supplies this layer.

### Context sources (in priority order)

| Source | Path / Setting | Purpose |
| --- | --- | --- |
| Project description | `AGENTS.md`, `agents.md`, `Agents.md` | Conventions, architecture, invariants |
| Current goal | `.i2vision/goal.md` | High-level objective for this session |
| Fallback goal | Setting `i2vision.projectGoal` | Same, but user-editable in Settings UI |

All reads are bounded (`maxBytes`, default 16 KB) and **never throw** — a missing
file simply contributes nothing.

### API

```ts
import { loadProjectContext, buildProjectContextBlock, getProjectContextBlock }
  from './providers/ProjectContextProvider';

// 1. Load structured context
const ctx = loadProjectContext(workspaceRoot);
// { agentsMd?, goal?, workspaceRoot? }

// 2. Render a prompt fragment (empty string if nothing found)
const block = buildProjectContextBlock(ctx);

// 3. Or one-shot
const block2 = getProjectContextBlock(workspaceRoot);
```

### Rendered output

```
## PROJECT CONTEXT (workspace-scoped, always authoritative)

### Project description (from AGENTS.md)
Treat this as the canonical description of the project. Prefer these
conventions over generic defaults whenever they conflict.

<AGENTS.md contents>

### Current goal
This is the high-level objective driving the current session.
Keep every edit consistent with it.

<goal.md contents>
```

## Known gaps / TODO

> Status: review of the current `ProjectContextProvider` + `AgentBridge`
> prompt-assembly wiring (analysis only, no code changes yet).

- [ ] **Truncation marker** — `loadProjectContext` caps reads at 16 KB
  (`DEFAULT_MAX_BYTES`) and `tryReadFirst` silently drops the remainder.
  When `agentsMd` (or `goal`) hits the cap, append an explicit
  `[... truncated at 16KB ...]` marker so the model knows the context is
  incomplete instead of treating a partial file as the whole truth.
- [ ] **Cache invalidation** — `AgentBridge.getProjectContext()` caches the
  rendered block (see `AgentBridge.ts` L183 / L~2606). Editing `AGENTS.md`,
  `agents.md`, or `.i2vision/goal.md` mid-session keeps serving the stale
  block. Register a `vscode.workspace.createFileSystemWatcher` for those
  paths and bust the cache on change/create/delete.
- [ ] **Deduplicate injection** — `projectContext` is injected at two call
  sites (`AgentBridge.ts` L2854 and L2894). Confirm the two prompt templates
  never run for the same turn; if they can, guard against double-injection.
- [ ] **Authority ordering** — the block is labelled "always authoritative",
  but positional precedence matters. Verify the PROJECT CONTEXT block is
  emitted **after** phase/behavioural rules (and after the goal section) so
  AGENTS.md genuinely wins on conflict. Document the final ordering here.
- [ ] **Authority contract test** — add a check that a rule stated only in
  `AGENTS.md` overrides a conflicting generic default in the provider YAML.

## Integration points

### 1. `ProviderPromptBuilder` (recommended, primary path)

```ts
// in ProviderPromptBuilder.build()
import { getProjectContextBlock } from './ProjectContextProvider';

const providerPrompt = renderProviderTemplate(config, vars);
const projectBlock  = getProjectContextBlock(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);

return `${providerPrompt}${projectBlock}${renderToolSection(config)}`;
```

Placing the project block **after** the universal rules but **before** the
tool-calling section keeps the strict tool contract as the last thing the model
sees — which empirically anchors tool-call compliance best.

### 2. Legacy path (`buildProviderPrompt`)

For the synchronous `LocalAgentProvider.createDefaultConfig()` path, append the
same block with the already-known `workspaceRoot`. No async changes needed
because `loadProjectContext` is synchronous.

### 3. Settings surface

Register `i2vision.projectGoal` in `package.json` `contributes.configuration`:

```json
{
  "i2vision.projectGoal": {
    "type": "string",
    "default": "",
    "description": "High-level goal for the current workspace, injected into every system prompt."
  }
}
```

## Why this improves behaviour

1. **Continuity** — `AGENTS.md` becomes a shared contract between human and agent,
   surviving across sessions without being re-pasted.
2. **Direction** — the goal block prevents scope drift on long tasks.
3. **Cache-friendly** — the block is stable for a given workspace, so provider
   prompt caching still hits; only the small `${task}` tail changes per request.
4. **Safe** — bounded reads, silent failure, no new async requirements.

## Next steps

- [ ] Wire `getProjectContextBlock` into `ProviderPromptBuilder.build()`.
- [ ] Mirror into `LocalAgentProvider.createDefaultConfig()`.
- [ ] Add `i2vision.projectGoal` to `package.json` configuration.
- [ ] Add an `i2vision.setGoal` command that writes `.i2vision/goal.md`.
- [ ] Surface the resolved block in the diagnostics panel for debuggability.
