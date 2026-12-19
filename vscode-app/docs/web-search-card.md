# Web Search Card — Design & Implementation Doc

Status: **IMPLEMENTED** — client-side `web_search` tool (Exa/Parallel) offered by
providers whose `providerCapabilities.search.executor` is `client`, with
`sources` flowing end-to-end from the tool result to the search card.

## 1. Goal

Make web-search activity visible in the agent tab as a dedicated **tool card**,
for providers that run search client-side (`executor: client`). The client owns
the Exa/Parallel call, the model calls `web_search` like any other tool, and the
result's `sources` render in the card.

Server-side backends (`proxy`: FreeDeepSeek/3dllm, `server`: official DeepSeek)
keep their own paths (search baked into answer text / server-tool declarations)
and do **not** get the client `web_search` tool offered.

## 2. Provider gating (single source of truth)

Search support is profile data, not a provider-name branch. The declarative
descriptor on `ProviderProfile.search` (`{ executor, serverTools?,
coexistWithFunctions? }`) is resolved by `getSearchExecutor(profile)`:

| executor | who searches | client `web_search` tool | keys via |
|----------|-------------|--------------------------|----------|
| `proxy` | proxy bakes result into answer | hidden | settings search flags |
| `server` | provider API runs server tools | hidden | settings search flags |
| `client` | client runs Exa/Parallel | offered as a real tool | `secrets.yaml` / `i2vision.webSearchApiKey` |
| `none` | nobody | hidden | — |

`AgentBridge.isToolUsable()` consults `isWebSearchUsable(profile)` (=
`executor === 'client'`) so only client-search providers get `web_search` in
their tool catalog. `composeToolRequest()` (`ToolRequestComposer.ts`) composes
the request shape once from profile facts.

## 3. Client-side `web_search` tool

- `src/agent/tools/builtin/WebSearchTool.ts` — `ToolDefinition` named
  `web_search`, `category: 'search'`, real Exa/Parallel executor. Returns
  `{ result, sources }` where `sources` is `SearchSource[]` (title, url,
  snippet).
- Registered in `AgentBridge` via `this.toolRegistry.registerAll(webSearchTools)`.
- `ToolCardConfig.ts` `'web_search'` entry: markdown, expanded, `showArgs: true`
  (renders the query), `showDuration: true`.
- `ToolResult` (`ToolTypes.ts`) carries `sources?: SearchSource[]`.
- `getWebSearchApiKey(context)` resolves the key: provider profile's
  `capabilities.search.apiKey` (loaded from `secrets.yaml` via the overlay
  merge) → `getSecret('<provider>.search.apiKey')` (general secrets store) →
  global `i2vision.webSearchApiKey` VS Code setting.

## 4. Secrets (`secrets.yaml`)

`.vscode/i2vision/providers/secrets.yaml` (gitignored via `.vscode/`) holds
provider API keys keyed by provider id:

```yaml
# .vscode/i2vision/providers/secrets.yaml — gitignored, safe for secrets
kilo:
  providerCapabilities:
    search:
      provider: exa
      apiKey: "<exa key>"

atria:
  providerCapabilities:
    search:
      provider: exa
      apiKey: "<exa key>"
```

`ProviderCapabilitiesConfigLoader.loadSecrets()` walks `secrets.yaml`:
- Any `providerCapabilities` subtree under a provider id is merged into that
  provider's capability overlay (so `profile.capabilities.search.apiKey` is
  populated).
- Every leaf is also stored in the general secret store via
  `providerCapabilityRegistry.setSecret(dottedPath, value)`.
- `ProviderCapabilityRegistry.getSecret(path)` reads any dotted path
  (`kilo.search.apiKey`, `atria.search.apiKey`) for general-purpose lookup.

## 5. `sources` flow end-to-end

`ToolPipeline.executeTool()` returns `ToolResult { result, error, sources }`
and threads `sources` through compression, dedup, validation, retry and error
paths. `AgentBridge` yields `tool_call_completed` with `sources`; the webview
(`agent-tab.html`) maps `tool_start`/`tool_complete` to `appendToolCard` /
`updateToolCard` with `sourcesOverride`, so the search card transitions from
`running` → `done` and renders `- <title>: <url> — <snippet>` source lines.

## 6. Files

| File | Role |
|------|------|
| `resources/providers/kilo.yaml` | base: `providerCapabilities.search.executor: client`, `provider: exa` |
| `resources/providers/atria.yaml` | base: `providerCapabilities.search.executor: client`, `provider: exa` |
| `.vscode/i2vision/providers/secrets.yaml` | gitignored keys for kilo + atria |
| `src/providers/ProviderCapabilitiesConfigLoader.ts` | loads YAML overlays + `secrets.yaml` |
| `src/providers/ProviderCapabilityRegistry.ts` | overlay registry + general secret store (`getSecret`) |
| `src/providers/ToolRequestComposer.ts` | `isWebSearchUsable()`, `composeToolRequest()` search shape |
| `src/agent/tools/builtin/WebSearchTool.ts` | Exa/Parallel `web_search` executor, returns `{ result, sources }` |
| `src/agent/AgentBridge.ToolPipeline.ts` | threads `sources` through `ToolResult` |
| `src/agent/AgentBridge.ts` | `tool_call_completed` yields `sources` |
| `src/agent/tools/ToolTypes.ts` | `ToolResult.sources?`, `SearchSource` interface |
| `resources/agent-tab.html` | `appendToolCard`/`updateToolCard` render sources |
| `vscode-app/README.md` | provider table + web-search executor docs |
| `vscode-app/CHANGELOG.md` | behaviour entries |

## 7. Tests

`tsc --noEmit` clean. `secrets.yaml` and provider YAMLs parse with `js-yaml`.
No dedicated unit test yet for `getSecret`/`loadSecrets` — add under
`src/providers/__tests__/` following `providerCapabilityOverlay.test.ts` if
desired.

## 8. Rollout

- Add/confirm `providerCapabilities.search.executor: client` + `provider: exa`
  in the provider's base YAML.
- Put the Exa/Parallel key in `.vscode/i2vision/providers/secrets.yaml` under
  the provider id, or set the global `i2vision.webSearchApiKey` setting.
- Reload the window so the compiled `out/` picks up the new loader + YAML.
- Enable Search in the agent tab footer; ask a question needing current info.
  The `web_search` card should transition to `done` with sources.
