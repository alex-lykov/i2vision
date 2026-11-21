---
id: T24
title: "Refactor provider tooling into declarative descriptors with one composer"
type: chore
status: done
priority: P1
progress: 100
docs:
  - README.md#providers
  - changelog.md#unreleased
tags:
  - "@task:T24"
created: 2026-11-21
commits: []              # append SHAs at close
closed: 2026-11-21
---

## Goal

Each provider's tool behaviour is currently expressed through four overlapping
switches, and every consumer reads a different one:

| fact | where it lives today | who reads it |
|---|---|---|
| can the endpoint take `tools[]` | `transport.nativeToolCalls` (`ProviderProfile.ts:172`, `:228`, `:272`, `:317`, `:341`, `:363`) | `getProviderCapabilities()` only |
| should tools be described in prose | `toolPolicy.mode` (`ProviderProfile.ts:24-27`, values at `:182`, `:250`, `:302`, `:328`, `:351`, `:384`) | **nobody** — only `ProviderFactory.test.ts:152` asserts it |
| is the JSON-call catalog injected | `prompt.toolProtocolEnabled`, default `true` (`AgentSettings.ts:337` → `AgentBridge.LLMAdapter.ts:428-448`) | every provider, native included |
| who runs the search and how it is declared | `search.backend: 'proxy-sources' \| 'server-tools' \| 'none'` (`ProviderProfile.ts:40`, `:221`, `:268`, `:314`, `:380`) | `cliIntegration.ts:1142-1154`, `DeepSeekProvider.ts:242-273`, `AgentBridge.ts:2005-2030`, `isToolUsable` `:963-973` |

Consequences observed on the official DeepSeek provider (T23 investigation):

- The prompt catalog teaches a text-JSON protocol (`AgentBridge.LLMAdapter.ts:752-763`) to a provider that has a working native function channel, because `toolPolicy.mode` is not consulted and the global default is on.
- `deepseek.search.backend === 'server-tools'` is read as "declare only server tools", so functions are dropped (`DeepSeekProvider.ts:242-273`) — a rule that in the API docs applies to *other server tools*, not functions.
- `free-deepseek` (prompt channel + `proxy-sources`) is correct only because the two accidental facts line up; the same code path breaks every native provider that also declares a search backend.
- The generic `web_search` capability is registered for all providers (`AgentBridge.ts:515-522`) and then hidden for all providers (`isToolUsable`, `:963-973`), including a comment describing a "future client-side backend" that cannot be expressed.

Outcome: providers declare **facts** (how tools reach the model, who executes search,
whether both may travel together) and a **single composer** turns those facts plus
the turn's tools into the request shape, the prompt catalog and the search flags.
No consumer — `AgentBridge`, `CLI`, or an individual provider class — decides
tool behaviour from a provider name or from a second, unrelated switch.
`free-deepseek` keeps its current behaviour unchanged.

## Facts verified before planning (do not re-derive)

- `toolPolicy.mode` exists on every profile but has **no reader in product code**;
  the real gate is the global `prompt.toolProtocolEnabled` (default `true`).
- `mistral` declares `nativeToolCalls: true` (`ProviderProfile.ts:172`) **and**
  `toolPolicy.mode: 'prompt'` (`:182`) — an internal contradiction that proves the
  two switches describe different things.
- Chat Completions `tools[]` accepts functions **and** `deepseek_web_search` /
  `deepseek_read_url` in one array (api-docs `create-chat-completion` →
  "A list of tools the model may call: functions, and the web tools …"). The
  documented 400 is ``other tools cannot be used together with
  `deepseek_web_search`, `deepseek_read_url`, `safety_check` or `title` `` — i.e.
  other *server* tools, and it is already quoted correctly in
  `ProviderProfile.ts:54-56`; the provider class over-applies it to functions.
- `free-deepseek` and `3dllm` never put `tools` on the wire; they build
  `{model, thinking, search, vision}` only (`FreeDeepSeekProvider.ts:153-165`,
  `:206-220`; `ThreeDLlmProvider.ts:130-140`).
- `CLI.callLLM` is already the single seam that composes `search_enabled`,
  `search` and `serverTools` (`cliIntegration.ts:1142-1179`) — the composer
  belongs there, not in the provider classes.
- `AgentBridge` reads only `chunk.toolCalls` (flat camelCase) and
  `server_tool_calls[]` / `annotations[]` (`AgentBridge.ts:1967-1972`,
  `:2017-2030`).

## Plan

### 1. Descriptors (facts only, no behaviour)

- [x] `ProviderProfile.ts` — add
      `interface ProviderTooling { functionChannel: 'native' | 'prompt' | 'none'; wireToolShape: 'openai-functions' | 'none'; }`
      and replace `ProviderToolPolicy` / `toolPolicy` with it. Keep a read-only
      shim `getTooling(profile)` that maps legacy `toolPolicy.mode` so old
      configs keep working for one release.
