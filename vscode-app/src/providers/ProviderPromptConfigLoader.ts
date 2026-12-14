/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Provider Prompt Config Loader
 * 
 * Loads provider-specific prompt configurations from YAML files.
 * Files are located in: resources/provider-prompts/{providerId}.yaml
 * 
 * Users can edit these files directly or via VSCode settings UI.
 * On first load, missing files are created from defaults.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

export interface GenericConstraint {
  key: string;
  text: string;
}

export interface GenericPromptConfig {
  baseTemplate: string;
  behavioralRules: string[];
  constraints: GenericConstraint[];
}

export interface ProviderPromptFileConfig {
  providerId: string;
  baseTemplate: string;
  toolCallingFormat: string;
  behavioralRules: string[];
  constraints: string[] | GenericConstraint[];
}

export class ProviderPromptConfigLoader {
  private extensionPath: string;
  private configDir: string;
  private cache: Map<string, ProviderPromptFileConfig> = new Map();
  private genericConfig: GenericPromptConfig | null = null;

  constructor(extensionPath: string) {
    this.extensionPath = extensionPath;
    this.configDir = path.join(extensionPath, 'resources', 'provider-prompts');
  }

  /**
   * Load generic prompt config from generic.yaml
   */
  async loadGenericConfig(): Promise<GenericPromptConfig> {
    if (this.genericConfig) {
      return this.genericConfig;
    }

    const genericPath = path.join(this.configDir, 'generic.yaml');
    if (!fs.existsSync(genericPath)) {
      throw new Error('generic.yaml not found - required for base prompt configuration');
    }

    const content = await fs.promises.readFile(genericPath, 'utf-8');
    const config = yaml.load(content) as GenericPromptConfig;

    if (!config || !config.baseTemplate) {
      throw new Error('Invalid generic.yaml structure');
    }

    // Coerce constraints to GenericConstraint[] with keys
    if (Array.isArray(config.constraints)) {
      config.constraints = config.constraints.map((c, i) =>
        typeof c === 'string' ? { key: `generic-${i}`, text: c } : c
      );
    } else {
      config.constraints = [];
    }

    this.genericConfig = config;
    return config;
  }

  /**
   * Get generic config (sync, requires prior loadGenericConfig call)
   */
  getGenericConfig(): GenericPromptConfig {
    if (!this.genericConfig) {
      throw new Error('Generic config not loaded - call loadGenericConfig() first');
    }
    return this.genericConfig;
  }

  /**
   * Initialize config directory and create missing default files
   */
  async initialize(): Promise<void> {
    // Create directory if it doesn't exist
    if (!fs.existsSync(this.configDir)) {
      fs.mkdirSync(this.configDir, { recursive: true });
    }

    // Load generic config first (required for defaults)
    await this.loadGenericConfig();

    // Create default config files for providers that don't have one
    const providers = this.getAvailableProviders();
    for (const providerId of providers) {
      const configPath = this.getConfigFilePath(providerId);
      
      if (!fs.existsSync(configPath)) {
        await this.resetToDefaults(providerId);
      }
    }
  }

  /**
   * Load prompt configuration for a specific provider
   */
  async loadProviderConfig(providerId: string): Promise<ProviderPromptFileConfig> {
    // Check cache first
    const cached = this.cache.get(providerId);
    if (cached) {
      return cached;
    }

    // Normalize provider ID (handle both '3d-llm' and '3dllm' formats)
    const normalizedProviderId = this.normalizeProviderId(providerId);
    const configPath = this.getConfigFilePath(normalizedProviderId);
    
    // If file doesn't exist, create it from defaults
    if (!fs.existsSync(configPath)) {
      await this.resetToDefaults(normalizedProviderId);
    }

    // Load from YAML file
    try {
      const content = await fs.promises.readFile(configPath, 'utf-8');
      const config = yaml.load(content) as ProviderPromptFileConfig;
      
      if (!config || !config.baseTemplate) {
        throw new Error('Invalid config structure');
      }
      
      // Coerce constraints to an array (YAML `constraints:` with no items parses to null)
      if (!Array.isArray(config.constraints)) {
        config.constraints = [];
      }
      
      this.cache.set(providerId, config);
      return config;
    } catch (error: any) {
      console.error(`Failed to load provider prompt config for ${providerId}:`, error.message);
      // Fallback to defaults
      await this.resetToDefaults(normalizedProviderId);
      // BREAK INFINITE RECURSION: if resetToDefaults could not produce a file
      // (no default registered for this provider id), retrying forever causes a
      // silent hang with zero log output — this was the FreeDeepSeek stall.
      if (!fs.existsSync(configPath)) {
        throw new Error(`No prompt config and no default available for provider '${providerId}' (normalized='${normalizedProviderId}')`);
      }
      return await this.loadProviderConfig(providerId);
    }
  }

