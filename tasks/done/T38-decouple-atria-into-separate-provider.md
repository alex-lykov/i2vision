---
id: T38
title: "Decouple atria into a fully separate provider"
type: feat
status: done
priority: P2
progress: 100
docs:
  - README.md#tool-calling
  - changelog.md#unreleased
tags:
  - "@task:T38"
created: 2026-12-05
commits: ["f557c55", "6cc3601"]
---

## Goal

Refactor the `atria` provider into a fully standalone provider implementation, decoupled from all hardcoded Atria-specific branches scattered across `cliIntegration.ts`, `ProviderFactory.ts`, `SessionManager.ts`, `AgentBridge.ts`, and `resources/agent-tab.html`. Add an `openAi` boolean/type field to the provider structure (config, YAML, registry) and set it `true` for atria so that OpenAI-compatible code paths (streaming, tool calls, vision) can be shared without any `providerType === 'atria'` conditionals. This simplifies adding OpenAI-like functionality to Atria by reusing the openai code path, and makes any future non-OpenAI provider that mimics the OpenAI API also opt-in via the same flag. End state: zero hardcoded `atria` branches remain in src; the `openAi: true` flag in `resources/providers/atria.yaml` drives all compatibility behavior.

## Plan

- [ ] **Add `openAi` flag to provider structure**: add `openAi: boolean` to the provider config type, YAML schema, and registry. Default `false` for existing providers; set `openAi: true` in `resources/providers/atria.yaml`
- [ ] **`cliIntegration.ts`**: replace all `if (providerType === 'atria')` / `providerType !== 'atria'` branches with `if (config.openAi)` (streaming, body.thinking, session, compaction, key forwarding)
- [ ] **`ProviderFactory.ts`**: replace atria-specific instantiation logic with `if (config.openAi) return new OpenAIProvider(...)` — no hardcoded `'atria'` string comparison
- [ ] **`SessionManager.ts`**: replace atria-specific base URL / key resolution with `config.openAi` checks; atria inherits openai's defaults via flag
- [ ] **`AgentBridge.ts` + `agent-tab.html`**: replace atria-specific thinking/reasoning rendering conditions with `config.openAi` checks; fix `thinking` default `true` for atria (reasoning card visibility)
- [ ] **`resources/providers/atria.yaml`**: add `openAi: true` field; keep existing `keySetting` reference; no hardcoded secrets
- [ ] **Remove legacy fallback chains**: consolidate `ProviderFactory.resolveApiKey()` / `resolveBaseUrlSetting()` to read `providers.<id>` block only (no `atriaApiKey` / `mistralApiKey` special cases)
- [ ] **Verify**: `tsc --noEmit` passes; all providers instantiate correctly; atria streaming + tool calls + reasoning card work; no `providerType === 'atria'` or `'atria' ===` remains in src (grep)
- [ ] **Update README**: document `openAi` flag in provider YAML schema section; update provider table if needed

## Log

### [2026-12-05] — Started
- created task file
- planned: add `openAi` flag to provider structure, set `openAi: true` for atria, replace all hardcoded `atria` branches with `config.openAi` checks, remove legacy fallback chains
- Discovery (2026-12-05): https://github.com/atria-asi/Atria-Dawn shows Atria Dawn is OpenAI-compatible (Kimi/Code/Codex configs set `type = "openai"`), endpoint `https://discovery-api.intern-ai.org.cn/v1`, model `Atria-Dawn`; community client configs list `capabilities = ["tool_use", "thinking"]` and note that `"thinking"` is what turns reasoning on. This confirms atria should opt into the OpenAI code path via the new `openAi` flag rather than atria-specific branches.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T38` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T38)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
