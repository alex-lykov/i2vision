# i2-Vision VSCode Extension

AI-powered coding assistant with agent-based automation, integrated directly into VSCode.

## Features

- **5 Pre-configured Agents**: Coding, Logic, Flow, Structure, Vision
- **7 Built-in Tools**: read_file, write_file, list_directory, search_files, smart_search, run_command, get_file_context
- **Real-time Streaming**: Watch tool calls execute in real-time
- **Smart Loop Detection**: Prevents infinite loops with intelligent nudging
- **Plan Detection**: Forces tool execution when LLM describes plans
- **Safety First**: Path validation, command blocking, workspace isolation
- **Live Agent Tasks window**: Track every request and tool call in the session with status badges, progress and Focus/Cancel/Retry actions

## Requirements

- **VSCode**: 1.80.0 or higher
- **Ollama**: Required for LLM inference
- **Node.js**: 18.x or higher

### Install Ollama

```bash
# Windows
winget install Ollama.Ollama

# macOS
brew install ollama

# Linux
curl -fsSL https://ollama.com/install.sh | sh
```

### Pull Required Models

```bash
ollama pull qwen2.5-coder:7b
ollama pull qwen2.5:7b
```

## Installation

### From VSIX (Recommended)

1. Download `i2-vision-vscode-1.0.0.vsix`
2. Open VSCode
3. Extensions → ⋯ (More Actions) → Install from VSIX
4. Select the `.vsix` file
5. Reload VSCode

### From Source

```bash
cd vscode-app
npm install
npm run compile
npm run package
# Installs the extension automatically
```

## Quick Start

1. **Open Command Palette**: `Ctrl+Shift+P` (Windows/Linux) or `Cmd+Shift+P` (macOS)
2. **Create Agent Tab**: Select `i2-Vision: Create Agent Tab`
3. **Choose Agent**: Select from Coding, Logic, Flow, Structure, or Vision
4. **Start Chatting**: Ask the agent to help with your task

### Example Prompts

```
"List all TypeScript files in the current directory"
"Read the package.json file"
"Search for 'export function' in all .ts files"
"Create a new file called test.ts with a hello world function"
"Run npm test and show me the results"
```

## Agents

### Coding Agent
- **Model**: qwen2.5-coder:7b
- **Purpose**: Code generation, refactoring, debugging
- **Tools**: All file operations, command execution

### Logic Agent
- **Model**: qwen2.5:7b
- **Purpose**: Problem solving, algorithm design
- **Tools**: Read/search operations, analysis

### Flow Agent
- **Model**: qwen2.5:7b
- **Purpose**: Workflow automation, task orchestration
- **Tools**: Command execution, file operations

### Structure Agent
- **Model**: qwen2.5:7b
- **Purpose**: Architecture analysis, project structure
- **Tools**: Directory listing, search, context retrieval

### Vision Agent
- **Model**: qwen2.5-coder:7b
- **Purpose**: Visual understanding, UI analysis
- **Tools**: File operations, search

## Agent Tasks

The agent tab has an **Agent Tasks** window (the tasks button in the tab toolbar,
tooltip `Agent Tasks (T)`). It lists every agent execution in the current
session as a card:

- **Status badge** — pending, running, completed, failed or cancelled.
- **Detail + tool** — what the request is doing, and the tool currently running.
- **Progress** — percentage through the request.
- **Meta** — task id, tool, started time.
- **Per-task tools** — **Focus**, **Cancel** (stops the running agent and marks
  the task cancelled) and **Retry**.

