# Provider Capabilities Reference

Declarative capabilities per provider profile (`PROVIDER_PROFILES` in
`src/providers/ProviderProfile.ts`), optionally overridden by YAML overlays in
`resources/provider-capabilities/<providerId>.yaml`
(`@anchor:provider-capability-overlay`). Capabilities drive UI generation,
settings validation, provider request building, and the tool-visibility gate.

## Matrix

| Provider | Function channel | Search executor | Reasoning | Vision | experimental_supported_tools |
|---|---|---|---|---|---|
| `ollama` | prompt | none | — | — | — |
| `mistral` | native | none | — | — | — |
| `deepseek` | native | server (`deepseek_web_search`, `deepseek_read_url`) | `none/low/high/max` | `deepseek-flash` ✅, `deepseek-v4-pro` ❌ | — |
| `free-deepseek` | prompt | proxy | `none/low/high/max` | — | — |
| `3dllm` | prompt | proxy | `none/low/high/max` | — | — |
| `inception` | prompt | none | — (custom params only) | — | — |
| `openai` | native (`toolingOverrides`: `Atria-Dawn` → prompt, YAML) | none | `o1/o1-mini/o3-mini`: `low/high/max`; `Atria-Dawn`: `none/low/medium/high/xhigh/max` | `gpt-4o*`/`o1*`/`o3-mini` ✅, `gpt-3.5-turbo`/`Atria-Dawn` ❌ | `Atria-Dawn` allow-list (YAML, `ui.reflected`) |
| `atria` | prompt | client (Exa via `secrets.yaml`) | `none/low/medium/high/xhigh/max` | ❌ (text-only) | `Atria-Dawn` allow-list (YAML, `ui.reflected`) |
| `kilo` | native (openai-compatible) | client (Exa via `secrets.yaml`) | — | — | — |

## Capability kinds

- **reasoning** (`capabilities.reasoning`) — `supported`, `defaultEffort`,
  `allowedEfforts`, per-model `modelOverrides.allowedEfforts`.
- **vision** (`capabilities.vision`) — `supported`, per-model `modelOverrides`.
- **customParams** (`capabilities.customParams`) — extra request fields for
  OpenAI-compatible gateways (`thinking`, `enable_thinking`, `reasoning_effort`),
  each with `type`, `default`, optional `models`.
- **experimentalSupportedTools** (`capabilities.experimentalSupportedTools`) —
  per-model built-in tool allow-list (Codex `experimental_supported_tools`):
  `mode: allowlist | all | none`, `tools` (for `allowlist`),
  `ui.reflected`. Enforced in `AgentBridge.isToolUsable()`.

## YAML overlays

A provider definition (`resources/providers/<providerId>.yaml`) declares
`providerCapabilities` with only the fields it manages; omitted fields keep the
TypeScript default. Merged by `getProviderProfile()` so all consumers see the
overlay. A separate `.vscode/i2vision/providers/secrets.yaml` (gitignored) holds
provider API keys keyed by provider id and is loaded as a general secret store
plus merged into `providerCapabilities.search` subtrees.

```yaml
# resources/providers/atria.yaml
providerCapabilities:
  search:
    executor: client
    provider: exa
```

```yaml
# .vscode/i2vision/providers/secrets.yaml (gitignored)
atria:
  providerCapabilities:
    search:
      apiKey: "<exa key>"
```

`toolingOverrides` is also overlay-managed (`openai.yaml` pins `Atria-Dawn` to
the prompt channel). See `docs/architecture/provider-architecture.md`
(YAML Capability Overlays) for the data flow.