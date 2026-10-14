# 3D-LLM Provider Refactor: Real Models + Options

Status: **in progress**

## Goal

Refactor `ThreeDLlmProvider` so it talks to the FreeDeepseekAPI proxy in terms of
**real model + explicit options** instead of legacy per-model aliases.

## Background (proxy topology)

Source: https://github.com/ForgetMeAI/FreeDeepseekAPI (section "Модели")

Since **2026-09-10** DeepSeek merged the Web-chat modes (Быстрый / Эксперт /
Распознавание) into ONE smart mode on **DeepSeek-V4.1-Flash**. There is no
per-model selector any more. Every request goes to Web `model_type: "default"`
and differs ONLY by:

- `thinking_enabled` — Глубокое мышление
- `search_enabled` — Web search
- image upload — `deepseek-vision` (on by default)

The old aliases (`deepseek-chat`, `deepseek-reasoner`, `deepseek-chat-search`, ...)
are kept by the proxy for backward compatibility but are just **presets** of those
two booleans.

## Working aliases (reference table)

| Alias | Thinking | Web search | Comment |
|---|---|---|---|
| `deepseek-chat` | no | no | basic chat |
| `deepseek-default` | no | no | compatible alias |
| `deepseek-v4-flash` | no | no | official API name |
| `deepseek-v4.1-flash` | no | no | current web-chat model |
| `deepseek-v3` | no | no | deprecated |
| `deepseek-reasoner` | yes | no | thinking |
| `deepseek-r1` | yes | no | R1-compatible |
| `deepseek-chat-search` | no | yes | search |
| `deepseek-reasoner-search` | yes | yes | thinking + search |
| `deepseek-expert` | yes | no | deprecated |
| `deepseek-v4-pro` | yes | no | deprecated |
| `deepseek-vision` | - | - | image upload |

## Design

New module `src/providers/3dllm/DeepSeekModels.ts` (proxy-owned helper, not a separate provider):

- `DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash'` — the single real model.
- `DEEPSEEK_DEFAULT_MODEL_TYPE = 'default'` — upstream `model_type`.
- `interface DeepSeekModelSelection { model; modelType; thinking; search; vision }`
- `resolveDeepSeekSelection(model, opts)` — aliases parsed as presets, explicit
  `opts` always win.
- `buildDeepSeekModelId(selection)` — OpenAI-compatible id derived from options.
- `describeDeepSeekSelection(selection)` — log summary.

`ThreeDLlmProvider.callAPI` now:

1. resolves a `DeepSeekModelSelection` from `request.model` + option flags
   (`thinking` / `thinking_enabled`, `search` / `search_enabled`, `vision`);
2. builds the upstream `model` id via `buildDeepSeekModelId`;
3. writes `body.model`, `body.thinking`, `body.search`, `body.vision` from the
   selection.

## Progress

- [x] Create `DeepSeekModels.ts` (real model + option presets)
- [x] Refactor `ThreeDLlmProvider.callAPI` to use the selection
- [x] Fix body mapping (`body.model` / `thinking` / `search` / `vision`)
- [x] TypeScript build passes (`tsc --noEmit` EXIT=0)
- [ ] Commit changes
- [ ] Optional: surface `vision`/`search` toggles in UI settings
- [ ] Optional: add unit tests for `resolveDeepSeekSelection`

## Notes

- The proxy also exposes `GET /v1/model-capabilities` for the authoritative
  alias → real mode mapping; consider consuming it in the future instead of a
  hardcoded preset table.
- `deepseek-vision` is the same unified mode; image upload controlled by
  `DEEPSEEK_IMAGE_UPLOAD` on the proxy side.
