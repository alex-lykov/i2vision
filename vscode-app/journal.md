# Project journal

Append-only history. Newest entries at the top. Never rewrite past entries
(use `git revert` if a record is wrong, don't edit it).

Format:

```
## YYYY-MM-DD — TNNN: short title
- Outcome: ...

## 2026-12-19 — Atria client web search + general secrets.yaml
- Outcome: enabled client-side web_search (Exa) for Atria by setting
  `providerCapabilities.search.executor: client` + `provider: exa` in
  `resources/providers/atria.yaml` (plus top-level/model-level `webSearch: true`
  for consistency). `web_search` is offered despite not being in the
  `custom.tools` allowlist because `AgentBridge.isToolUsable()` special-cases it
  to the provider executor. Consolidated per-provider API-key overrides into a
  single gitignored `.vscode/i2vision/providers/secrets.yaml` keyed by provider
  id (kilo + atria Exa keys). `ProviderCapabilitiesConfigLoader.loadSecrets()`
  walks secrets.yaml into both the general secret store
  (`providerCapabilityRegistry.getSecret(path)`) and the matching provider's
  capability overlay (`providerCapabilities.search.apiKey`).
  `ProviderCapabilityRegistry` gained `setSecret`/`getSecret` dotted-path API.
  `WebSearchTool.getWebSearchApiKey` resolves profile key → `getSecret()` →
  global `i2vision.webSearchApiKey`. Rebuilt `out/` so the live extension picks
  up the new YAML + loader. `tsc --noEmit` clean. Runtime verified: atria
  session offers `web_search`, Exa returns real results with sources, search
  card transitions running → done.
- Commit: 0596846 (secrets refactor), bb508d1 (atria client search)
- Key decision: ...
- Commit: <sha>
- Task: tasks/done/TNNN-slug.md
```

---

<!-- new entries below this line, newest first -->

## 2026-12-14 — T50: Guard BELIEF_REVISION text-only completion (nudge instead of silent COMPLETE)
- Outcome: A markerless text-only reply in BELIEF_REVISION while force-action is active no longer ends the turn as COMPLETE. The transition now requires a `FINAL ANSWER` marker (or inactive force-action, preserving normal summarization); otherwise a new self-loop holds BELIEF_REVISION, increments `consecutiveTextOnly`, and the bridge's existing default text-only nudge fires — repeats escalate through the global hard-stop at 4.
- Key decision: Marker, not length, gates completion (the triggering off-task prose was 630 chars). Bounded side-effect accepted: acted-then-summarized without marker under force-action costs one corrective nudge turn. No bridge change needed — the fallthrough to the line-3530 nudge already existed; the state machine was short-circuiting it.
- Commit: pending (implementation left uncommitted for owner review)
- Task: tasks/done/T50-belief-revision-textonly-guard.md

## 2026-12-14 — T49: Add Kilo Gateway as a keyless-capable free provider (Auto Free route)
- Outcome: The extension gains a 10th provider — the Kilo Gateway itself. Unlike direct OpenRouter (T47), which 401s keyless chat calls, the gateway accepts keyless calls for free models (auth docs: `Authorization` required "unless free model"; verified live 2026-12-14 — keyless `kilo-auto/free` is served by `meta/muse-ember-1.1:free` at cost 0). Selecting `kilo` + `kilo-auto/free` reproduces the Kilo Auto Free experience with no key at all; a Kilo API key (settings or `KILO_API_KEY`) is sent only when configured, for paid models.
- Key decision: Same data-driven wiring as T47/T48 (`bearer-optional` in `resources/providers/kilo.yaml`, registry-resolved in both transports) — the only difference between the two providers is the endpoint and the gateway's keyless policy. The T48 401 hint was generalized (dropped the hardcoded openrouter.ai URL) so it stays correct for both.
- Commit: `dcc4373` feat(T48,T49): keyless-capable OpenRouter auth + Kilo Gateway provider
- Task: tasks/done/T49-add-kilo-gateway-provider.md

## 2026-12-14 — T48: OpenRouter key is optional (keyless free models)
- Outcome: Selecting `openrouter` with no key configured no longer fails fast in either transport. `auth.type: bearer-optional` in the YAML drives it data-wise: the factory (`authOptional` in `OpenAIRequestDefaults`) and the HTTP shim both tolerate an empty key and send `Authorization` only when a key exists; the shim still throws for other keyed providers. The Settings UI keeps showing the key field (`authRequired` stays true) for paid models.
- Key decision: Verified upstream first — keyless `chat/completions` currently 401s ("No cookie auth credentials found", 2026-12-14) while `GET /models` works keyless, so keyless is the supported configuration but a free account key remains the reliable setup. No `providerType === 'openrouter'` branch: behaviour keys on the registry auth type.
- Commit: `dcc4373` feat(T48,T49): keyless-capable OpenRouter auth + Kilo Gateway provider
- Task: tasks/done/T48-openrouter-keyless-auth.md

## 2026-12-14 — T47: Add OpenRouter as a first-class provider
- Outcome: The extension gains a 9th provider — the OpenAI-compatible OpenRouter gateway behind Kilo's free tier. Users select `openrouter` in the agent tab and the picker offers 11 free (`:free`), tool-capable models verified live against `GET https://openrouter.ai/api/v1/models` (`meta/muse-ember-1.1:free` default). The key resolves from `providers.openrouter.authentication.apiKey` or `OPENROUTER_API_KEY`; definition lives in `resources/providers/openrouter.yaml` (`openAi: true`, schema-validated).
- Key decision: Mirror `atria` exactly (registry YAML + profile + factory/shared transport + shim maps) instead of a new transport — `openAi: true` reuses bearer auth, `/chat/completions`, native tool calls and thinking-object normalization. Free model ids carry their own colon (`vendor/model:free`), so the composite-split seams (`bareModelId`, `splitProviderModelId`, generic `provider:model` fallback) now treat a `/`-or-`.`-bearing prefix as a bare id instead of stripping a provider prefix.
- Commit: `1bf7242` feat(T47): add OpenRouter provider (Kilo free-tier gateway)
- Task: tasks/done/T47-add-openrouter-provider.md

## 2026-12-13 — T46: Cap structured history tool-round replay (59-call mega round)
- Outcome: Resumed prompts no longer replay a 59-call historical mega-batch (~120k chars of results) as 59 `tool` messages on every iteration. `assembleHistory` keeps the first 12 calls of a round structured (deduplicated by name+args) and renders the excess as assistant text excerpts (name + args + 240-char result excerpt).
- Key decision: The block was protocol-valid — the defect was unbounded replay size (resumed compaction skipped, 512k token budget never trips). Cap at history assembly only; live fresh rounds stay full so the immediate next iteration keeps the grounding it just earned. (`@anchor:history-tool-round-cap`)
- Verified: `historyContinuation.test.ts` + `toolMessageOrder.test.ts` 27/27 green (2 new T46 cases); `tsc --noEmit` exit 0.
- Commit: `2470cc1` fix(agent): cap structured tool-round replay in resumed history (T46)
- Task: tasks/done/T46-history-tool-round-cap.md

## 2026-12-13 — T45: HTTP shim stream mismatch (SSE body parsed as JSON)
- Outcome: A deliberately non-streaming iteration (narration recovery / stream-timeout fallback) no longer fails with `Unexpected token 'd', "data: {..." is not valid JSON`. `callHTTPProvider` drives the wire `stream` flag and the parser branch from one `effectiveStream` decision, and sniffs the actual response content-type/body.
- Key decision: Settings `stream:false` pins streaming off; an explicit per-request `stream` otherwise wins so AgentBridge's forced non-streaming fallbacks reach the wire; the settings value (`true` or legacy `{idleTimeoutMs}` object) is the default. This preserves the T44 narration-recovery path that a symmetric profile-pin (OpenAIProvider style) would defeat. Belt-and-suspenders: `text/event-stream`/`data:` bodies parse as SSE even on non-streaming requests, JSON bodies parse as JSON even on streaming requests (`@anchor:stream-toggle`, `@anchor:stream-response-sniff`).
- Verified: tsc green; `atriaSseToolCalls.test.ts` 7/7 (4 new T45 cases); `selectedModelRouting` + `OpenAIProvider` green; `providerSettingsReconcile` single failure confirmed pre-existing via stash A/B.
- Commit: `b2e672a` fix(agent): HTTP shim stream mismatch - SSE body parsed as JSON (T45)
- Task: tasks/done/T45-http-shim-stream-mismatch-sse-parsed-as-json.md

## 2026-12-13 — T44: Atria empty-argument tool calls + reasoning-only loop
- Outcome: Resumed Atria sessions no longer emit name-only `{}` tool calls; reasoning-only streaks recover in one non-streaming retry instead of 5 empty responses; `reasoning_effort` from settings reaches the wire.
- Key decision: Root cause was extension-side, not the gateway (raw SSE probed standard): `AgentTabManager` persisted every call with `args:{}`, `assembleHistory` re-emitted `"{}"` structured calls, the dedup pass never filtered execution, and `getProviderConfig()` omitted the `providers` map so all model switches read undefined. Fixes: real args on completion chunks + started/completed pairing, argument-less history as text, executed dedup list, malformed-batch corrective nudge (cap 3), narration recovery (one non-streaming iteration + leave COMPLETE), nudge de-stacking, shared SSE accumulation (`@anchor:sse-tool-accumulation`), `providers` in provider config + `reasoning_effort` forwarding (`@anchor:reasoning-effort-forward`). `tool_choice:"required"` deliberately unused — the gateway answers it with an unbounded parallel-call stream (probed).
- Verified: tsc green; jest targeted suites green (full suite: same 5 pre-existing failing suites as baseline — `providerSettingsReconcile`, `settingsReconcile`, `searchRequestComposition`, `serverSideSearch`, `toolRequestComposer`); live capture through compiled CLI against the real gateway (history renders as text, proper arguments returned, `reasoning_effort: low` on wire).
- Commit: `fix(agent): Atria empty-argument tool calls + reasoning-only loop (T44)`
- Task: tasks/done/T44-atria-tool-args-loss-and-reasoning-only-loop.md

## 2026-12-07 — T40: State machine COMPLETE dead-end fix (force action mode)
- Outcome: state machine reached COMPLETE after read-only exploration (11+ iterations) and never transitioned back to ACTION, leaving the model with only read tools and no way to apply edits. Changes:
  - Added `forceActionMode` flag to `StateContext`; `getToolFilter()` returns `action_only` when COMPLETE+forceActionMode instead of `read_only`.
  - Added four `COMPLETE → ACTION` transitions (guarded by `forceActionMode`) for events: `TOOL_CALLS_RECEIVED`, `TEXT_ONLY`, `REASONING`, `PLAN_ONLY`.
  - Lowered `MAX_EXPLORATION_TURNS` from 12 → 8.
  - `AgentBridge` enables force action mode at exploration threshold (4 for action tasks, 15 for explore tasks) via `_setForceActionMode()` helper syncing bridge + state machine.
  - Search dedup already present via `SearchCache.findSimilarSearch()`.
  - Unit tests cover COMPLETE→ACTION transitions, tool filter, exploration cap constant.
  - Implementation: `src/agent/AgentStateMachine.ts`, `src/agent/AgentBridge.ts`, `src/agent/__tests__/AgentStateMachine.test.ts`.
- Key decision: force action mode is triggered by exploration cap threshold, not by the state machine itself; this keeps the FSM decoupled from policy while the bridge encodes the "enough exploration" heuristic.
- Commit: <sha>
- Task: tasks/done/T40-state-machine-deep-revision-exploration-action-pipeline-comp.md

## 2026-12-06 — T39c: Correct atria search (none) + fix openAi flag fallback
- Outcome: runtime testing proved atria's API ignores `search_enabled` — the earlier `executor: proxy` "fix" made the UI offer a search toggle the backend cannot honour, so the model was told "WEB SEARCH IS ON" but got no results and hallucinated. Reverted `atria.yaml` to a self-consistent state: `capabilities.webSearch: false`, model-level `webSearch: false`, `providerCapabilities.search.executor: none`. Also fixed the recurring `400 thinking.type is required`: `createProviderForProvider()` now sets `httpConfig.openAi = true` unconditionally for every provider reaching that path (atria + custom open-compatible), so the thinking-object normalization runs even when the registry lookup returns null. Added `maxOutputTokens: 65536` to the Atria-Dawn model options per the Oct-2026 release spec.
- Key decision: atria has no web search (text-only model); the search toggle stays disabled. `nativeToolCalls` stays `false` / `tooling.mode: prompt` because the gateway returns tool calls as text-JSON in the reply, not native `tool_calls`.
- Commit: 9b01b80
- Task: tasks/done/T39-align-provider-config-syncing-mechanism.md

## 2026-12-06 — T39b: YAML→Settings default sync + footer search toggle
- Outcome: two remaining sync gaps closed. (1) `reconcileProviderSettings()` now defaults `searchEnabled`/`thinkingEnabled` from the merged YAML capabilities (`search.executor` and `reasoning.supported`) instead of hardcoding `false`, so the Settings UI reflects provider intent on first run and after clearing a block. (2) `resources/agent-tab.html` `populateModelDropdown()` no longer hardcodes the search toggle to `false`; it derives `searchSupported` from `capabilities.search.executor` (falling back to the static `TOGGLE_SUPPORT` snapshot), so the agent-tab footer search toggle finally honours the YAML overlay for atria (`proxy`) and free-deepseek.
- Key decision: the YAML providerCapabilities overlay is now the single source for BOTH the Settings default (via reconcile) and the footer toggle (via the `provider_changed` capabilities message); the settings file only stores the user's runtime overrides, never a provider's capability declaration.
- Commit: 735c414, 1ad09c9
- Task: tasks/done/T39-align-provider-config-syncing-mechanism.md

## 2026-12-06 — T39: Align provider config syncing mechanism
- Outcome: atria now syncs config across YAML definitions, Settings UI and agent-tab footer — `capabilities.webSearch: true` is paired with `providerCapabilities.search.executor: proxy`, the openAi thinking payload is normalized to always carry a `type` field (fixing the atria `400 thinking.type is required` error), and the YAML overlay merge runs on every `getProviderProfile()` read.
- Key decision: the overlay merge (via `applyProviderOverlay()` / `ProviderCapabilitiesConfigLoader`) is the source the UI reads; the Settings UI keeps writing `providers.<id>.model.*` runtime switches, and the YAML `capabilities.webSearch` declaration is documented as needing to stay aligned with `providerCapabilities.search.executor`.
- Commit: ddb8258, 30731a9, b5d11d2
- Task: tasks/done/T39-align-provider-config-syncing-mechanism.md

## 2026-12-05 — T38: Decouple atria into a separate provider
- Outcome: Atria-Dawn is now a fully standalone provider driven by a data-driven `openAi` flag instead of hardcoded `providerType === 'atria'` / `providerId === 'atria'` branches. An `openAi?: boolean` field was added to `ProviderDefinition`/`RuntimeProviderConfig`/`_schema.json` and set `true` in `resources/providers/atria.yaml`. `ProviderFactory.createOpenAICompatibleProvider` now merges `case 'atria'` into `case 'openai'` and keys all atria-specific behavior (base URL default, vision default) on `registryConfig?.openAi` instead of `providerId === 'atria'`. `cliIntegration.ts` resolves `config.openAi` from the registry and gates the thinking-object normalization on it instead of `providerType === 'atria'`. Verified: no `=== 'atria'` / `providerId === 'atria'` branches remain in `src`; `tsc --noEmit` passes.
- Key decision: Keep atria on its existing generic HTTP-shim transport (non-streaming, text-JSON tool channel) rather than migrating it to OpenAIProvider — the `openAi` flag only reuses OpenAI wire-protocol *logic* (auth header, `/chat/completions` transport shape, thinking-object normalization), not the full OpenAIProvider transport, so atria's contract is unchanged.
- Commit: f557c55, 6cc3601
- Task: tasks/T38-decouple-atria-into-separate-provider.md

## 2026-12-05 — T37: Refactor provider config — eliminate hardcoded provider cases
- Outcome: Core Atria 401 invalid-API-key fix delivered. Generic `PROVIDER_API_KEY_FIELDS` map + `resolveProviderApiKey()` helper forwards resolved keys to HTTP shim; `getProviderConfig()` uses `??` to preserve empty keys; `callHTTPProvider()` fails fast when key missing; baseUrl resolved generically from flat config fields; per-provider `if (providerType === '...')` branches collapsed into single generic code path across `cliIntegration.ts`, `ProviderFactory.ts`, `SessionManager.ts`. `src/cliIntegration.ts:createProviderForProvider` forward `config[<id>ApiKey]`, `src/cliIntegration.ts:callHTTPProvider` generic `Authorization: Bearer <key>` header + fail-fast guard.
- Key decision: Credentials live in `.vscode/i2-vision-settings.json` → `providers.<id>.authentication.apiKey` (env var fallback), never shipped YAML. Left incomplete plan items as `[ ]` in the task file (getCapabilities profile lookup, atria thinking quirk, ProviderFactory legacy fallback chains) since they require separate YAML-loading machinery and risk regressions; all reverted changes were already documented with TSC pass verified.
- Commit: pending
- Task: tasks/done/T37-refactor-provider-config-eliminate-hardcoded-cases.md

## 2026-12-02 — T36: Free-DeepSeek boolean reasoning toggle
- Outcome: Free-DeepSeek now exposes a simple Reasoning on/off toggle instead of effort levels (low/high/max). A new YAML-managed capability overlay at `resources/provider-capabilities/free-deepseek.yaml` declares `capabilities.reasoning.supported: true` with no `allowedEfforts`/`defaultEffort`, so the merged profile carries reasoning as boolean-only. The agent tab reads this via `buildToggleSupport()` (`reasoningEffortSupported` flag) and hides the reasoning-effort dropdown for providers with no effort list, showing just the Reasoning toggle instead. The UI change is transparent to existing tasks — the model continues using `thinking_enabled` as before, but the UI now only shows the toggle without an effort dropdown. Implementation: `resources/provider-capabilities/free-deepseek.yaml` (new), `src/agent/AgentTabManager.ts` (`buildToggleSupport`), `resources/agent-tab.html` (effort dropdown gating).
- Key decision: The YAML overlay declares only what it manages; everything else keeps the TypeScript default. The `buildToggleSupport()` function now computes `reasoningEffortSupported` from the presence of `allowedEfforts`, and the webview gates the effort dropdown on that flag in three places (startup, toggle handler, `thinking_changed` handler).
- Commit: pending
- Task: tasks/T36-free-deepseek-boolean-reasoning.md

## 2026-12-01 — T35: Atria-Dawn text-JSON tool-call contract
- Outcome: Atria-Dawn (openai provider, per-model `nativeToolCalls=false`) was told to use the native `tool_calls` field while `AgentBridge.parseToolCallsFromText` parses tool calls from reply text, so the model narrated instead of acting. `openai.yaml` `toolCallingFormat`/`behavioralRules` (and the `ProviderPromptConfigLoader` openai default) now specify a single text-JSON object (`{"name":...,"arguments":{...}}`, no fences/DSML, `FINAL ANSWER:` when done). REASONING/PLAN_ONLY/default text-only nudges in `AgentBridge` now carry the exact JSON shape + offered tool names (`getOfferedToolNames`).
- Key decision: Keep the misbehavior nudge JSON-example-free (T10 anti-mirror-loop) and channel-agnostic; only the prompt and the actionable nudges carry the literal JSON shape. `atria.yaml` documents the transport with `@anchor:atria-text-json-tool-calls`.
- Commit: 4361e41
- Task: tasks/done/T35-atria-dawn-force-text-json-tool-calls-not-native-prompt-mis.md

## 2026-11-26 — T28: Declarative provider capabilities (reasoning, vision, custom params)
- Outcome: Added `ProviderProfile.capabilities` as single source of truth for what each provider/model supports (reasoning effort levels, vision, custom gateway params). Updated all 7 provider profiles with structured capabilities. Settings reconciliation now validates `reasoningEffort`/`vision`/custom params against declared capabilities. Agent tab UI dynamically shows/hides/enables controls based on capabilities: Reasoning toggle, Effort dropdown (filtered to allowed values), Vision checkbox (per-model overrides). Removed deprecated `supportsThinking` in favor of `capabilities.reasoning.supported`.
- Key decision: Capabilities are declarative and model-aware (via `modelOverrides`), driving UI generation, settings validation, and provider request building from one place. `AgentTabManager` sends capabilities in `provider_changed`/`models_list` messages; webview reads them dynamically.
- Commit: <sha>
- Task: tasks/done/T28-declarative-provider-capabilities-reasoning-vision-custom-params.md

## 2026-11-26 — T27: DeepSeek reasoning effort, vision, auto-enable with tools
- Outcome: Exposed all user-controllable DeepSeek official API parameters in the agent-tab UI. Renamed "Thinking" → "Reasoning" (matches API terminology), added Reasoning Effort dropdown (low/high/max, visible when Reasoning ON), and Vision checkbox (deepseek-flash only). Fixed critical 400 bug: provider now auto-enables thinking mode when tools are present (API requirement), sends default `reasoning_effort: 'high'`, only sends `thinking: disabled` when no tools + explicit user disable.
- Key decision: Auto-enable logic lives in DeepSeekProvider.callAPI() - respects explicit user choice only when no tools present. UI controls wired through MVVM: toggle → settings JSON → provider profile → API request body.
- Commit: 8c4d137
- Task: tasks/done/T27-deepseek-official-api-reasoning-effort-vision-ui-controls.md

## 2026-11-21 — T24: one tool descriptor, one composer
- Outcome: how tools and search travel is now declared as facts on
  `ProviderProfile` (`tooling.functionChannel` / `wireToolShape`,
  `search.executor` / `coexistWithFunctions`) and resolved once by
  `composeToolRequest()` in `src/providers/ToolRequestComposer.ts`. `CLI.callLLM`,
  `DeepSeekProvider`, the proxy providers and `AgentBridge.LLMAdapter` read that
  result instead of re-deriving it.
- Behaviour: a native provider (`mistral`, `deepseek`, `openai`) gets the
  function channel plus the "never write a call as text" rule, not the JSON
  catalog. Official `deepseek` with Search on sends functions **and**
  `deepseek_web_search` / `deepseek_read_url` in one `tools[]` (the documented
  400 only targets other server tools). Prompt providers send no `tools` at all.
  `web_search` is offered only by a `client` executor.
- Key decision: keep `getSearchBackend()` and `getTooling()` fallbacks so
  hand-built profiles and old configs keep working, but make the new descriptors
  authoritative and validate them at module load.
- Tests: new `toolRequestComposer.test.ts`, rewritten matrix in
  `searchRequestComposition.test.ts`, provider suites updated.
- Pre-existing failure left alone: `no-provider-name-branches.test.ts` fails on
  `builtinSettings.ts` base-URL defaults that already failed at `HEAD`.
- Task: tasks/done/T24-refactor-provider-tooling-into-declarative-descriptors-with.md

## 2026-11-21 — T22: the agent-tab picker reads the settings JSON again
- Outcome: an OpenAI-compatible provider now offers exactly the model ids its
  `providers.<id>.modelProfiles` declares, instead of the six built-in
  `gpt-4o` / `gpt-4o-mini` / `gpt-4-turbo` / `gpt-3.5-turbo` / `o1` / `o1-mini`
  entries in `PROVIDER_PROFILES.openai.models`. The same function feeds
  `changeProvider()`, so a switch to `openai` now picks its default model from
  the declared list too.
- Root cause: `AgentTabManager.fetchProviderModels()` gated the JSON branch on
  `Array.isArray(providerConfig.modelProfiles)`, while T20 made the field legal
  as an array *or* a JSON string. A string value skipped the branch without
  throwing, left the collected list empty, and fell through silently to the
  hardcoded profile list. Reproduced with a temporary test: array → declared
  ids, string → the six hardcoded ids.
- Also found: the block was read through
  `vscode.extensions.getExtension('i2vision')` — the publisher id, so it
  returned `undefined` — and a second `getInstance()`; it only worked because
  the tab manager's constructor had already created the singleton.
- Saw the shipped `out/agent/AgentTabManager.js` carrying a `parseModelProfiles`
  variant that the committed `src` did not have, so a rebuild would have
  reintroduced the bug; `out/` is now rebuilt from source.
- Key decision: parse the field with the same `parseModelProfiles()` helper the
  Settings view uses, read it from `this.settingsManager`, de-duplicate the ids,
  and log when a declared-but-unreadable block falls back to the profile list
  instead of falling back silently.
- Commit: fab1e3c
- Task: tasks/done/T22-agent-tab-model-picker-reads-modelprofiles-as-array-or-json.md

## 2026-11-19 — T21: a tool call reaches its handler as flat arguments
- Outcome: every tool call is normalized before a handler sees it. Whether the
  payload arrives as an object, a JSON string, or a single
  `arguments`/`args`/`input` key holding either, `AgentBridge`
  (`normalizeToolArguments`) flattens it to a plain object; non-object input
  becomes `{}` instead of crashing the handler. Applied on the streamed chunk,
  both non-streaming response paths, the text-parser output before dedupe,
  `parseDSMLToolCalls()` and the assistant `tool_calls` history reconstruction,
  so the wrapper is neither executed nor round-tripped into the next turn.
- Root cause: `parseDSMLToolCalls()` unwrapped a wrapper key only when its value
  was a non-array object, only Strategy 4 had an inline unwrap, and the
  streamed/non-streaming provider paths had none — so
  `{"arguments":"{\"path\":...}"}` reached `list_directory`, which failed every
  attempt with `The "path" argument must be of type string. Received undefined`.
  A live probe confirmed the proxy emits the correct
  `function.arguments = "{\"path\":\"vscode-app/src\",\"recursive\":true}"`, so
  the corruption was entirely inside the extension.
- Key decision: one static normalizer with a bounded unwrap depth, called at
  every boundary where a tool call becomes an execution candidate (and once
  more for history), instead of patching each parser strategy separately.
- Commit: a0f2818
- Task: tasks/done/T21-streamed-tool-calls-reach-handlers-with-double-encoded-argum.md

## 2026-11-19 — T20: the settings JSON follows the provider profiles
- Outcome: `.vscode/i2-vision-settings.json` is reconciled against
  `PROVIDER_PROFILES` when the settings store loads it (and after an external
  edit). A stored `providers.<id>.model.model` follows `staleModelAliases`,
  falls back to `defaultModel` when the profile does not serve it, a stale id
  inside `modelProfiles` is migrated (array or JSON string), and a missing
  model block is filled from the profile. Only the model block and a stale
  `modelProfiles` change; unknown providers, the `rateLimiting` block and every
  other user field are preserved, and the file is rewritten only when
  something actually changed. The panel's model `<select>` now reads
  `modelProfiles` given as a JSON string and keeps the stored id selectable.
- Root cause: the JSON is the second place a provider's model is declared, and
  no code ever wrote back to it — the stale-id repair in `LocalAgentProvider`
  only rewrites `.vision-ai/*-agent.yaml`. After T19 the workspace file still
  pinned `free-deepseek` to `deepseek-chat`, an id the proxy now accepts only
  as a deprecated alias, so the panel and the runtime disagreed with the
  profile.
- Key decision: reconciliation is a pure function beside the profiles
  (`reconcileProviderSettings`) and the store is its only caller, so the UI,
  the JSON and the runtime all derive from one inventory. `rateLimiting` is
  explicitly out of scope: `free-deepseek` is the only provider whose
  rate-limit values have a live effect (`ProviderRateLimiter`).
- Commit: pending
- Task: tasks/T20-align-provider-settings-json-with-the-provider-profiles.md

## 2026-11-19 — T19: free-deepseek is one model again, options stay options
- Outcome: the Model selector for `free-deepseek` lists exactly
  `deepseek-v4.1-flash`; `FreeDeepSeekProvider` sends that id unchanged with
  `thinking` / `search` / `vision` as request flags (plus the `*_enabled`
  mirrors and the `options` block). Agent turns now build that provider through
  `ProviderFactory` instead of the generic HTTP shim. `3dllm` keeps its alias
  scheme.
- Root cause: commit `165b33a` (which superseded T15) replaced T14's
  single-model profile with the proxy alias ids (`deepseek-chat`,
  `deepseek-v4-pro`) and taught the provider to re-alias them through a
  `mode: flash | expert` option. The dropdown reads `profile.models` verbatim,
  so the alias axis came back, and "pro" silently forced the retired Expert
  tier. The transport also fell back to the provider-wide `deepseek-v4-pro`
  default, which is why switching provider looked like switching models.
- Key decision: the proxy's single-model build is the contract the extension
  speaks; the legacy alias ids survive only as input presets / migrations and
  are never sent. The transport for free-deepseek goes through
  `ProviderFactory`, so the UI pick and a YAML config obey one implementation.
- Commit: c6271f6
- Task: tasks/done/T19-restore-the-single-model-contract-for-the-free-deepseek-prov.md

## 2026-11-19 — T18: a follow-up turn carries the replies it already gave
- Outcome: the history pass (`AgentBridge.assembleHistory`) keeps every answer
  next to its question — only an assistant message with no text is dropped, and
  earlier tool rounds collapse into one assistant turn. Once a conversation's
  first call carried its history, `promptCompacted` makes later turns send only
  the new input (`History not injected: provider session already holds N earlier
  turn(s)`); a fresh conversation resets it. A continuation carrying no system
  message resets the cached prompt parts, and a tool-less conversation longer
  than 16 messages is trimmed to its newest turns starting on a user turn.
- Root cause: the history pass skipped every assistant message without tool
  calls, so a text-only session reached the model as nothing but user prompts;
  "go on" was appended after the stale request text, the model re-planned that
  request on every turn and spent its 10-iteration budget without a tool call.
- Key decision: the provider session, not the message array, is what carries
  earlier turns once the conversation is established — replaying history into a
  session that already holds it pairs every answer with a second copy of itself.
- Verification: `tsc --noEmit` exit 0; `npm run compile` green; jest
  `historyContinuation` 7/7, `selectedModelRouting` + `toolMessageOrder` +
  `searchRequestComposition` 37/37; `sync:check` ok.
- Commit: see `commits:` in the task file
- Task: tasks/done/T18-a-follow-up-turn-carries-the-replies-it-already-gave.md

## 2026-11-18 — T17: thinking, web search and streaming are real switches
- Outcome: `Providers → <provider> → Model` shows **Thinking**, **Enable Web
  Search** and **Enable Streaming** for every provider (`providers.<id>.model.
  thinkingEnabled|searchEnabled|stream`), and a `modelProfiles[]` entry may pin
  `stream` / `searchEnabled` / `thinkingEnabled` / `maxOutputTokens` for its own
  models. `CLI.createProviderFromConfig()` merges them with the profile value
  winning, `ProviderFactory` passes them to `OpenAIProvider` as request defaults,
  and the body now takes `stream`, `enable_thinking` and `max_tokens` from them.
- Key decision: the profile is the unit of truth for a request shape, not the
  provider — one `openai` provider fronts api.openai.com and a MaaS gateway whose
  tolerance for streaming, thinking and search differs per model, so a
  provider-level switch is only the fallback. Search has no client backend for
  `openai`, so the toggle is reported (`search toggle ignored: … declares no
  search backend`) through a new `LLMProvider.searchPreference()` hook instead of
  being dropped or the switch being faked as disabled — the panel is
  descriptor-driven and has no per-provider disabling logic, so README's "greyed
  out" claim was corrected rather than implemented.
- Bug found: `OpenAIProvider` never read `thinking_enabled`, the spelling
  `CLI.callLLM` actually sends, so a configured thinking toggle was silently lost;
  it now accepts `enable_thinking ?? thinking_enabled ?? thinking`.
- Verification: `tsc --noEmit` exit 0; `npm run compile` green; jest
  `selectedModelRouting`, `OpenAIProvider`, `ProviderFactory`, `providerList`,
  `changeProvider`, `agentProviderModelOwner` — 5 suites / 49 tests; `sync:check`
  ok.
- Commit: see `commits:` in the task file
- Task: tasks/done/T17-expose-thinking-web-search-and-stream-toggles-for-the-openai.md

## 2026-11-17 — T16: Settings is a two-pane tree with provider-owned options
- Outcome: the Settings webview went from one scrollable column plus a provider
  dropdown (whose filter was a client-side `style.display` pass) to a two-pane
  editor: `#settingsTree` (category → section) on the left, `#settingsPane` with
  the selected node's options on the right. The schema is now exactly two levels
  (`group: null` = category), provider nodes are `providers/<id>[/<category>]`,
  and the old global `Model` / `Rate Limiting` sections were pushed down into
  each provider as `<provider>.model`, `<provider>.temperature`,
  `<provider>.contextLength`, `<provider>.thinkingEnabled` and
  `<provider>.rateLimit.*`. `AgentSettings.rateLimit` is therefore one profile
  per provider and `AgentBridge` paces calls and applies model overrides with
  the profile of the provider it talks to.
- Key decision: the view model owns the selection (`selectedSectionId`,
  persisted as `settingsSelectedSection`), so the view stays a pure function of
  state and a click is just a `sectionSelected` message. Three bugs found while
  finishing: `toTree()` recursed without a depth bound, so every
  `providers/<id>/<category>` leaked into the tree as its own row; a
  `providers/3d-llm` node was created beside `providers/3dllm` because
  descriptors may name a legacy provider spelling (now folded onto the profile
  id); and an extra `ollama.baseUrl` descriptor duplicated
  `provider.ollama.baseUrl`.
- Commit: 4a5fb17
- Task: tasks/done/T16-settings-two-pane-category-navigation-with-provider-scoped-o.md

## 2026-11-17 — T15: free-deepseek sends a proxy-served id with thinking/search as options
- Outcome: every `free-deepseek` turn ended with `400 invalid_model: Unknown
  model: deepseek-v4.1-flash`. The wire model is now an id the proxy serves —
  `deepseek-chat` for the Flash family, `deepseek-v4-pro` for the Expert tier
  (`mode: flash | expert`) — while thinking / search / vision stay request
  options. The profile picker lists only served ids and migrates the retired
  logical name on load.
- Key decision: git archaeology instead of guessing. `43e24ec` (2026-10-18)
  introduced the provider on a **proxy-served alias** with a code comment
  *"the proxy rejects 'deepseek-v4.1-flash'"*, and `1951ba0` verified that
  contract live. `c3bcaf2` (T14, 2026-11-17) is the behaviour-changing commit:
  it replaced `resolveProxyAlias` with a pass-through returning
  `FREE_DEEPSEEK_REAL_MODEL`, believing the README's alias table. The proxy was
  never adapted — it still keeps its alias contract and its `/v1/models` list
  does not contain the logical name.
- Commit: 165b33a
- Task: tasks/done/T15-free-deepseek-sends-proxy-served-ids-with-thinking-search-as.md

## 2026-11-17 — T14: free-deepseek sends its real model id again
- Outcome: `free-deepseek` had drifted back to the 3dllm alias scheme — the request named `deepseek-chat` / `deepseek-reasoner` / `*-search` whenever a toggle was on and the option flags were no longer derived from the toggles. The wire model is now always `deepseek-v4.1-flash`, with `thinking` / `search` / `vision` sent as request options (plus the `*_enabled` mirror and the additive `options` block), and `resolveProxyAlias` is a pass-through so no caller can put an alias on the wire.
- Key decision: the alias scheme is 3dllm-only and the docs/comments now say so (`@anchor:3dllm-alias-wire-model` vs `@anchor:free-deepseek-real-model`). A stored legacy alias is still migrated to the real id on load (`ProviderProfile` is unchanged) and only seeds the option presets.
- Also: `FreeDeepSeekProvider.test.ts` rewritten to pin id stability across every toggle combination and each flag's presence in the body; provider guide table, README provider section, changelog `(T14)` and the contract-progress journal updated.
- Verification: `tsc --noEmit` exit 0; jest FreeDeepSeek 7/7, providerList + searchRequestComposition + ProviderFactory 38/38; `npm run sync:check` ok.
- Task: tasks/done/T14-free-deepseek-real-model-ids-and-options.md

## 2026-11-15 — T11: one provider inventory for every picker
- Outcome: the Settings dropdown and the agent-tab Provider selector are both rendered from `PROVIDER_PROFILES`, so the official DeepSeek API (T10) is selectable everywhere and a provider configured in YAML can no longer be invisible after a reload. `SettingsState.availableProviders` / `selectedProvider` drive the view (the stored `model.defaultProvider` is preselected, unknown values fall back to the first provider, a pushed state re-selects what the view model says), fixed-model lists live on the profile (`models`), the transport facts the agent loop depends on live in a per-profile `transport` block driving `getProviderCapabilities()`, agents are labelled `<Layer> Agent (<provider> <model>)` instead of always "Ollama …", and the thinking/search switches follow the selected provider — unsupported ones are greyed out with an explanation rather than hidden.
- Key decision: the smoke run mattered more than the tests. Six defects only appeared when the extension was actually driven: (1) `{toggleSupport}` was written into the agent-tab script but never substituted, so the script did not parse and Send died — now substituted last, with a test that fails if any script-block placeholder lacks a replacement; (2) tool results were stored as `role: 'tool'` without a preceding assistant `tool_calls`, so the official API rejected the second iteration with 400 and retried the same payload — the assistant history message now carries reconstructed `tool_calls`, injected guidance is a `user` note, and `repairToolMessageOrder()` demotes any orphan; (3) the proxy session manager was pointed at `api.deepseek.com` (401 "Session unhealthy") — routing is now by the profile's `sessionManagement` via one shared `resolveProviderBaseUrl()`, which also removed the AgentBridge ladder that had `3d-llm` pointed at the *mistral* URL; (4) streamed answers were replayed from `textBuffer`; (5) thinking was on with the switch off — `thinkingExplicit` threads from YAML/toggle to the provider and thinking defaults to off; (6) pickering gaps — `deepseek.models` now reuses `DEEPSEEK_MODELS` (both published ids), `saveConfig()` no longer leaks the internal `thinkingExplicit` flag into user YAML, a model id the provider cannot serve is repaired to the profile default on load, and the factory's error message derives its provider list.
- Also: README `Providers` table completed for all five providers (Inception's base URL comes from `vscodeAgent.models[].options.baseUrl`, not a settings key) and `changelog.md` gained `(T11)` bullets; the Settings webview no longer logs provider-selection noise or dies on a state push without a selection.
- Verification: `tsc --noEmit` exit 0, jest 12 suites / 118 tests green, `npm run sync:check` ok, `npm run compile` emits `out/`.
- Task: tasks/done/T11-single-source-of-truth-for-provider-list-in-settings-and-agent-tab.md

## 2026-11-15 — T10: DeepSeek provider grounded in the official API contract
- Outcome: `provider: "deepseek"` now talks to `api.deepseek.com` as documented instead of an invented alias table. Real ids are `deepseek-flash` (default, vision) and `deepseek-v4-pro`; retired `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` normalise to Flash. Thinking is `thinking: {type}` + `reasoning_effort`, sampling is dropped in thinking mode, `max_tokens` is clamped to 1…393216, the base URL defaults to `https://api.deepseek.com` with a trailing `/v1` stripped, and `deepseek` is a real profile (1M context, peak pricing) rather than a silent fallback to ollama. The factory no longer swaps key and base URL (which made every call 401), `vscodeAgent.models` ships the two live ids at 1M context, and the CLI resolves official ids to the real provider.
- Key decision: the proxy scheme is a separate provider. `deepseek-chat`, `deepseek-reasoner`, `*-search`, `deepseek-expert` and `deepseek-v4.1-flash` stay with `free-deepseek`/`3dllm` — they were deliberately kept out of the official `staleModelAliases`, which only rewrites names the official API retired. The T10 tags were closed as anchors (`deepseek-official-routing`, `proxy-scheme-boundary`, `reasoning-round-trip`, `provider-config-resolution`, `deepseek-prompt-parity`, `default-model-id`) because these are long-lived contracts that outlive the task.
- Also fixed: the 400 on the second tool-calling turn (prior assistant turns now carry `reasoning_content` back, only when `tools` are sent), the duplicated reasoning trace in the streaming tail, and the two contradicting `deepseek` system prompts (now absolute paths in both).
- Commit: 02b57a4, (see `commits:` — the close commit)
- Task: tasks/done/T10-verify-deepseek-provider-models-and-options.md

## 2026-11-14 — T7 + T9: acceptance gate enforced, source scan fixed
- Outcome: `sync:check` refuses a closed task that is not evidenced — every acceptance criterion `[x]` with an evidence marker, a non-empty `commits:`, and the file already in `tasks/done/`. The gate exposed that `sync-check` had never scanned `vscode-app/src`: `SRC` defaulted to `<root>/src`, absent at the repo root, so `@task:`/`@doc:` violations in the real source were invisible. T9 fixed the scope and drained the backlog the gate then surfaced (T1/T2/T5/T8 criteria, 15 `@task:T8` → `@anchor:task-tracker`, corrected `@doc:` anchors).
- Key decision: prove the gate on throwaway fixture roots (`--root`) instead of flipping a real task back and forth, and keep that harness (`scripts/t7-gate-proof.js`) as a self-asserting regression check rather than a throwaway script. T6 was then closed *through* the gate — but only after its ACs were re-cited against the shipped code, since the originals pointed at the `agentTasks` registry T8 removed.
- Commit: e758df1, ccc2cdd, b1ba539
- Task: tasks/done/T7-enforce-acceptance-criteria-gate.md, tasks/done/T9-backfill-acceptance-criteria-on-closed-tasks.md

## 2026-11-14 — T6: closed through the acceptance-criteria gate
- Outcome: T6 is done. It had been code-complete since 2026-11-01 but deliberately held in `verifying` because closing it by hand was the exact defect it exposed. Closing it required three things that did not exist then: an executable gate (T7), a green `sync:check` (T9), and acceptance criteria that describe the shipped code rather than the since-removed `agentTasks` registry. All three are now in place; AC1–AC7 were re-cited against `AgentTabManager` / `agent-tab.html` line by line.
- Key decision: reconcile before closing. Flipping `status: verifying` → `done` while ACs cited deleted symbols would have produced a green gate over a stale record — the failure mode the gate exists to catch. The supersession is therefore recorded in the task file (T8 replaced the registry with `TaskTracker` + `liveActivity`) instead of being left implicit.
- Commit: (see `commits:` — the close commit)
- Task: tasks/done/T6-design-implement-agent-tasks-window-with-live-registry.md

## 2026-11-01 — T6: Agent Tasks window with live registry
- Outcome: the agent tab's **Agent Tasks** window is now populated from the real execution lifecycle. `AgentTabManager.registerTask()` / `updateTask()` register a task when `processUserInput` starts (`running`), update it on each `tool_call_started` (`Running <tool>`, progress 50), and close it as `completed`, `failed` or `cancelled` at the matching exit; every transition pushes `tasks_list` to the webview. The modal already had the toolbar, filters, status badges and Focus/Cancel/Retry actions — it was simply always empty before because nothing populated the registry.
- Key decision: the webview is a pure renderer; the host registry is the single source of truth and pushes on every transition (no polling, no duplicate state). Long-lived code is tagged `@anchor:agent-tasks-registry` rather than a task id. Also: the task file for this work was created retroactively — the feature was first built in chat without one, which is exactly what the tracker exists to prevent.
- Commit: pending
- Task: tasks/done/T6-design-implement-agent-tasks-window-with-live-registry.md

## 2026-10-31 — T5: Fix blank SVG icons in agent tab
- Outcome: every inline agent SVG now renders as a visible outline icon in every container (copy button, section headers, status chips, expand toggles), colour driven deterministically by `currentColor`. Root causes fixed: `.copy-card-button svg{fill:currentColor}` overrode the `fill="none"` presentation attribute (removed); every icon string lacked `xmlns` (added via shared `NS` constant + `class="agent-icon"`); emoji fallbacks in `AgentOutputCard.getSectionIcon` replaced with `ICONS.apply` / `ICONS.error`. Follow-up polish: the 4 header buttons (New Chat / Settings / Agent Tasks / History) upgraded from solid-fill custom paths to a coherent Lucide-style outline family (viewBox 0 0 24 24, stroke 1.8, round caps/joins), with a higher-specificity `.btn-icon svg.agent-icon` stroke rule so the global `.btn-icon svg{fill:currentColor;stroke:none}` no longer force-fills them.
- Blocker fixed en route: a malformed `{"name":"X":{}}` tool-call shape (missing `"arguments"`) ended turns as TEXT_ONLY with 0 tools; repaired in `AgentBridge.parseToolCallsFromText` via `repairNameColonBraceShape()` (`@anchor:tool-call-repair`).
- Key decision: one deterministic `svg.agent-icon` CSS rule beats fighting per-container presentation attributes; icons carry `class="agent-icon"` + `xmlns` so they survive `cloneNode` / `insertAdjacentHTML` re-serialisation in the webview.
- Commit: d13f2e1
- Task: tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md

## 2026-10-29 — T2: task creation — triage gate and scripted ids
- Outcome: tasks are no longer hand-copied. `_inbox.md` captures candidates; `npm run task:new -- "title" --type ...` allocates `max(TNNN)+1` across `tasks/` + `tasks/done/` and scaffolds the file.
- Key decision: not every question is a task — promote only when it spans more than one turn **and** yields an artifact. Analysis work uses `type: spike`, whose DoD is a written `## Outcome` plus a link to where the decision landed durably; a spike whose answer lives only in its own file is not done.
- Commit: 45ac754
- Task: tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md

## 2026-10-29 — docs: task lifecycle & tag vocabulary
- Outcome: introduced `tasks/` tracker, code-tag vocabulary, and `sync:check`.
- Key decision: tasks-as-code + append-only journal; no external kanban required.
- Commit: 5389805
- Task: `tasks/README.md`
