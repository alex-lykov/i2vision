# Archive — Historical Documentation

This folder holds superseded/stale docs kept for reference.

## Pending relocations (root → here)

These files still sit in `vscode-app/` root and should be moved here via `git mv`
(no agent terminal was available at audit time):

| Root file | Reason | Status |
|-----------|--------|--------|
| `REFACTOR_PLAN.md` | Dated 2026-08-06; goal was to split `AgentBridge.ts`. **The split already happened** (`AgentBridge.CommandExecutor.ts`, `.LegacyTools.ts`, `.Diagnostics.ts`, … exist). | superseded |
| `PROJECT_SUMMARY.md` | Generic summary; superseded by `docs/README.md` index. | verify then archive |

## Relocated to migrations (root → `docs/migrations/`)

| Root file | Target |
|-----------|--------|
| `SETTINGS_MVVM_MIGRATION_PLAN.md` | `docs/migrations/settings-mvvm.md` |

## Relocated to architecture (root → `docs/architecture/`)

| Root file | Target |
|-----------|--------|
| `PROVIDER_VS_GENERIC_SPLIT.md` | `docs/architecture/provider-vs-generic-split.md` (copied; root original awaiting `git mv`) |
| `AGENT_STATE_MACHINE_GAP_ANALYSIS.md` | `docs/architecture/agent-state-machine-gap-analysis.md` |

## Commands (run from `vscode-app/`)

```bash
git mv REFACTOR_PLAN.md                      docs/archive/REFACTOR_PLAN.md
git mv PROJECT_SUMMARY.md                    docs/archive/PROJECT_SUMMARY.md
git mv AGENT_STATE_MACHINE_GAP_ANALYSIS.md   docs/architecture/agent-state-machine-gap-analysis.md
git mv SETTINGS_MVVM_MIGRATION_PLAN.md       docs/migrations/settings-mvvm.md
git rm --cached PROVIDER_VS_GENERIC_SPLIT.md # now duplicated in docs/architecture/
```