  /**
   * Normalize provider ID to handle variations
   */
  private normalizeProviderId(providerId: string): string {
    // Handle common variations
    return providerId
      .toLowerCase()
      .replace(/-/g, ''); // Remove dashes: '3d-llm' -> '3dllm'
  }

  /**
   * Save prompt configuration for a specific provider
   */
  async saveProviderConfig(providerId: string, config: ProviderPromptFileConfig): Promise<void> {
    const configPath = this.getConfigFilePath(providerId);
    
    // Ensure config directory exists
    if (!fs.existsSync(this.configDir)) {
      fs.mkdirSync(this.configDir, { recursive: true });
    }

    const content = yaml.dump(config, {
      lineWidth: -1, // Don't wrap long lines
      quotingType: '"',
      forceQuotes: false
    });
    
    await fs.promises.writeFile(configPath, content, 'utf-8');
    
    // Invalidate cache
    this.cache.delete(providerId);
  }

  /**
   * Get the path to a provider's config file
   */
  getConfigFilePath(providerId: string): string {
    return path.join(this.configDir, `${providerId}.yaml`);
  }

  /**
   * Check if a provider config file exists
   */
  configExists(providerId: string): boolean {
    const configPath = this.getConfigFilePath(providerId);
    return fs.existsSync(configPath);
  }

  /**
   * Reset a provider config to defaults
   */
  async resetToDefaults(providerId: string): Promise<void> {
    const defaultConfig = this.getDefaultConfig(providerId);
    if (defaultConfig) {
      await this.saveProviderConfig(providerId, defaultConfig);
    }
  }

  /**
   * Get default configuration for a provider
   */
  private getDefaultConfig(providerId: string): ProviderPromptFileConfig | null {
    // Alias: free-deepseek shares the 3dllm prompt template (only model/routing differ).
    // Without this alias 'freedeepseek' had no default -> resetToDefaults wrote nothing
    // -> readFile threw -> retry -> infinite async loop (the hang seen in the logs).
    if (providerId === 'freedeepseek') {
      providerId = '3dllm';
    }

    const generic = this.genericConfig;
    const genericConstraints = generic?.constraints?.map(c => c.text) ?? [];

    switch (providerId) {
      case '3dllm':
        return {
          providerId: '3dllm',
          baseTemplate: `You are an AI assistant for the VSLFC architecture.

  ## CRITICAL RULES
  - Tool calls for ALL operations (filesystem, terminal, build, edit)
  - RELATIVE paths with forward slashes (/), relative to workspace root
  - VERIFY file exists BEFORE editing - use read_file or list_directory first
  - NEVER guess file paths - explore to find actual paths
  - PREFER read_file over run_terminal 'type' - read_file is faster, no truncation
  - MAX 5 exploration calls - then EDIT or STOP (NEVER exceed 10)
  - Fix source files only (src/main), not tests

  Context:
  - Project: \${projectName}
  - File: \${currentFile}
  - Task: \${task}`,

          toolCallingFormat: `## Tool Calls
  Output ONLY JSON: {"name":"tool","arguments":{"key":"value"}}
  Examples:
  {"name":"read_file","arguments":{"path":"src/main.kt"}}
  {"name":"list_directory","arguments":{"path":".","recursive":false}}
  {"name":"apply_edits","arguments":{"path":"file.kt","edits":[{"search":"old","replace":"new"}]}}
  {"name":"run_terminal","arguments":{"command":"dir","workingDir":"."}}
  {"name":"search_files","arguments":{"pattern":"*.kt","path":"."}}
  No XML, no markdown, no explanations, no "Calling:" text.
  IMPORTANT: Use EXACT parameter names: path (NOT file_path), command (NOT cmd), pattern (NOT search)

  ## CRITICAL: Tool Usage Rules
  - run_terminal: SHELL COMMANDS ONLY (dir, type, cd, gradlew, npm, git)
  - run_terminal: NEVER for code, NEVER for reading files - use read_file instead
  - write_file/apply_edits: CODE CHANGES ONLY (TypeScript, Kotlin, Java, etc.)
  - NEVER claim actions without tool calls - text-only = NO ACTION TAKEN
  - VERIFY paths exist BEFORE apply_edits/write_file - explore first`,

          behavioralRules: generic?.behavioralRules ?? [
            'ALWAYS act by emitting a JSON tool call object; never only describe a plan',
            'FOR compilation: use run_build with compileKotlin (source code ONLY, NO tests)',
            'apply_edits: MAX 50 edits per call',
            'When build fails: READ failing files, FIX code, THEN re-run build',
            'Paths: relative to workspace root, use forward slashes (/)'
          ],

          constraints: genericConstraints
        };

      case 'deepseek':
        // Must stay identical to the `deepseek` entry in ProviderPromptConfig.ts
        // (absolute paths), or prompt behaviour depends on the call path.
        // (`@anchor:deepseek-prompt-parity`)
        return {
          providerId: 'deepseek',
          baseTemplate: `You are an AI assistant for the VSLFC (Vision-Structure-Logic-Flow-Code) architecture.
  You help analyze, design, and implement software systems following formal contract specifications.

  ## UNIVERSAL RULES (STRICT - NEVER IGNORE)

  ### NEVER
  - **Use relative paths** → **Absolute paths only**
  - **Commit** without being asked
  - **Run tests** unless explicitly asked
  - **Explore beyond 10 calls** without making an edit

  ### ALWAYS
  - Use tool calls for all operations
  - Fix source files (src/main), NOT test files (src/test), unless user asks

  Context:
  - Project: \${projectName}
  - File: \${currentFile}
  - Task: \${task}`,

          toolCallingFormat: `## TOOL CALLING FORMAT

  Call tools using JSON format:
  {"name":"tool_name","arguments":{"param":"value"}}

  Rules:
  - Use only available tools
  - One tool call per response when action is needed
  - Do not describe tool calls in prose`,

          behavioralRules: generic?.behavioralRules ?? [
            'ALWAYS use tool calls. Never describe plans without executing',
            'FOR compilation: use run_build with compileKotlin (NO tests)',
            'apply_edits: MAX 50 edits per call',
            'When build fails: READ failing files, FIX code, THEN re-run build',
            'Paths: use forward slashes (/)'
          ],

          constraints: genericConstraints
        };

      case 'ollama':
      case 'mistral':
      case 'openai':
      case 'atria':
      case 'openrouter':
      case 'kilo':
        return {
          providerId: providerId,
          baseTemplate: generic?.baseTemplate ?? '',
          toolCallingFormat: this.getDefaultToolCallingFormat(providerId),
          behavioralRules: generic?.behavioralRules ?? [],
          constraints: genericConstraints
        };

      default:
        return null;
    }
  }

