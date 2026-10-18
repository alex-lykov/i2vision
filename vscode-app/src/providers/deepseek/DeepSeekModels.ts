/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek model selection + option resolution (standalone provider).
 *
 * The DeepSeek API is driven by ONE real model id. The agent's model
 * "aliases" (chat / reasoner / r1 / expert / search variants / vision)
 * all resolve to that single real id with the appropriate capability
 * flags (thinking / search / vision) toggled on.
 *
 * Mirrors the working 3D-LLM proxy behaviour (3dllm/DeepSeekModels.ts)
 * but is a separate, self-contained module for DeepSeekProvider.
 */

/** The single real model id sent to the DeepSeek API. */
export const DEEPSEEK_REAL_MODEL = 'deepseek-v4.1-flash';

/** Default model-type hint sent alongside the model id. */
export const DEEPSEEK_DEFAULT_MODEL_TYPE = 'default';

/** Backwards-compatible default id. */
export const DEEPSEEK_DEFAULT_MODEL = DEEPSEEK_REAL_MODEL;

export interface DeepSeekModelSelection {
  /** Real model id sent to the API (always DEEPSEEK_REAL_MODEL). */
  model: string;
  /** Optional model type hint for the API (e.g. 'default'). */
  modelType: string;
  thinking: boolean;
  search: boolean;
  vision: boolean;
}

export interface DeepSeekSelectionOptions {
  thinking?: boolean;
  search?: boolean;
  vision?: boolean;
}

/**
 * Alias -> capability presets. Every alias targets the SAME real model id;
 * only capability flags differ. Explicit options always win over presets.
 */
const ALIAS_PRESETS: Record<string, DeepSeekSelectionOptions> = {
  'deepseek-chat': { thinking: false, search: false, vision: false },
  'deepseek-default': { thinking: false, search: false, vision: false },
  'deepseek-v4-flash': { thinking: false, search: false, vision: false },
  'deepseek-v4.1-flash': { thinking: false, search: false, vision: false },
  'deepseek-v3': { thinking: false, search: false, vision: false },
  'deepseek-reasoner': { thinking: true, search: false, vision: false },
  'deepseek-r1': { thinking: true, search: false, vision: false },
  'deepseek-expert': { thinking: true, search: false, vision: false },
  'deepseek-v4-pro': { thinking: true, search: false, vision: false },
  'deepseek-chat-search': { thinking: false, search: true, vision: false },
  'deepseek-default-search': { thinking: false, search: true, vision: false },
  'deepseek-reasoner-search': { thinking: true, search: true, vision: false },
  'deepseek-r1-search': { thinking: true, search: true, vision: false },
  'deepseek-expert-search': { thinking: true, search: true, vision: false },
  'deepseek-vision': { thinking: false, search: false, vision: true },
};

/**
 * Resolve a requested alias (or real id) + explicit options into the
 * concrete model id, model type, and capability flags to send to the API.
 *
 * Precedence: explicit options > alias preset > false.
 * Unknown aliases fall back to the real model with no capabilities.
 */
export function resolveDeepSeekSelection(
  model: string,
  opts: DeepSeekSelectionOptions = {},
): DeepSeekModelSelection {
  const key = (model || '').trim().toLowerCase();
  const preset = ALIAS_PRESETS[key] ?? {};
  return {
    // Always the single real model id - aliases never leak to the API.
    model: DEEPSEEK_REAL_MODEL,
    modelType: DEEPSEEK_DEFAULT_MODEL_TYPE,
    thinking: opts.thinking ?? preset.thinking ?? false,
    search: opts.search ?? preset.search ?? false,
    vision: opts.vision ?? preset.vision ?? false,
  };
}

/** Build a display id like `deepseek-v4.1-flash+thinking+search`. */
export function buildDeepSeekModelId(selection: DeepSeekModelSelection): string {
  const parts = [selection.model];
  if (selection.thinking) parts.push('thinking');
  if (selection.search) parts.push('search');
  if (selection.vision) parts.push('vision');
  return parts.join('+');
}
