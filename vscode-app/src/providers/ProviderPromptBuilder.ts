/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * ProviderPromptBuilder - Builds provider-specific system prompts
 * 
 * Loads prompt configurations from YAML files and builds complete system prompts.
 * Config files are located in: resources/provider-prompts/{providerId}.yaml
 */

import type { ProviderRule } from '../agent/settings/model/ProviderRule';
import type { ProviderProfile } from './ProviderProfile';
import { getProviderProfile } from './ProviderProfile';
import { ProviderPromptConfigLoader, type ProviderPromptFileConfig, type GenericConstraint, type GenericPromptConfig } from './ProviderPromptConfigLoader';

export interface ProviderPromptBuilderOptions {
  /** Provider ID (e.g., "ollama", "deepseek", "3dllm") */
  providerId: string;
  /** Template variables for interpolation (e.g., { currentFile: "/path/to/file", task: "..." }) */
  templateVariables: Record<string, string>;
  /** Custom rules from settings store (optional) */
  customRules?: ProviderRule[];
  /** Provider profile for tool/prompt policies (optional, auto-resolved if not provided) */
  providerProfile?: ProviderProfile;
  /** Prompt config loader (optional, for testing) */
  configLoader?: ProviderPromptConfigLoader;
  /** Deprecated: hasNativeTools is no longer used - tool format is defined in YAML */
  hasNativeTools?: boolean;
}

export class ProviderPromptBuilder {
  private static configCache: Map<string, ProviderPromptFileConfig> = new Map();

  /**
   * Build a complete system prompt for the specified provider
   */
  static async build(options: ProviderPromptBuilderOptions): Promise<string> {
    const {
      providerId,
      templateVariables,
      customRules = [],
      providerProfile,
      configLoader,
      hasNativeTools // Deprecated - tool format now defined in YAML
    } = options;

    // Resolve provider profile if not provided
    const profile = providerProfile ?? getProviderProfile(providerId);

    // Load provider prompt config from YAML file
    let config: ProviderPromptFileConfig | undefined;
    
    if (configLoader) {
      config = await configLoader.loadProviderConfig(providerId);
    } else {
      // Use cached config or load from default location
      config = this.configCache.get(providerId);
      if (!config) {
        // Fallback: create loader with extension path
        // This should be initialized by extension.ts
        throw new Error('ProviderPromptBuilder requires configLoader or pre-loaded config');
      }
    }

    // Load generic config for merging
    let genericConfig: GenericPromptConfig | undefined;
    if (configLoader) {
      genericConfig = await configLoader.loadGenericConfig();
    }

    // Start with base template: use the shared VSLFC universal-rules template for
    // providers whose file duplicates it, otherwise fall back to the file's own.
    // (`@anchor:generic-base-template`)
    let prompt = ProviderPromptBuilder.effectiveBaseTemplate(config, genericConfig);

    // Interpolate template variables
    for (const [key, value] of Object.entries(templateVariables)) {
      prompt = prompt.replace(new RegExp(`\\$\\{${key}\\}`, 'g'), value);
    }

    // Append tool calling format
    if (hasNativeTools) {
      // For providers with REAL native tool_calls (OpenAI/GPT-4/Atria):
      // Instruct to use the tool_calls field, not message text.
      // Replicate the prompt-channel discipline: when a tool is needed,
      // emit ONLY the tool call — no prose, no "Let me..." text.
      prompt += '\n\n## TOOL CALLING FORMAT (NATIVE TOOLS)\n\nUse the `tool_calls` field in your response.\nDo NOT output tool calls in your message text.\n\nBEHAVIORAL RULE: When a tool call is needed, emit ONLY the tool call via the `tool_calls` field — no prose, no explanation, no "Let me..." text. Text output alongside tool calls is treated as an empty answer.';
    } else {
      // For text-based tool calling (DeepSeek XML, Ollama JSON):
      // Use provider-specific format from YAML
      prompt += '\n\n' + config.toolCallingFormat;
    }

    // Append behavioral rules: generic baseline merged with provider entries
    // (dedup by exact text; provider-only rules are appended).
    const mergedBehavioralRules = ProviderPromptBuilder.mergeBehavioralRules(config.behavioralRules, genericConfig?.behavioralRules);
    if (mergedBehavioralRules.length > 0 || customRules.length > 0) {
      prompt += '\n\n## BEHAVIORAL RULES\n';
      
      for (const rule of mergedBehavioralRules) {
        prompt += `- ${rule}\n`;
      }
      for (const rule of customRules) {
        const desc = (rule.description && typeof rule.description === 'string') 
          ? rule.description 
          : (rule.id || String(rule.description || 'Unknown rule'));
        const val = rule.defaultValue !== undefined && rule.defaultValue !== null 
          ? (typeof rule.defaultValue === 'string' ? rule.defaultValue : String(rule.defaultValue))
          : '';
        prompt += `- ${desc}${val ? ': ' + val : ''}\n`;
      }
    }

    // Append constraints: generic baseline + per-provider overrides/additions.
    // Common rules (exploration budget, test-file policy) live once in
    // GENERIC_CONSTRAINTS; a provider file only needs to repeat one to override
    // it (matched by topic, so "Maximum 5 exploration…" replaces the 10-call
    // default). Provider-only constraints are appended, so a provider can still
    // add anything unique to it. (`@anchor:generic-constraints-merge`)
    const mergedConstraints = ProviderPromptBuilder.mergeConstraints(config.constraints, genericConfig?.constraints);
    if (mergedConstraints.length > 0) {
      prompt += '\n\n## CONSTRAINTS\n';
      for (const constraint of mergedConstraints) {
        prompt += `- ${constraint}\n`;
      }
    }

    // Append provider-specific tool rules from ProviderProfile
    const toolRules = profile.prompt?.toolRules;
    if (toolRules) {
      prompt += '\n\n## TOOL RULES (PROVIDER-SPECIFIC)\n';
      prompt += toolRules;
    }

    return prompt;
  }

