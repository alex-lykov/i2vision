---
id: T10
title: "Verify DeepSeek provider against the official API: model ids and request options"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@anchor:deepseek-official-routing"
  - "@anchor:reasoning-round-trip"
created: 2026-11-14
commits:
  - 02b57a4              # feat(T10): align DeepSeek provider with the official API contract (wip)
closed: 2026-11-15
---

## Goal

Make the official DeepSeek provider (`provider: "deepseek"` in
`vscodeAgent.models`) actually talk to the API documented at
<https://api-docs.deepseek.com/>. Today the factory path, the model table and
the request builder all disagree with the published contract, so a correctly
configured user gets either an unrecognised model id, a body with meaningless
fields, or an empty assistant message.

Verified contract (fetched 2026-11-14 from `api-docs.deepseek.com`):

| Fact | Published value |
| :--- | :--- |
| Base URL (OpenAI format) | `https://api.deepseek.com` |
| Chat endpoint | `POST /chat/completions` (the `/v1/chat/completions` alias is tolerated; `/v1` must not be produced twice) |
| Model ids (`model` enum) | exactly **two**: `deepseek-flash`, `deepseek-v4-pro` |
| Retired ids still accepted | `deepseek-v4-flash`, `deepseek-v4-flash-vision-exp` (routed to DeepSeek-V4.1-Flash and billed as Flash) |
| Thinking toggle | `thinking: { type: "enabled" \| "disabled" }` |
| Thinking effort | `reasoning_effort: "none" \| "low" \| "high" \| "max"` (default `high`; `minimal`→`low`, `medium`/`xhigh`→`high`) |
| Thinking default | **enabled**, effort `high`, when neither field is sent |
| Context / output | context 1M; `max_tokens` 1…393216; default 8K non-thinking, 64K thinking, 128K at effort `max` |
| Vision | `deepseek-flash` only; `deepseek-v4-pro` **does not support vision** |
| Tools | native function calling supported; `strict` is beta; `tool_choice: required`/named unsupported in thinking mode (400) |
| Lossy params | `temperature` has **no effect** in thinking mode; `top_p` is ignored in non-thinking mode for `deepseek-flash` |
| Deprecated | `frequency_penalty`, `presence_penalty` are accepted but never take effect |
| Stream usage | last chunk before `[DONE]` carries `usage`; `stream_options.include_usage` only adds nulls |
| Reasoning round-trip | with `tools` present, every turn's `reasoning_content` must be sent back or the API returns **400** |
| Pricing (per 1M, peak) | flash: $0.3 in (cache miss) / $0.03 hit / $1.2 out; v4-pro: $1.32 / $0.044 / $3.96 (off-peak = half) |

Current code disagrees in these places (all pre-existing, not introduced here):

1. **All model ids are wrong.** `DeepSeekModels.ts:21` pins
   `DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash'` — not a published id (that is
   the *proxy* model). Its `ALIAS_PRESETS` (`:49-65`) invent
   `deepseek-chat`, `-reasoner`, `-r1`, `-expert`, `-v4-pro`, `-search`,
   `-vision` and map every one of them to that single id. The API knows only
   `deepseek-flash` and `deepseek-v4-pro`, so every request is sent a name it
   may reject, and `deepseek-v4-pro` can never be selected.
2. **The request body is wrong.** `DeepSeekProvider.ts:151-162` sends
   `model_type: "default"`, `thinking: true` and `search: true` /
   `vision: true` as booleans. The documented shape is an object
   (`thinking: {type}`) plus `reasoning_effort`; there is no `model_type`,
   `search` or `vision` request field at all (search is a `tools` entry —
   `deepseek_web_search` / `deepseek_read_url`).
3. **The factory wiring is broken.** `ProviderFactory.ts:82-86` calls
   `new DeepSeekProvider(baseUrl, model.id, errorHandler, outputChannel)` but
   the constructor is `(apiKey, baseUrl, errorHandler, outputChannel,
   defaultModel)` (`DeepSeekProvider.ts:39`). The API key is passed as the base
   URL and the base URL as the key, so `validateConfiguration()` is never run
   and every call fails 401. `resolveBaseUrl(model, 'deepseek')` returns `''`
   for this provider, so the default `https://api.deepseek.com` is never applied.
4. **`deepseek` is not a provider profile.** `ProviderId`
   (`ProviderProfile.ts:1`) omits it, so `getProviderProfile('deepseek')`
   silently falls back to the **ollama** profile (llama3.2, 128K context). There
   is no default model, no `staleModelAliases` migration for users who already
   saved `deepseek-chat`, and `maxContextLength` is 64K in three other places
   (`DeepSeekProvider.ts:59`, `types/provider-types.ts:194`,
   `package.json:226/239` all say 8192 or 65536) against a real 1M window.