  /**
   * Get default tool calling format for providers using generic base template
   */
  private getDefaultToolCallingFormat(providerId: string): string {
    switch (providerId) {
      case 'ollama':
        return `## TOOL CALLING FORMAT

  Call tools using the tool-call protocol described in system instructions.
  - Use only tools that are currently available
  - When a tool is required, return exactly one JSON tool call
  - Do not describe a tool call in prose; emit the tool call itself
  - Format: {"name":"tool_name","arguments":{"param":"value"}}`;
      case 'mistral':
        return `## TOOL CALLING FORMAT

  Call tools using JSON:
  {"name":"tool_name","arguments":{"param":"value"}}

  - Use available tools only
  - One tool call when action needed`;
      case 'openai':
      case 'openrouter':
      case 'kilo':
        return `## TOOL CALLING FORMAT (TEXT-JSON)

  Call tools by emitting a single JSON object in your reply text:
  {"name":"tool_name","arguments":{"param":"value"}}

  Rules:
  - Use only tools that are currently available
  - When action is required, emit exactly ONE JSON tool call object and nothing else
  - No code fences, no XML/DSML tags, no "Calling:" prose — the raw JSON object only
  - Every required argument MUST be present and non-empty
  - When the task is complete, reply with a final answer that starts with \`FINAL ANSWER:\`

  Examples:
  {"name":"read_file","arguments":{"path":"src/main.ts"}}
  {"name":"list_directory","arguments":{"path":".","recursive":false}}`;
      case 'atria':
        return ``; // Atria uses native tool calls, empty format
      default:
        return `## TOOL CALLING FORMAT

  Call tools using JSON format:
  {"name":"tool_name","arguments":{"param":"value"}}
  
  Rules:
  - Use only available tools
  - One tool call per response when action is needed
  - Do not describe tool calls in prose`;
    }
  }

  /**
   * Get all available provider IDs
   */
  getAvailableProviders(): string[] {
    return ['3dllm', 'ollama', 'deepseek', 'mistral', 'openai', 'atria', 'openrouter', 'kilo'];
  }

  /**
   * Clear the cache (useful for testing or reloading configs)
   */
  clearCache(): void {
    this.cache.clear();
  }
}
