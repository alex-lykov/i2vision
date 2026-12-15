# Progress

Dashboard of active and recently closed tasks. Update at every task
close (see `tasks/README.md#definition-of-done`).

## Active

| ID | Title | Status | Progress | Docs |
|----|-------|--------|----------|------|
| T36 | Free-DeepSeek now uses a boolean reasoning toggle instead of effort levels | in-progress | 20% | tasks/T36-free-deepseek-boolean-reasoning.md |
| T25 | smart_search as IntelliJ-style Search Everywhere (VS Code index + cache) | in-progress | 10% | tasks/T25-implement-smart-search-as-intellij-style-search-everywhere.md |
| T4 | Fix stale AGENTS.md context reload on new session | blocked | 95% | tasks/T4-fix-stale-agents-md-context-reload-on-new-session.md |

> **T4 is `blocked` (2026-11-13):** the cache-invalidation fix is code-complete and
> `tsc` was green, but closing it needs a manual real-extension-host check (fresh
> session picks up edited `AGENTS.md` / `.i2vision/goal.md`, including with a
> `'Null'` session manager) that no agent can perform. It is waiting on a person,
> not on code — hence `blocked`, not `in-progress`.
>
> **Housekeeping (2026-11-01):** `tasks/T3-*.md` removed — it was an untouched
> `_template.md` skeleton that duplicated T4. No work was lost.

## Recently done

| ID | Title | Closed | Task file |
|----|-------|--------|-----------|
| T50 | Guard BELIEF_REVISION text-only completion (nudge instead of silent COMPLETE) | 2026-12-14 | tasks/done/T50-belief-revision-textonly-guard.md |
| T49 | Add Kilo Gateway as a keyless-capable free provider (Auto Free route) | 2026-12-14 | tasks/done/T49-add-kilo-gateway-provider.md |
| T48 | OpenRouter: make the API key optional (keyless free models) | 2026-12-14 | tasks/done/T48-openrouter-keyless-auth.md |
| T47 | Add OpenRouter as a first-class OpenAI-compatible provider (Kilo free-tier gateway) | 2026-12-14 | tasks/done/T47-add-openrouter-provider.md |
| T46 | Cap structured tool-round replay in resumed history (59-call mega round) | 2026-12-13 | tasks/done/T46-history-tool-round-cap.md |
| T45 | Fix HTTP shim stream mismatch: SSE response parsed as JSON | 2026-12-13 | tasks/done/T45-http-shim-stream-mismatch-sse-parsed-as-json.md |
| T44 | Fix Atria tool misbehaviour: empty-argument tool calls and reasoning-only loop | 2026-12-13 | tasks/done/T44-atria-tool-args-loss-and-reasoning-only-loop.md |
| T39 | Align provider config syncing mechanism | 2026-12-06 | tasks/done/T39-align-provider-config-syncing-mechanism.md |
| T40 | State machine COMPLETE dead-end fix (force action mode) | 2026-12-07 | tasks/done/T40-state-machine-deep-revision-exploration-action-pipeline-comp.md |
| T35 | Atria-Dawn: force text-JSON tool calls (prompt/nudge alignment) | 2026-12-01 | tasks/done/T35-atria-dawn-force-text-json-tool-calls-not-native-prompt-mis.md |
| T37 | Refactor provider config — eliminate hardcoded provider cases | 2026-12-05 | tasks/done/T37-refactor-provider-config-eliminate-hardcoded-cases.md |
| T38 | Decouple atria into a fully separate provider | 2026-12-05 | tasks/done/T38-decouple-atria-into-separate-provider.md |
| T28 | Declarative provider capabilities (reasoning, vision, custom params) | 2026-11-26 | tasks/done/T28-declarative-provider-capabilities-reasoning-vision-custom-params.md |
| T27 | DeepSeek official API: reasoning effort, vision, auto-enable with tools | 2026-11-26 | tasks/done/T27-deepseek-official-api-reasoning-effort-vision-ui-controls.md |
| T24 | One provider tool descriptor and one tool-request composer | 2026-11-21 | tasks/done/T24-refactor-provider-tooling-into-declarative-descriptors-with.md |
| T22 | Agent-tab model picker reads `modelProfiles` as array or JSON string | 2026-11-21 | tasks/done/T22-agent-tab-model-picker-reads-modelprofiles-as-array-or-json.md |
| T19 | Restore the single-model contract for the free-deepseek provider | 2026-11-19 | tasks/done/T19-restore-the-single-model-contract-for-the-free-deepseek-prov.md |
| T20 | Align provider settings JSON with the provider profiles | 2026-11-19 | tasks/done/T20-align-provider-settings-json-with-the-provider-profiles.md |
| T21 | Streamed tool calls reach handlers with double-encoded arguments | 2026-11-19 | tasks/done/T21-streamed-tool-calls-reach-handlers-with-double-encoded-argum.md |
| T18 | A follow-up turn carries the replies it already gave | 2026-11-19 | tasks/done/T18-a-follow-up-turn-carries-the-replies-it-already-gave.md |
| T17 | Thinking / web-search / stream switches per provider and per model profile | 2026-11-18 | tasks/done/T17-expose-thinking-web-search-and-stream-toggles-for-the-openai.md |
| T16 | Settings two-pane category navigation with provider-scoped options | 2026-11-17 | tasks/done/T16-settings-two-pane-category-navigation-with-provider-scoped-o.md |
| T15 | free-deepseek: send a proxy-served id with thinking/search as options | 2026-11-17 | tasks/done/T15-free-deepseek-sends-proxy-served-ids-with-thinking-search-as.md |
| T14 | free-deepseek: send the real model id with thinking/search options | 2026-11-17 | tasks/done/T14-free-deepseek-real-model-ids-and-options.md |
| T11 | Single source of truth for the provider list in Settings and the agent tab | 2026-11-15 | tasks/done/T11-single-source-of-truth-for-provider-list-in-settings-and-agent-tab.md |
| T10 | Verify DeepSeek provider: model ids and request options | 2026-11-15 | tasks/done/T10-verify-deepseek-provider-models-and-options.md |
| T9 | Backfill acceptance criteria on pre-gate closed tasks | 2026-11-14 | tasks/done/T9-backfill-acceptance-criteria-on-closed-tasks.md |
| T7 | Enforce acceptance-criteria gate before task close | 2026-11-14 | tasks/done/T7-enforce-acceptance-criteria-gate.md |
| T6 | Design & implement Agent Tasks window with live registry | 2026-11-14 | tasks/done/T6-design-implement-agent-tasks-window-with-live-registry.md |
| T8 | Agent task tracking architecture | 2026-11-10 | tasks/done/T8-agent-task-tracking-architecture.md |
| T5 | Fix blank SVG icon in agent tab | 2026-10-31 | tasks/done/T5-fix-blank-svg-icon-in-agent-tab.md |
| T2 | Task creation triage gate and scripted IDs | 2026-10-29 | tasks/done/T2-task-creation-triage-gate-and-scripted-ids.md |
| T1 | sync-check root resolution | 2026-10-29 | tasks/done/T1-sync-check-root-resolution.md |