5. **`package.json` ships dead defaults.** `vscodeAgent.models` defaults to
   `deepseek-chat` / `deepseek-reasoner` (`package.json:221-245`), ids the API
   no longer serves, with `contextWindow: 8192`.
6. **`cliIntegration.ts` misroutes the provider.** `createProviderForType
   ('deepseek')` → `'deepseek-chat'` (`:342`) and `createProviderFromConfig`
   sends anything matching `*deepseek*` to the **3dllm proxy** (`:415-417`), so
   the official API is never used from that path.
7. **`getProviderCapabilities('deepseek')` claims `structuredMessages: false`
   and a `/chat/completions` endpoint** (`types/provider-types.ts:186-197`)
   while `DeepSeekProvider.getCapabilities()` says `structuredMessages: true`
   and `/v1/chat/completions` (`DeepSeekProvider.ts:51-63`) — two sources of
   truth for the same provider.
8. **Two divergent DeepSeek prompt templates.** `ProviderPromptConfig.ts:178`
   and `ProviderPromptConfigLoader.ts:270` each define a `'deepseek'` entry and
   they contradict each other on paths (`ProviderPromptConfig.ts:186` says
   *absolute paths only*, the loader says *relative paths only*, `:279`). Which
   one wins depends on the call path, so prompt behaviour is not reproducible.

## Scope boundary: proxy ids belong to `free-deepseek`

**Do not touch the proxy scheme.** `deepseek-chat`, `deepseek-reasoner`,
`deepseek-chat-search`, `deepseek-reasoner-search`, `deepseek-v3`,
`deepseek-default`, `deepseek-r1`, `deepseek-expert`, `deepseek-v4-pro` (as a
proxy alias) and the logical `deepseek-v4.1-flash` are ids the
FreeDeepseekAPI / WebDeepSeek **proxy** accepts and maps internally
(`3dllm/FreeDeepSeekProvider.ts:34-52`, `:64-75`); `deepseek-chat` /
`deepseek-reasoner` are that provider's thinking off/on pair, not retired
OpenAI-era names. They must keep working exactly as they do today under
`provider: "free-deepseek"` / `3dllm`, and this task must not remove them from
`FREE_DEEPSEEK_PROXY_ALIASES`, the proxy `staleModelAliases`, or `cliIntegration`
routing. The official provider's table only normalises names the official API
retired (`deepseek-v4-flash`, `deepseek-v4-flash-vision-exp`) plus the
proxy-only logical id `deepseek-v4.1-flash`, which is not valid for
`api.deepseek.com`.

## Plan

Done (commit `02b57a4`):

- [x] Rewrite `deepseek/DeepSeekModels.ts` around the published enum: real ids
      `deepseek-flash` (default) and `deepseek-v4-pro`; retired
      `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` normalise to
      `deepseek-flash`.
- [x] Represent capabilities as **request options**, not aliases:
      `thinking: {type: 'enabled'|'disabled'}`, `reasoning_effort`, vision only
      for `deepseek-flash`; the invented `search` alias path is gone.
- [x] Fix `DeepSeekProvider`: constructor ordering used by the factory,
      `Authorization: Bearer` preserved, documented request fields only,
      `max_tokens` clamped to 1…393216, `temperature`/`top_p` omitted in
      thinking mode.
- [x] Default the base URL to `https://api.deepseek.com` and normalise a
      trailing `/v1` so the path is never `/v1/v1/chat/completions`.
- [x] Add a real `deepseek` entry to `PROVIDER_PROFILES` and `ProviderId`
      (default `deepseek-flash`, 1M context, peak pricing) — with
      `staleModelAliases` limited to official-API retirement, NOT the proxy
      scheme (see "Scope boundary").
- [x] Reconcile `maxContextLength` between `DeepSeekProvider.getCapabilities()`
      and `getProviderCapabilities('deepseek')`.
- [x] Surface `reasoning` on the response so the caller can round-trip
      `reasoning_content`; native streamed `tool_calls` are parsed.
- [x] `AgentBridge` derives `hasNativeTools` from capabilities instead of
      hardcoding `false` for every provider.

Open:

- [x] `package.json` `vscodeAgent.models` defaults: they are `deepseek-chat` /
      `deepseek-reasoner` with `contextWindow: 8192`. Decide whether the
      default provider entry should be the official `deepseek-flash` or a
      `free-deepseek` model — **the proxy ids must not be dropped from the
      free-deepseek scheme**.
      → Defaults are now the official `deepseek-flash` (thinking off) and
      `deepseek-v4-pro` (thinking `high`), both `contextWindow: 1000000`;
      `DEFAULT_MODEL_ID` in `modelConfig.ts` matches. The proxy ids are
      untouched in `FreeDeepSeekProvider` / `3dllm`.