  /**
   * Merge generic constraints with per-provider overrides.
   * Generic constraints (exploration budget, test-file policy) are defined once
   * in generic.yaml; a provider only needs to repeat a constraint to override
   * it (matched by topic — first word after "maximum N " / "no "), otherwise new
   * constraints are appended.
   */
  static mergeConstraints(providerConstraints: string[] | GenericConstraint[], genericConstraints?: GenericConstraint[]): string[] {
    const merged: string[] = [];
    const overriddenKeys = new Set<string>();
    const pcList = Array.isArray(providerConstraints) ? providerConstraints : [];

    // Baseline: generic constraints
    const genericList = genericConstraints ?? [];
    for (const gc of genericList) {
      merged.push(gc.text);
    }

    // Provider constraints override matching generic topics or add new ones
    for (const pc of pcList) {
      const pcText = typeof pc === 'string' ? pc : pc.text;
      const pcKey = typeof pc === 'string' ? ProviderPromptBuilder.constraintTopic(pc) : pc.key;
      const providerTopic = ProviderPromptBuilder.constraintTopic(pcText);
      let matched: GenericConstraint | undefined;
      for (const gc of genericList) {
        if (!overriddenKeys.has(gc.key) && ProviderPromptBuilder.constraintTopic(gc.text) === providerTopic) {
          matched = gc;
          break;
        }
      }
      if (matched) {
        // Replace the generic's entry with the provider override
        const idx = merged.indexOf(matched.text);
        if (idx >= 0) {
          merged[idx] = pcText;
        }
        overriddenKeys.add(matched.key);
      } else {
        // Truly new constraint (not matching any generic topic)
        merged.push(pcText);
      }
    }

    return merged;
  }

  /**
   * Extract the topic word of a constraint (e.g.
   * "Maximum 5 exploration tool calls..." -> "exploration";
   * "No test file modifications..." -> "test").
   */
  private static constraintTopic(constraint: string): string {
    return constraint
      .toLowerCase()
      .trim()
      .replace(/^(maximum \d+ |no |the |a |an )/, '')
      .trim()
      .split(/\s+/)[0];
  }

  /**
   * Use the shared VSLFC base template for providers whose file duplicates the
   * universal-rules block (marker `## UNIVERSAL RULES (STRICT - NEVER IGNORE)`) or
   * only carries the standard VSLFC preamble (no `## ` sections). Providers with a
   * fully custom template (e.g. 3d-llm, inception) keep theirs.
   * (`@anchor:generic-base-template`)
   */
  static effectiveBaseTemplate(config: ProviderPromptFileConfig, genericConfig?: GenericPromptConfig): string {
    const t = (config && typeof config.baseTemplate === 'string') ? config.baseTemplate.trim() : '';
    if (!t) return genericConfig?.baseTemplate ?? '';
    if (t.includes('## UNIVERSAL RULES (STRICT - NEVER IGNORE)')) return genericConfig?.baseTemplate ?? '';
    // Only the standard VSLFC preamble (no other `## ` sections) → inject generic
    if (!t.includes('## ')) return genericConfig?.baseTemplate ?? '';
    return t; // custom template (3d-llm, inception, …)
  }

  /**
   * Merge generic behavioral rules with provider entries.
   * Dedup by exact text; provider-only rules are appended (generic first).
   */
  static mergeBehavioralRules(providerRules: string[], genericRules?: string[]): string[] {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const rule of genericRules ?? []) {
      merged.push(rule);
      seen.add(rule);
    }
    for (const rule of Array.isArray(providerRules) ? providerRules : []) {
      if (!seen.has(rule)) {
        merged.push(rule);
        seen.add(rule);
      }
    }
    return merged;
  }

  /**
   * Build with default fallback (synchronous, uses cached config)
   */
  static buildWithDefaults(options: ProviderPromptBuilderOptions): string {
    // Note: This synchronous version requires config to be pre-loaded
    // Use async build() for automatic loading
    throw new Error('Use async build() method instead of buildWithDefaults()');
  }

  /**
   * Pre-load provider configs (call during extension activation)
   */
  static async preloadConfigs(configLoader: ProviderPromptConfigLoader): Promise<void> {
    const providers = configLoader.getAvailableProviders();
    for (const providerId of providers) {
      const config = await configLoader.loadProviderConfig(providerId);
      this.configCache.set(providerId, config);
    }
  }

  /**
   * Clear cached configs (useful for testing or reloading)
   */
  static clearCache(): void {
    this.configCache.clear();
  }

  /**
   * Set cached config directly (for testing)
   */
  static setConfig(providerId: string, config: ProviderPromptFileConfig): void {
    this.configCache.set(providerId, config);
  }
}
