---
id: T10
title: "Verify DeepSeek provider against the official API: model ids and request options"
type: feat
status: in-progress     # pending | in-progress | blocked | done
priority: P2
progress: 45
docs:
  - README.md#configuration
  - changelog.md#unreleased
tags:
  - "@task:T10"
created: 2026-11-14
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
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

## Plan

- [ ] Rewrite `deepseek/DeepSeekModels.ts` around the published enum: real ids
      `deepseek-flash` (default) and `deepseek-v4-pro`; keep the retired
      `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` as accepted input
      that normalises to `deepseek-flash`.
- [ ] Represent capabilities as **request options**, not aliases:
      `thinking: {type: 'enabled'|'disabled'}`, `reasoning_effort`, and
      vision only for `deepseek-flash`. Drop the invented `search` alias path
      in favour of the documented `deepseek_web_search` tool, or explicitly
      document why it stays.
- [ ] Fix `DeepSeekProvider`: constructor signature and ordering used by the
      factory, `Authorization: Bearer` preserved, request body built from the
      documented fields only, `max_tokens` clamped to 1…393216, `temperature`
      omitted in thinking mode (documented as having no effect),
      `stream_options.include_usage` not required (usage already rides the
      last chunk).
- [ ] Default the base URL to `https://api.deepseek.com` when the model/profile
      does not set one, and normalise a trailing `/v1` so the path is never
      duplicated to `/v1/v1/chat/completions` (incl. the `chatEndpoint`
      literal in `getCapabilities()`).
- [ ] Add a real `deepseek` entry to `PROVIDER_PROFILES` (`ProviderProfile.ts`)
      and to `ProviderId`: default model `deepseek-flash`, context 1M, pricing
      from the published table, and `staleModelAliases` migrating
      `deepseek-chat` / `deepseek-reasoner` / `deepseek-r1` / `deepseek-coder`
      to `deepseek-flash` (and `deepseek-v4-pro` behaviour to `deepseek-v4-pro`).
- [ ] Reconcile `maxContextLength` across `DeepSeekProvider.getCapabilities()`,
      `types/provider-types.ts:getProviderCapabilities('deepseek')` and
      `package.json` defaults; update the `vscodeAgent.models` defaults to
      `deepseek-flash` and `deepseek-v4-pro`.
- [ ] Decide and implement the `reasoning_content` round-trip: when `tools`
      are sent, assistant messages must carry `reasoning_content` back or the
      API returns 400. Either keep tools off for this provider or persist it in
      the message history.
- [ ] Route `cliIntegration.ts` `deepseek` to the official API instead of the
      3dllm proxy, using the configured `deepseek.apiKey` / `deepseek.url`.
- [ ] Update `providers/__tests__/ProviderFactory.test.ts`: the DeepSeek case
      (`:66-80`) asserts the pre-change contract; make it assert the new
      constructor wiring and the real model ids.
- [ ] Add `@task:T10` tags at the changed sites.
- [ ] Verify `npm run compile` and `sync:check` are green.

## Log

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