The toolbar provides a text filter, **All tasks**/**Active only** status
toggles, a **Refresh** button and a **Clear completed** action. The rows are a
view over the on-disk tracker (`TaskTracker`, which reads `tasks/*.md`
including `## Log` and frontmatter) plus a live overlay fed from the real
execution lifecycle in `processUserInput`: work is marked running when a
request starts, updated as each tool call begins, and closed as completed,
failed or cancelled — so the window updates live.

Because the list comes from `tasks/` on disk, it survives a window reload
without extra persistence. It is also pushed to the webview on first paint: the
webview's `load` handler posts `fetch_tasks`, and `showWebview()` re-sends the
current list after assigning the panel HTML (both for an existing re-rendered
panel and for a newly created one) — no manual Refresh needed.

For the full design — registry shape, lifecycle hooks, message protocol,
persistence semantics and the known gaps in `Focus` / `Retry` — see
[`docs/guides/agent-tasks.md`](docs/guides/agent-tasks.md).

## AGENTS.md

Opening a workspace generates a root `AGENTS.md` with two marker-delimited
parts:

- **COMMON** (`<!-- i2vision:common:start/end -->`) — project-agnostic agent
  guidance (VSLFC order, explore-before-edit, code tags, task lifecycle)
  generated from the extension's shared template. It is refreshed on activation
  and by `i2vision.init`; hand edits inside the markers are overwritten.
- **PROJECT** (`<!-- i2vision:project:start/end -->`) — the project name,
  build & verify commands, layout/conventions and current goal. Fully editable
  and preserved across regeneration.

Regeneration is idempotent and never touches the PROJECT section. A
hand-written `AGENTS.md` without markers is left untouched by the silent
activation refresh; `i2vision.refreshAgentsMd` is the explicit action that
wraps a legacy file into the PROJECT section so no user text is lost.

### Project-context freshness

The generated block (`ProjectContextProvider` is stateless; the only cache is
`AgentBridge._projectContextBlock`) is cleared before the system prompt is
built on every session start, and never after it:

- `process()` — always a new run, so the cache is cleared unconditionally
  (`AgentBridge.ts:857-862`).
- `processStreaming()` — cleared before `buildSystemPrompt` when
  `forceFreshSession` is set (`AgentBridge.ts:910-917`).
- the `isFreshConversation` branch — cleared unconditionally, before the
  `'Null'`-guarded `sessionManager.resetSession` (`AgentBridge.ts:1025-1035`).

A file watcher on `AGENTS.md` / `.i2vision/goal.md` also busts the block
mid-session on create/change/delete (`AgentBridge.ts:3138-3152`).

So a new chat session always re-reads `AGENTS.md` / `.i2vision/goal.md` from
disk: edits made while the extension host was running are visible without a
restart. `_fileReadCache` and `_searchCache` are cleared at the same points.

### Conversation continuity

A follow-up message ("go on") is answered against the newest question. Two
rules keep the model's context honest:

- **Every answer travels with its question.** When a turn rebuilds the chat
  history (`AgentBridge.assembleHistory`), every assistant reply is carried —
  a text-only answer included. Only an assistant message with no text at all is
  dropped, and a run of earlier tool rounds collapses into one assistant turn
  listing the tool calls and their results, so the model still sees what it did
  without replaying the whole tool transcript. User turns merge only when
  nothing separates them.
- **The session carries the earlier turns.** Once a conversation's first call
  was sent with its history, the bridge records `promptCompacted` and later
  turns send only the new input, leaving the earlier turns in the provider
  session (`History not injected: provider session already holds N earlier
  turn(s)`). The flag is persisted with the session state and reset by a fresh
  conversation, by **New Chat**, or by an explicit fresh-session request.

If a continuation carries no system message while the stable prompt parts are
already cached, the cache is reset so the system prompt travels with that call.
A long conversation with no tool results at all is trimmed to its newest turns
and always starts on a user turn, so a truncated context can never open with a
question the model already answered.

## Configuration

Agents are configured in `.vscode/i2vision/agents/*.yaml`. You can customize:

- System prompts
- Model selection
- Iteration limits
- Tool selection
- Timeouts

### Providers

The model entry (`model.provider` / `vscodeAgent.models[].provider`) selects the
backend. The official DeepSeek API is a provider in its own right;
`free-deepseek` sends the one model it serves with option toggles, while `3dllm`
selects a wire alias from the same toggles.

| Provider | Default model | Base URL | Auth |
|---|---|---|---|
| `ollama` (local) | `llama3.2:3b` | `http://localhost:11434` | none |
| `mistral` (cloud) | `mistral-tiny` | `https://api.mistral.ai` | Settings `mistral.apiKey` |
| `deepseek` (official API) | `deepseek-flash` | `https://api.deepseek.com` | Settings `deepseek.apiKey`, or `DEEPSEEK_API_KEY` |
| `free-deepseek` (proxy) | `deepseek-v4.1-flash` | `proxy.baseUrl` (e.g. `http://localhost:9655`) | none |
| `3dllm` (proxy) | `deepseek-chat` | `proxy.baseUrl` (e.g. `http://localhost:9655`) | none |
| `inception` (OpenAI-compatible) | `inception-default` | `vscodeAgent.models[].options.baseUrl` (required) | none |
| `atria` (OpenAI-compatible) | `Atria-Dawn` | `https://discovery-api.intern-ai.org.cn/v1` (or settings) | `ATRIA_API_KEY` / settings |
| `openrouter` (OpenAI-compatible gateway) | `meta/muse-ember-1.1:free` | `https://openrouter.ai/api/v1` (or settings) | optional: `OPENROUTER_API_KEY` / settings (free models run keylessly) |
| `kilo` (Kilo Gateway, OpenAI-compatible) | `kilo-auto/free` | `https://ai-gateway.kilo.ai/api/v1` (or settings) | optional: `KILO_API_KEY` / settings (free models run keylessly) |

The `kilo` provider (`T49`) is the Kilo Gateway route behind Kilo's own
Auto Free tier: unlike direct OpenRouter, the gateway accepts keyless calls
for free models (its auth docs list `Authorization` as required "unless free
model" — verified live 2026-12-14: `kilo-auto/free` is served by
`meta/muse-ember-1.1:free` at zero cost with no key). Select it in the agent
tab and pick `kilo-auto/free` (auto-routing) or any seeded free model; a Kilo
API key is only needed for paid models. The `openrouter` provider (`T47`) is
the same pattern pointed at OpenRouter directly, where a (free) API key is
required for chat calls (keyless requests 401 upstream) while `GET /models`
works keyless.

The `openrouter` provider (`T47`) is the gateway behind Kilo's free tier:
"Auto Free routes to the best available free models on OpenRouter"
(https://kilo.ai/docs/getting-started/using-kilo-for-free#free-agentic-usage).
Following the custom-models pattern
(https://kilo.ai/docs/code-with-ai/agents/custom-models), it is declared in
`resources/providers/openrouter.yaml` (`kind: openai-compatible`, `openAi: true`,
`auth.type: bearer-optional` — the free models run without a key; a key, when
configured, is sent as Bearer and is needed for paid models)
with `vendor/model` ids; the picker seeds are the free
(`:free`), tool-capable models verified against `GET /models`. Free ids rotate
as providers change promotional periods — add any other OpenRouter model via
`providers.openrouter.modelProfiles` in the settings file. Do not submit
personal or confidential data: free endpoints may log prompts and outputs.

> Provider definition schema (`resources/providers/_schema.json`): `openAi: boolean` (optional, default `false`) marks a provider that shares the OpenAI wire protocol — bearer auth + `/chat/completions` transport + thinking-as-object normalization. Atria sets `openAi: true` so shared OpenAI-compatible logic is reused instead of hardcoded `providerType === 'atria'` branches.

Every picker — the Settings provider list and the agent tab's Provider
selector — is generated from one inventory (`PROVIDER_PROFILES`), so a provider
that is configured in an agent YAML is always selectable, and agents are
labelled `<Layer> Agent (<provider> <model>)`.

### Settings panel

`i2vision.settings` opens a two-pane editor: a category tree on the left
(`Providers`, `Agent`, `Interface`, `Advanced`) and the options of the selected
node on the right. Selecting a category shows its sections; selecting a section
shows only that section's options. Provider options are not a global list:
`Providers → <provider>` owns that provider's URL, authentication, model and
rate-limit settings, stored as `<provider>.*` keys (e.g. `deepseek.model`,
`deepseek.rateLimit.delayMs`) in `.vscode/i2-vision-settings.json`. The
selection is remembered across sessions.

`Providers → <provider> → Model` always shows three request switches —
**Thinking**, **Enable Web Search** and **Enable Streaming** — for every
provider; they are part of the generated provider schema, so a provider added to
`PROVIDER_PROFILES` gets them too. What each one can actually do depends on the
profile: **Thinking** is honoured where the profile declares
`supportsThinking`, and the **Search** switch is ignored (with a
`search toggle ignored: provider <p> declares no search executor` line in the
log) where `getSearchExecutor(profile) === 'none'`. The switches are stored
per provider as `providers.<id>.model.searchEnabled` / `.thinkingEnabled` /
`.stream`, and a model profile may pin any of them for its own models
(`modelProfiles[].searchEnabled`, `.thinkingEnabled`, `.stream`, `.maxOutputTokens`);
a pinned profile value wins over the provider-level switch, which in turn wins
over the built-in default.

For an OpenAI-compatible gateway the profile pins are what make a request work:
they choose `stream`, `enable_thinking` and `max_tokens` in the request body, so
turning streaming off for a model whose endpoint answers only in one piece is a
per-profile decision, not a code change.

Web search is one capability whose shape comes from the provider profile and is
composed once by `composeToolRequest()` (`src/providers/ToolRequestComposer.ts`):

- `proxy` (`free-deepseek`, `3dllm`) — the proxy runs the search and bakes the
  result into the answer text; the request carries `search_enabled: true` and
  nothing on the tool array (the prompt teaches the JSON tool protocol).
- `server` (`deepseek`) — the API declares and runs
  `deepseek_web_search` / `deepseek_read_url`. Because the Chat Completions API
  accepts functions and server tools in the same list
  (`search.coexistWithFunctions: true`), a search turn declares the function
  tools **and** the server tools together, so a Search-on turn can still read
  files and run commands.
- `client` (`kilo`, `atria`) — the profile executes a real `web_search` function tool; the client offers it to the model and runs the search against Exa/Parallel. The key comes from `.vscode/i2vision/providers/secrets.yaml` (keyed by provider id) or the global `i2vision.webSearchApiKey` setting.
- `none` (`ollama`, `mistral`, `inception`, `openai`) — no search at all.

The model-facing shape follows the profile's `tooling` descriptor, not a global
default: a `native` provider receives its tools through the function-calling
channel and is told never to write a call as text, while a `prompt` provider is
taught the text-JSON catalog. `prompt.toolProtocolEnabled` remains a user
override that can only disable that section.

The client-side `web_search` function is offered only by a `client` executor —
every other backend hides it, because it has no client-side search to run and
calling it could only return a dead end. The settings panel renders descriptors
only and has no per-provider enabling logic, so the Search switch stays
clickable on a provider with no search backend (`none`); the toggle is logged as
ignored and the turn proceeds without search, rather than being silently
dropped.

### Declarative Provider Capabilities

Each provider profile declares its capabilities in `ProviderProfile.capabilities`:
a single source of truth for what the provider/model supports. This drives UI
generation, settings validation, and provider request building.

**Reasoning** (`capabilities.reasoning`):
- `supported` — whether the provider accepts a reasoning/effort toggle
- `defaultEffort` — default effort level (`none` | `low` | `high` | `max`)
- `allowedEfforts` — array of effort levels the provider accepts
- `modelOverrides` — per-model allowed effort levels

**Vision** (`capabilities.vision`):
- `supported` — whether the provider supports image input
- `modelOverrides` — per-model vision support (default true for supported)

**Custom Parameters** (`capabilities.customParams`):
- For OpenAI-compatible gateways (Inception, OpenAI) that accept extra request
  fields like `thinking`, `enable_thinking`, `reasoning_effort`
- Each param declares `type` (boolean/string/number), `default`, and optional
  `models` list restricting which models accept it

**Experimental Supported Tools** (`capabilities.experimentalSupportedTools`):
- Per-model built-in tool allow-list, mirroring the Codex model-catalog
  `experimental_supported_tools` field
- `mode`: `allowlist` (only `tools` are offered) | `all` (no restriction) |
  `none` (no built-in tools); `tools` is required for `allowlist`
- `ui.reflected` — when `true`, the agent tab shows a **Limit tools** toggle plus
  a read-only chip list of the allow-list for the active model; the toggle
  enables/disables enforcement at runtime (off = every built-in tool is offered).
  `false` keeps the capability data-only (no UI)
- Enforced in `AgentBridge.isToolUsable()`: an unlisted tool is dropped before
  the turn (unless the toggle is off), so the model is never offered a tool the
  profile excludes

#### YAML-managed capability overlays

Capabilities can be managed in YAML instead of TypeScript, **in parallel** with
the built-in `PROVIDER_PROFILES`. A provider definition
`resources/providers/<providerId>.yaml` declares its capabilities in its
`providerCapabilities` field; that field is registered as an overlay at
activation by `ProviderCapabilitiesConfigLoader` and merged onto the built-in
profile field-by-field via `applyProviderOverlay()` — a field the file omits
keeps its TypeScript default, so elements migrate one at a time and deleting a
field restores the built-in value. A missing or malformed file is non-fatal
(the built-in profile stays in charge). (`@anchor:provider-capability-overlay`)

```yaml
# resources/providers/atria.yaml
providerCapabilities:
  search:
    executor: client     # atria uses client-side web_search (runs Exa/Parallel)
    provider: exa        # backend; apiKey from .vscode/i2vision/providers/secrets.yaml or i2vision.webSearchApiKey
  custom:
    ui:
      reflected: false
    tools:
      Atria-Dawn:
        mode: allowlist
        tools: [read_file, write_file, apply_edits, run_terminal, run_build]
```

`web_search` is offered even though it is not listed in the `custom.tools`
allowlist: `AgentBridge.isToolOffered` special-cases `web_search` to the
provider's search executor (bypassing the allow-list), so enabling a `client`
executor is sufficient to expose it. The Exa/Parallel key for every client-search
provider lives in the single gitignored `.vscode/i2vision/providers/secrets.yaml`
(keyed by provider id) — or falls back to the global `i2vision.webSearchApiKey`
setting.

**Single source of truth.** `buildToggleSupport()`, `getSearchExecutor()`, and
`getSearchBackend()` read the merged view, so the UI search toggle follows
`providerCapabilities.search.executor`. A provider declares search in two
places: `capabilities.webSearch: true` (legacy declaration, carried on the
transport descriptor) and `providerCapabilities.search.executor` (the value
`buildToggleSupport` actually reads). Keep them aligned — `webSearch: true` must
pair with a non-`none` executor (`proxy`/`server`/`client`). If they diverge,
the executor wins in the UI and the toggle silently shows disabled.

Settings saved in `Providers → <provider>` are written to
`.vscode/i2-vision-settings.json` as `providers.<id>.model.*` keys and win over
the YAML overlay at request build time; the YAML overlay remains the
provider-level capability declaration.

**`openAi: true`** in the YAML (`capabilities.openAi` / top-level `openAi`)
makes the provider share the OpenAI wire path: bearer auth,
`/chat/completions`, and thinking sent as an object
`{ type: 'enabled'|'disabled' }` (Atria). The thinking object always carries a
`type` field so a gateway that requires it never answers 400.

`getProviderProfile()` returns the merged view, so every consumer
(`buildToggleSupport`, `reconcileProviderSettings`, the agent-tab UI) sees the
overlay without branching on a provider name.

The agent tab's Model dropdown reads these capabilities at runtime: when the
provider changes, a `provider_changed` message carries the full capability
object, and `populateModelDropdown()` enables/disables the Reasoning toggle,
filters the Effort dropdown options, and shows/hides the Vision checkbox
according to the active model's capabilities.

Providers whose models are discovered at runtime (Ollama, the 3dllm proxy) list
them under the tab's Model selector; fixed-list providers (`mistral`,
`deepseek`, `free-deepseek`, `inception`) ship a `models` list in the profile.
A provider's `modelProfiles` in `.vscode/i2-vision-settings.json` wins over that
built-in list for the agent-tab Model selector — whether it is stored as a JSON
array or as a JSON string, the same two forms the Settings panel accepts.

**Official DeepSeek (`provider: deepseek`)** — follows
<https://api-docs.deepseek.com/>:

- Model ids: `deepseek-flash` (vision, thinking optional) and
  `deepseek-v4-pro` (no vision). Retired `deepseek-v4-flash` /
  `deepseek-v4-flash-vision-exp` are normalised to `deepseek-flash`.
- Request options: `thinking: true|false` (sent as `thinking: {type}`) and
  `reasoningEffort: none | low | high | max` (default `high` when thinking is
  on). `temperature` / `top_p` are dropped in thinking mode, where they have no
  effect.
- `contextWindow: 1000000`; output is clamped to `max_tokens` 1…393216.
- Native `tool_calls`; when tools are in use the provider echoes each prior
  assistant turn's `reasoning_content` back (the API answers 400 otherwise).
- A trailing `/v1` in the base URL is dropped, so the path is never
  `/v1/v1/chat/completions`.

**Proxy (`provider: free-deepseek`)** — ONE model, options as capabilities.
Since the Sep-2026 DeepSeek Web unification the proxy serves the single model
`deepseek-v4.1-flash`, so that is the only picker entry and the only id sent on
the wire. Thinking and web search are request options (`thinking`, `search`,
mirrored as `*_enabled` and in an `options` block) and never change the model
id — this is the opposite of `3dllm`, which still picks a wire alias. A stored
config that names a former proxy id (`deepseek-chat`, `deepseek-reasoner`,
`*-search`, `deepseek-expert`, `deepseek-v4-pro`) is migrated to
`deepseek-v4.1-flash` on load, and that alias only seeds the thinking / search
defaults; it is never sent. The agent turn builds `FreeDeepSeekProvider`, not
the generic HTTP shim, so the contract holds for UI picks and YAML configs
alike.

The same ids live in `.vscode/i2-vision-settings.json`
(`providers.<id>.model.model`). That file is reconciled against
`PROVIDER_PROFILES` every time the settings store loads it (and on an external
edit): a stale alias follows `staleModelAliases`, an id the profile does not
serve falls back to `defaultModel`, a stale id inside `modelProfiles` is
migrated, and a missing model block is filled from the profile. Only the
model block (plus `modelProfiles` when it names a retired id) is touched, and
the file is written back only when something changed — so a hand-written
`rateLimiting` block (the one setting `ProviderRateLimiter` actually applies
to `free-deepseek`) and unknown providers are preserved verbatim.

**Proxy (`provider: 3dllm`)** — sends a wire alias selected by the options:
`deepseek-chat`, `deepseek-reasoner`, `deepseek-chat-search` /
`deepseek-reasoner-search`, plus `deepseek-v3` and `deepseek-expert`. None of
the proxy ids are sent to `api.deepseek.com`.

### Example Configuration

```yaml
key: my-custom-agent
agentType: code-assistant
name: "My Custom Agent"
description: "Custom coding assistant"
systemPromptTemplate: |
  You are a helpful coding assistant...
model:
  id: qwen2.5-coder:7b
  provider: ollama
  baseUrl: http://localhost:11434
iterationSettings:
  maxIterations: 10
  maxToolCallsPerIteration: 5
toolSelection:
  allowedTools:
    - read_file
    - write_file
    - list_directory
  toolTimeoutSeconds: 30
```

## Commands

### Agent tab

| Action | Where |
|---|---|
| Agent Tasks | Tab toolbar button (`Agent Tasks (T)`) |
| New Chat | Tab toolbar |
| Conversation History | Tab toolbar |
| Settings | Tab toolbar |


| Command | Description |
|---------|-------------|
| `i2-Vision: Create Agent Tab` | Create a new agent chat tab |
| `i2-Vision: Focus Agent Tab` | Focus an existing agent tab |
| `i2-Vision: Clear Agent History` | Clear chat history in current tab |

## Tool Calling

The extension supports 6 built-in tools:

### read_file
```
Read the contents of a file

Parameters:
- path: string (relative to workspace root)
```

### write_file
```
Write content to a file

Parameters:
- path: string (relative to workspace root)
- content: string
```

### list_directory
```
List files and directories

Parameters:
- path: string (relative to workspace root, default: ".")
- recursive: boolean (default: false)
```

### search_files
```
Search for a pattern in files

Parameters:
- pattern: string (regex)
- path: string (optional, default: workspace root)
- file_pattern: string (optional, e.g., "*.ts")
```

### smart_search
```
Search Everywhere across the workspace: symbols (language-server index), text occurrences (VS Code search index) and file names. Returns ranked, token-efficient results with real 1-based line numbers for direct editing. Prefer this over search_files.

Parameters:
- query: string (symbol name, text pattern, or filename)
- category: string (optional: all | symbols | files | text, default: all)
- kind: string (optional, symbol kind filter, e.g. Class, Method, Field)
- limit: number (optional, max results to return, default: 15)
- budget: number (optional, token budget for results, default: 2000)
- include: string[] (optional, glob patterns to include, e.g. ["**/*.ts"])
- exclude: string[] (optional, glob patterns to exclude, e.g. ["**/node_modules/**"])
- isRegex: boolean (optional, treat query as a regex for text search, default: false; literal otherwise)
- isWordMatch: boolean (optional, whole-word text matches only)
- caseSensitive: boolean (optional, default: false)
```

Text occurrences come from VS Code's own search engine
(`workspace.findTextInFiles` — the same index as the Search view, honouring
`search.exclude` / `.gitignore`), symbols from the language servers
(`executeWorkspaceSymbolProvider`), and file names from an index built once per
workspace with `findFiles` and then updated from create/delete/rename events.
Results are ranked IntelliJ-style (camelCase humps, word boundaries, consecutive
matches; symbols > text > file names) and compressed to the token budget. A
literal query needs no escaping by the caller: `getTools(` and `[tooling]` are
searched as text, and only `isRegex: true` treats the query as a pattern (an
invalid pattern is reported as `INVALID_REGEX` instead of "No results found").

`include` / `exclude` are workspace-relative globs applied to **every**
category, including the file-name index and the bounded scan fallback; a bare
directory (`src/agent/`) means its whole subtree. Result paths are always
relative to the workspace root that owns the file (the folder name is prefixed
in a multi-root workspace), so the line numbers can be handed to `apply_edits`
without guessing the anchor.

When the text search stops early — the scan fallback hit its file cap, or the
per-category hit limit was reached — the header marks the count as a lower
bound (`≥N text hit(s)`, `Showing K of ≥N matches`, `text scan incomplete`)
instead of presenting a partial answer as an exhaustive "N of N".

The result cache and the file index are **global per workspace root**, not per
agent tab: a search result is a pure function of the workspace content, the query
and the options, so every tab shares one index and one cache. Any file event
(save, create, delete, rename, workspace-folder change) invalidates it, so a file
written by an earlier tool call is visible to the next query.

### run_command
```
Execute a terminal command

Parameters:
- command: string
- working_dir: string (optional, default: workspace root)

Note: Long-running servers are blocked (npm run dev, gradlew run, etc.)
```

### get_file_context
```
Get context around a specific location in a file

Parameters:
- file: string
- line: number
- context_lines: number (default: 10)
```

### Argument shapes

Tool arguments are normalized before a handler runs, whatever shape the
provider or the text parser produced: a plain object, a JSON string, or a
payload still wrapped in a single `arguments`/`args`/`input` key (as an object
or as a JSON string) all arrive as a flat object with top-level parameters. A
call that cannot be normalized executes with `{}` rather than crashing the
handler, and the assistant `tool_calls` written back to history carry the same
normalized JSON, so a double-encoded payload is not round-tripped into the next
turn.

## Safety Features

### Path Validation
- Blocks paths outside workspace
- Prevents directory traversal attacks
- Validates absolute vs relative paths

### Command Blocking
Blocked command patterns:
- `npm run dev`, `npm run start`
- `gradlew run`, `mvn spring-boot:run`
- `python app.py`, `node server.js`
- Any long-running server process

### Workspace Isolation
- Agents operate on workspace files only
- Extension files are protected
- Prevents accidental modification of extension code

## Troubleshooting

### Agent Not Responding
1. Check Ollama is running: `ollama list`
2. Verify model is pulled: `ollama pull qwen2.5-coder:7b`
3. Check Ollama server: `http://localhost:11434`

### Tool Calls Failing
1. Verify file paths are relative to workspace root
2. Check file permissions
3. Ensure commands don't match blocked patterns

### Loop Detection Triggered
- Agent detected repeated tool calls
- Try a different approach or be more specific in your request
- Agent will automatically nudge the LLM to try alternatives

### Plan Detection Triggered
- LLM described a plan instead of executing tools
- Agent will force tool execution
- Be direct in your requests: "Read file X" not "I should read file X"

## Development

See [docs/STRUCTURE.md](docs/STRUCTURE.md) for development workflow.

### Quick Start

```bash
cd vscode-app
npm install
npm run compile
# Press F5 to debug
```

### Packaging

```bash
npm install -g @vscode/vsce
vsce package
# Creates: i2-vision-vscode-1.0.0.vsix
```

## Documentation

- **[Extension Docs](docs/README.md)** - Extension-specific documentation
- **[Structure Guide](docs/STRUCTURE.md)** - File layout and architecture
- **[Tool Testing](docs/AGENT_TOOL_CALLING_TEST.md)** - How to test agent tools
- **[Main Project Docs](../docs/README.md)** - Core i2-vision documentation

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history.

## License

MIT + Commercial (see [LICENSE](LICENSE))

## Support

- **Issues**: GitHub Issues
- **Discussions**: GitHub Discussions
- **Documentation**: [docs/README.md](docs/README.md)