- [x] Widen `ProviderSearchConfig` (`:54-65`) from `backend` to
      `executor: 'server' | 'proxy' | 'client' | 'none'` plus
      `coexistsWithFunctions: boolean` (default `false`; `true` only where the
      docs allow functions next to the declared server tools).
- [x] Fill the matrix in `PROVIDER_PROFILES`: `deepseek` =
      `native` / `openai-functions` / `server` + `coexistsWithFunctions: true`;
      `free-deepseek`, `3dllm` = `prompt` / `none` / `proxy`; `ollama` =
      `prompt` / `none` / `none`; `mistral`, `openai`, `inception` = `native` /
      `openai-functions` / `none`. Fix the `mistral` contradiction.
- [x] Validate the matrix at module load (throw or log when
      `native` + `none` wire shape, or `server` without `serverTools`), so an
      inconsistent profile fails fast instead of silently degrading.

### 2. One composer

- [x] New `src/providers/ToolRequestComposer.ts` exporting
      `composeToolRequest(profile, requestedTools, searchWanted)` →
      `{ bodyTools?, promptCatalog, searchFlags }` implementing:
      `prompt` → no `bodyTools`, full catalog;
      `native` → `bodyTools = requestedTools`, empty catalog;
      `server` + coexists → append server-tool declarations to `bodyTools`;
      `server` without coexists → server tools only **and** an explicit
      "do not write a call in text" prompt rule;
      `proxy` → no server tools, `search: true`;
      `client` → `web_search` becomes a real tool in `bodyTools`/catalog;
      `none` → nothing.
- [x] `cliIntegration.ts:1142-1179` — replace the hand-built
      `search_enabled` / `search` / `serverTools` block with a single
      `composeToolRequest(...)` call.
- [x] `DeepSeekProvider.ts:242-273` — delete the functions-versus-server-tools
      exclusivity; declare exactly what the composer put in `bodyTools`.
- [x] `FreeDeepSeekProvider` / `ThreeDLlmProvider` — assert (log once) when
      `request.tools` is non-empty instead of ignoring it silently.
- [x] `AgentBridge.LLMAdapter.prepareMessages` (`:419-448`, catalog at
      `AgentBridge.LLMAdapter.ts:752-763`) — build the tool protocol section from
      `tooling.functionChannel` + the composer's `promptCatalog`, not from the
      global `toolProtocolEnabled` default. `prompt.toolProtocolEnabled` remains a
      user override that can only *disable* the section, never re-enable it for a
      native provider.
- [x] `AgentBridge.isToolUsable` (`:963-973`) — replace the hardcoded
      `return false` with `search.executor === 'client'`; delete the
      "deferred" comment once the descriptor expresses it.

### 3. Prompt parity