- [x] `reasoning_content` round-trip must actually be *persisted* through the
      message history when `tools` are present, or the API answers 400; today
      the provider only surfaces it.
      → `LLMMessage.reasoning_content` added; `AgentBridge` accumulates the
      iteration's reasoning (streamed or non-streamed) and attaches it to the
      assistant history message; `DeepSeekProvider` re-emits it on every
      assistant turn when `tools` are sent. Covered by
      `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts` (echo on prior
      assistant turns, omission without tools, `reasoning` alias).
- [x] Route `cliIntegration.ts` `deepseek` (`:342`, `:415-417`) to the official
      API instead of the 3dllm proxy, without breaking the free-deepseek path
      that shares that code.
      → `createProviderFromConfig` keeps proxy ids (incl. `deepseek-chat` /
      `deepseek-reasoner`) on the free-deepseek proxy and only official ids go
      through `ProviderFactory.createProvider({ provider: 'deepseek' })`;
      `createProviderForType('deepseek')` maps to `deepseek-flash`.
- [x] Update `providers/__tests__/ProviderFactory.test.ts:66-80` (asserts the
      old contract) and add resolution tests for `DeepSeekModels`.
- [x] Fix the last disagreement (#8): the two `deepseek` prompt templates now
      agree on **absolute paths** (`ProviderPromptConfig.ts`,
      `ProviderPromptConfigLoader.ts`) and carry reciprocal keep-in-sync notes.
- [x] Verify `npm run compile`, the test suite and `sync:check` are green.

## Acceptance criteria

- [x] AC1 — `provider: 'deepseek'` builds a real `DeepSeekProvider` whose
      capabilities are 1M context with native tool calls (evidence:
      `src/providers/__tests__/ProviderFactory.test.ts`, test "should create
      DeepSeek provider for the official DeepSeek API"; `vscode-app/src/providers/__tests__/ProviderFactory.test.ts:64`).
- [x] AC2 — the provider rejects a missing key with `DeepSeek API key is
      required` and accepts `DEEPSEEK_API_KEY` (evidence:
      `src/providers/__tests__/ProviderFactory.test.ts` tests "should reject the
      official DeepSeek provider without an API key" / "should read the DeepSeek
      key from the environment").
- [x] AC3 — the request goes to `https://api.deepseek.com/chat/completions`
      (no `/v1` doubling) and carries only documented body fields — no
      `model_type`, `search`, `vision` or `thinking_enabled` (evidence:
      `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`, test "sends
      only documented fields and hits /chat/completions once", and
      `normalizeDeepSeekBaseUrl('https://api.deepseek.com/v1')` in
      `src/providers/__tests__/ProviderFactory.test.ts`).
- [x] AC4 — thinking is sent as `thinking: {type}` + `reasoning_effort`, and
      `temperature`/`top_p` are omitted in thinking mode (evidence:
      `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`, test "drops
      sampling in thinking mode and sends thinking + reasoning_effort").
- [x] AC5 — prior assistant turns echo `reasoning_content` when tools are
      present and never when they are not (evidence:
      `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`, tests "echoes
      reasoning_content on prior assistant turns when tools are sent" and "does
      not send reasoning_content when no tools are present").
- [x] AC6 — the model table maps only `deepseek-flash` / `deepseek-v4-pro` to
      themselves, normalises retired `deepseek-v4-flash` /
      `deepseek-v4-flash-vision-exp` to `deepseek-flash`, and never enables
      vision on `deepseek-v4-pro` (evidence:
      `src/providers/__tests__/ProviderFactory.test.ts`, describe "DeepSeek
      model + option resolution").
- [x] AC7 — the proxy scheme is untouched: `deepseek-chat` /
      `deepseek-reasoner` are absent from the official profile's
      `staleModelAliases` and still resolve to `FreeDeepSeekProvider` (evidence:
      `src/providers/__tests__/ProviderFactory.test.ts`, tests "should not
      rewrite proxy ids through the deepseek profile aliases" and "should keep
      proxy ids on the free-deepseek provider"; `vscode-app/src/providers/ProviderProfile.ts:86`).
- [x] AC8 — `vscodeAgent.models` defaults ship `deepseek-flash` and
      `deepseek-v4-pro` at `contextWindow: 1000000`, and `DEFAULT_MODEL_ID`
      matches the first entry (evidence: `vscode-app/package.json:217-248`,
      `vscode-app/src/configuration/modelConfig.ts:30`).
- [x] AC9 — build and gate are green (evidence: `node
      ./node_modules/typescript/bin/tsc --noEmit -p ./` exit 0, `npm run
      compile` exit 0; `npm run sync:check` exit 0; jest 9 suites / 104 tests
      passed).

## Log

### [2026-11-15] — Closed: packaging, routing, round-trip, prompt parity
- touched: `vscode-app/package.json` (defaults `deepseek-flash` /
  `deepseek-v4-pro`, 1M context, published labels), `src/configuration/modelConfig.ts`
  (`DEFAULT_MODEL_ID`), `src/agent/AgentBridge.ts` (`iterationReasoning` +
  `reasoning_content` on the assistant history message; native tools from
  capabilities), `src/providers/deepseek/DeepSeekProvider.ts` (echo prior
  reasoning only when `tools` are sent; streaming tail no longer repeats the
  trace), `src/providers/ProviderProfile.ts` (official-only
  `staleModelAliases`), `src/providers/ProviderFactory.ts` (key/base-URL
  resolution), `src/cliIntegration.ts` (official ids → `ProviderFactory`, proxy
  ids untouched), `src/agent/settings/registry/builtinSettings.ts`
  (`deepseek.apiKey`), `src/providers/ProviderPromptConfig.ts` +
  `ProviderPromptConfigLoader.ts` (absolute paths in both), `src/types/provider-types.ts`
  (`LLMMessage.reasoning_content`)
- tests: `src/providers/__tests__/ProviderFactory.test.ts` rewritten for the
  `ModelConfig` API, and new `src/providers/deepseek/__tests__/DeepSeekProvider.test.ts`
  pinning the request contract and the reasoning round-trip
- doc refs: `vscode-app/README.md#providers` (new provider table),
  `vscode-app/changelog.md#unreleased` (T10 entries)
- tags: all `@task:T10` converted to `@anchor:deepseek-official-routing`,
  `@anchor:reasoning-round-trip`, `@anchor:proxy-scheme-boundary`,
  `@anchor:provider-config-resolution`, `@anchor:deepseek-prompt-parity`,
  `@anchor:default-model-id` — `search_files("@task:T10")` returns 0
- verification: `node ./node_modules/typescript/bin/tsc --noEmit -p ./` exit 0;
  `node ./node_modules/jest/bin/jest.js` 9 suites / 104 tests passed;
  `npm run sync:check` exit 0
- corrected an earlier plan claim: the round-trip is covered by
  `DeepSeekProvider.test.ts`; no `AgentBridge.reasoningRoundTrip.test.ts` exists
  (the mocha `src/test/suite` AgentBridge test only moved to `deepseek-flash`)

### [2026-11-14] — Started
- created task file (renamed from the generator's `T10-feat.md` slug)
- read `vscode-app/src/providers` (DeepSeekProvider, DeepSeekModels,
  ProviderFactory, ProviderProfile, provider-types) plus `package.json`,
  `cliIntegration.ts` and `modelConfig.ts`
- fetched the contract from `api-docs.deepseek.com`: model/pricing page,
  Thinking Mode guide and the Chat Completions API reference; recorded the
  table in "Goal" above
- each cited line was re-checked with `findstr`; the prompt-template finding
  (#8) was corrected after verification — `ProviderPromptConfig.ts:186` says
  absolute paths, `ProviderPromptConfigLoader.ts:279` says relative
- removed a stray byte-identical copy of the already-closed T6 that had been
  left in `tasks/` (it failed the gate at `tasks/README.md` check 4);
  `sync:check ok, 9 tasks known`
- no code changes yet — this task is analysis + implementation, not yet started

### [2026-11-14] — Core provider rework (commit `02b57a4`)
- rewrote `deepseek/DeepSeekModels.ts` (real ids + options) and
  `deepseek/DeepSeekProvider.ts` (documented fields only, native tool calls)
- fixed the swapped `(apiKey, baseUrl)` factory call, added the `deepseek`
  profile and reconciled `getProviderCapabilities`
- `npx tsc --noEmit` exit 0 before commit

### [2026-11-14] — Finish packaging, routing and round-trip
- `package.json`: defaults → `deepseek-flash` / `deepseek-v4-pro`, 1M context;
  `modelConfig.ts` `DEFAULT_MODEL_ID` aligned
- `AgentBridge`: `iterationReasoning` accumulates streamed, plain-object and
  non-stream-fallback reasoning; attached as `reasoning_content` on the
  assistant history message (both splice and push paths)
- `DeepSeekProvider`: only re-emits `reasoning_content` on assistant turns when
  `tools` are present (current turn's reasoning is never echoed)
- `cliIntegration`: official ids → `ProviderFactory` DeepSeekProvider; proxy
  ids stay on free-deepseek; `deepseek:default` → `deepseek-flash`;
  `provider.deepseek.baseUrl` honoured
- `builtinSettings`: added `deepseek.apiKey` so the key is settable from the UI
- tests: `ProviderFactory.test.ts` rewritten for the `ModelConfig` API,
  `DeepSeekModels` resolution/clamping and proxy-id routing; AgentBridge
  fixture moved to `deepseek-flash`
- `npx tsc --noEmit` exit 0


## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T10` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T10)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
