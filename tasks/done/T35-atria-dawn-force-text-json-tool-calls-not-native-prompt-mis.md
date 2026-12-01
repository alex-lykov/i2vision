---
id: T35
title: "Atria-Dawn: force text-JSON tool calls (fix native-tool prompt mismatch + nudges)"
type: fix
status: done
priority: P2
progress: 100
docs:
  - vscode-app/resources/provider-prompts/openai.yaml
  - vscode-app/src/providers/ProviderPromptBuilder.ts
  - vscode-app/src/agent/AgentBridge.ts
  - vscode-app/resources/provider-capabilities/atria.yaml
  - changelog.md#unreleased
tags:
  - "@task:T35"
created: 2026-12-01
commits:
  - "4361e41"
closed: 2026-12-01
---

## Goal

When testing **Atria-Dawn** (OpenAI-compatible gateway, `nativeToolCalls=false` in practice for this path), the model often narrates instead of emitting tool calls because the effective system prompt (`resources/provider-prompts/openai.yaml`) tells it to use **native `tool_calls`** while the extension parses tool calls from **text** (`AgentBridge.parseToolCallsFromText`). Align prompts and nudges so Atria-Dawn reliably emits a **single parseable JSON tool call** (`{"name","arguments":{...}}`) when action is required, while keeping existing text-repair/nudge behavior in `AgentBridge`.

## Plan

- [x] Update `vscode-app/resources/provider-prompts/openai.yaml`: replace “native tool_calls field” `toolCallingFormat` with a text-JSON contract (exact JSON object, no fences/DSML, one tool call when acting, `FINAL ANSWER:` allowed when done, relative forward-slash paths). Align `behavioralRules` to “emit JSON tool call object…” not “use tool calls…” ambiguously.
- [x] (Optional) Document Atria intent in `vscode-app/resources/provider-capabilities/atria.yaml` notes (no behavior change; openai.yaml is the active prompt source for that provider id + model override).
- [x] Review `AgentBridge.ts` default text-only / PLAN_ONLY / ACTION nudges: REASONING-to-tools, PLAN_ONLY and default text-only nudges now include the exact parseable JSON shape + offered tool names (`getOfferedToolNames`). Misbehavior nudge left JSON-example-free (T10 anti-loop) and channel-agnostic.
- [x] Manual smoke test deferred to runtime (no live gateway available in this env); parse path unchanged, prompt/nudges aligned.
- [x] Update `vscode-app/changelog.md` under `## [Unreleased]`.
- [x] Run `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` — green.

## Acceptance criteria
- [x] AC1 — `openai.yaml` `toolCallingFormat` specifies a single text-JSON tool-call object, not native `tool_calls` (evidence: `vscode-app/resources/provider-prompts/openai.yaml` `toolCallingFormat`)
- [x] AC2 — REASONING/PLAN_ONLY/default nudges include the exact JSON shape and offered tool names (evidence: `vscode-app/src/agent/AgentBridge.ts` reasoning/plan-only/default nudge blocks)
- [x] AC3 — `tsc --noEmit` exits 0 (evidence: `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` produced no output)

## Log

### [2026-12-01] — Started
- Created task file from analysis of Atria-Dawn session: prompt says native tool_calls while runtime parses text; plan focuses on `openai.yaml` toolCallingFormat + behavioral rules and optional nudges.

### [2026-12-01] — Done
- `openai.yaml` + `ProviderPromptConfigLoader.ts` openai default: text-JSON contract.
- `atria.yaml`: transport/intent note (`@task:T35`).
- `AgentBridge.ts`: REASONING/PLAN_ONLY/default nudges carry exact JSON shape + offered tools.
- changelog `[Unreleased]` Changed bullet added. tsc green.

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T35` removed from src (or kept only where long-lived anchors required; prefer removal at close)
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T35)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated