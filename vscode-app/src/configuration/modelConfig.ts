import * as vscode from 'vscode';

/**
 * Thinking modes supported by the model configuration schema.
 * Mirrors the values declared in package.json.
 */
export type ThinkingMode = 'none' | 'model' | 'tool';

/**
 * Structured model configuration.
 * The `id` field must match the model ID sent to the provider/proxy verbatim.
 */
export interface ModelConfig {
    /** Real provider model ID, e.g. "deepseek-flash" or "deepseek-v4-pro". */
    id: string;
    /** Human-friendly display name for pickers; not used in requests. */
    label?: string;
    provider?: string;
    thinkingSupported: boolean;
    thinkingMode: ThinkingMode;
    contextWindow?: number;
    maxOutputTokens?: number;
    streaming?: boolean;
    options?: Record<string, unknown>;
}

const CONFIG_SECTION = 'vscodeAgent';
// Must match the first entry of the `vscodeAgent.models` default in
// package.json, otherwise `activeModel` points at a model that is not
// declared. (`@anchor:default-model-id`)
const DEFAULT_MODEL_ID = 'deepseek-flash';

/**
 * Read all declared model configurations from VS Code settings.
 */
export function getModels(): ModelConfig[] {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    return config.get<ModelConfig[]>('models', []);
}

/**
 * Return the active model configuration, or undefined if no match is found.
 */
export function getActiveModel(): ModelConfig | undefined {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const activeModelId = config.get<string>('activeModel', DEFAULT_MODEL_ID);
    return getModels().find((model) => model.id === activeModelId);
}

/**
 * Return true only when the user has enabled thinking AND the active model
 * declares support for it via `thinkingSupported`.
 */
export function isThinkingEnabled(): boolean {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const thinkingEnabled = config.get<boolean>('thinkingEnabled', false);
    const activeModel = getActiveModel();
    return thinkingEnabled && (activeModel?.thinkingSupported ?? false);
}

/**
 * Validate the declared model configuration.
 * Returns a list of human-readable errors; empty list means valid.
 */
export function validateModelConfig(): string[] {
    const errors: string[] = [];
    const models = getModels();
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const activeModelId = config.get<string>('activeModel', DEFAULT_MODEL_ID);

    if (models.length === 0) {
        errors.push('vscodeAgent.models must contain at least one model');
    }

    if (!models.some((model) => model.id === activeModelId)) {
        errors.push(
            `vscodeAgent.activeModel "${activeModelId}" does not match any model id`
        );
    }

    return errors;
}