- [x] Add the missing native-channel rule ("emit the call through the function
      channel; never write a tool call as text/JSON in `content`") next to
      `formatToolsCompact`, applied whenever `functionChannel === 'native'`.
- [x] Keep `SEARCH_TURN_RULES` (`:79-96`) keyed by `executor`, and add a
      `client` entry; remove the `server-tools` wording that implies the model
      must not call functions.

### 4. Tests

- [x] `src/providers/__tests__/searchRequestComposition.test.ts` — rewrite as a
      provider matrix asserting, per profile: body `tools` shape, prompt-catalog
      presence, and the `search` / `search_enabled` flags.
- [x] `ProviderFactory.test.ts:152` — replace the `toolPolicy.mode` assertion
      with internal-consistency checks of the new descriptors.
- [x] New `src/providers/__tests__/toolRequestComposer.test.ts` — one case per
      `executor` value, including `server` + `coexistsWithFunctions` (functions
      and server tools in one array) and `client`.
- [x] `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` — pin that a
      turn carrying function tools **and** a search backend declares both in
      `tools[]` and still emits `reasoning_content` round-trip unchanged.
- [x] Golden check: no `getProviderProfile(...)`/provider-name branch decides
      tool shape outside `ToolRequestComposer` and `isToolUsable`.

## Acceptance criteria

- [ ] AC1 — `ProviderProfile` no longer exposes two switches for one fact:
      `toolPolicy.mode` and `transport.nativeToolCalls` are replaced by one
      `tooling` descriptor, and `getProviderCapabilities()` derives
      `nativeToolCalls` from it (evidence: file diff + `ProviderFactory.test.ts`).
- [ ] AC2 — A single `composeToolRequest()` is the only place that decides
      `bodyTools` / prompt catalog / search flags; `cliIntegration.ts`,
      `DeepSeekProvider` and `AgentBridge` contain no provider-name branch for
      tool shape (evidence: `search_files("getSearchBackend")` and a review of
      `cliIntegration.ts:1142-1179`).
- [ ] AC3 — `free-deepseek` behaviour is unchanged: no `tools` on the wire, JSON
      catalog injected, `search` + `search_enabled` sent only when the toggle is
      on (evidence: existing `FreeDeepSeekProvider` tests still green +
      composer matrix case).
- [ ] AC4 — Official `deepseek` with Search on declares function tools **and**
      `deepseek_web_search` / `deepseek_read_url` in `tools[]` in one request
      (evidence: `DeepSeekProvider.test.ts` body assertion).
- [ ] AC5 — A `native` provider never receives the text-JSON catalog; it receives
      the native-channel rule instead (evidence: `searchRequestComposition`
      matrix + `prepareMessages` unit test).
- [ ] AC6 — `web_search` visibility is descriptor-driven:
      `executor === 'client'` offers it, every other executor hides it
      (evidence: `AgentBridge.isToolUsable` diff + test).
- [ ] AC7 — Descriptors are validated at load; an inconsistent profile
      (e.g. `native` + `wireToolShape: 'none'`) fails a test rather than
      degrading at runtime (evidence: `ProviderFactory.test.ts`).
- [ ] AC8 — `tsc --noEmit`, the provider/composer jest suites and `sync:check`
      exit 0 (evidence: pasted output).

## Risks and non-goals

- **Non-goal:** changing the webview card model. T23 already pinned one Reasoning
  card + one result card per step; intermediate cards keep coming from
  `server_tool_calls[]` only.
- **Non-goal:** retiring the `proxy-sources` wording in docs wholesale; it is
  renamed to `executor: 'proxy'` in code and documented as such.
- **Risk:** `toolProtocolEnabled` is user-visible in the settings panel
  (`builtinSettings.ts:679`). It stays, but as an override that can only disable
  the catalog section for prompt-channel providers.
- **Risk:** history replay. `reasoning_content` and reconstructed `tool_calls`
  must keep travelling unchanged (`AgentBridge.ts:3282-3340`); the composer must
  not touch messages, only the request's tool fields.
- **Risk:** a provider that admits functions next to server tools may return a
  mixed reply. `DeepSeekProvider.toResponse` already surfaces `tool_calls` and
  `server_tool_calls` independently; no loop change is expected, but the T23
  tests must stay green.

## Log

### [2026-11-21] — Closed
- Replaced `toolPolicy` + `transport.nativeToolCalls` with one `tooling`
  descriptor (`functionChannel` / `wireToolShape`); `nativeToolCalls` is now
  derived in `getProviderCapabilities()` and the `mistral` contradiction is gone.
- Widened `search` to `executor: 'server' | 'proxy' | 'client' | 'none'` plus
  `coexistWithFunctions`; kept `getSearchBackend()` as the derived legacy view
  and `getTooling()` maps old `toolPolicy.mode` configs.
- Added `src/providers/ToolRequestComposer.ts` (`composeToolRequest`,
  `isWebSearchUsable`) and wired `CLI.callLLM`, `DeepSeekProvider`,
  `FreeDeepSeekProvider`, `ThreeDLlmProvider`, `AgentBridge.LLMAdapter` and
  `AgentBridge.isToolUsable` through it.
- Official `deepseek` now sends functions + `deepseek_web_search` /
  `deepseek_read_url` in one `tools[]`; prompt-channel providers send no `tools`
  at all and log once if a direct caller passes some.
- Prompt parity: `native` providers get `NATIVE_TOOL_CHANNEL_RULE` instead of the
  text-JSON catalog; `SEARCH_TURN_RULES` keyed by `executor` incl. `client`.
- Descriptor validation at module load (`validateProviderProfiles()`), asserted
  by `ProviderFactory.test.ts`.
- Tests: new `toolRequestComposer.test.ts`; rewritten
  `searchRequestComposition.test.ts`; updated `DeepSeekProvider.test.ts`,
  `FreeDeepSeekProvider.test.ts`, `serverSideSearch.test.ts`.
- Docs: README Providers section, changelog `(T24)`, `docs/architecture/tool-system.md`,
  `provider-vs-generic-split.md`, `flow-diagram.md`, `architecture-summary.md`,
  `docs/web-search-card.md`.
- Tags: no `@task:T24` left in `src`; the long-lived anchor is
  `@anchor:tooling-descriptor` (+ `@doc:README.md#providers`).
- Verified: `tsc --noEmit` exit 0; provider/composer/search suites green;
  `npm run sync:check` → `sync:check ok (… 23 tasks known)`.
- Pre-existing, out of scope: `no-provider-name-branches.test.ts` fails on
  `builtinSettings.ts:104-107` base-URL defaults that already failed at `HEAD`.

### [2026-11-21] — Created
- scaffolded with `scripts/task-new.js`, then filled from the T23 root-cause
  analysis
- mapped every current switch to its readers before planning (table in `## Goal`)
- chose two orthogonal descriptors (`functionChannel` + `wireToolShape`, and
  `executor` + `coexistsWithFunctions`) over one enum per provider, because
  Mistral/DeepSeek/OpenAI and free-deepseek differ on *both* axes independently
- confirmed against the DeepSeek API docs that functions and server tools may
  share `tools[]`, which is the behaviour the current `DeepSeekProvider` branch
  forbids
- no code changes yet; `@task:T24` tags will be planted at each touch point when
  implementation starts

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [x] build green
- [x] `@task:T24` removed from src
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T24)` bullet added
- [x] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