## Timeline

```mermaid
gantt
    title Task timeline
    dateFormat  YYYY-MM-DD
    section Done
    T1 sync-check root :done, 2026-10-29, 1d
    T2 triage gate     :done, 2026-10-29, 1d
    T5 icons           :done, 2026-10-31, 1d
    T8 task tracker    :done, 2026-11-04, 6d
    T6 agent tasks     :done, 2026-11-01, 13d
    T7 acceptance gate :done, 2026-11-01, 13d
    T9 backlog backfill :done, 2026-11-14, 1d
    T10 deepseek api    :done, 2026-11-14, 2d
    T11 provider list   :done, 2026-11-15, 1d
    T14 free-deepseek id :done, 2026-11-17, 1d
    T16 settings panes  :done, 2026-11-17, 1d
    T17 request switches :done, 2026-11-18, 1d
    T18 continuation     :done, 2026-11-19, 1d
    T19 free-deepseek one model :done, 2026-11-19, 1d
    T20 settings reconcile :done, 2026-11-19, 1d
    T21 tool arg normalize :done, 2026-11-19, 1d
    T22 model picker json :done, 2026-11-21, 1d
    T24 tooling composer :done, 2026-11-21, 1d
    T35 atria text-json tool calls :done, 2026-12-01, 1d
    T37 provider config refactor :done, 2026-12-05, 2d
    T40 state machine force action :done, 2026-12-07, 0d
    section Now
    T4 context reload  :crit, 2026-10-29, 1d
```
