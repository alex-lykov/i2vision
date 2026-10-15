/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek model catalog + option resolution (standalone).
 *
 * Unlike the 3D-LLM proxy (which maps aliases to a single proxied model),
 * this module exposes REAL DeepSeek models and lets callers toggle
 * capabilities (thinking / search / vision) via explicit options.
 */

export interface DeepSeekModelSelection {
  /** Real model id sent to the API. */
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

export interface DeepSeekModelDescriptor {
  /** Real model id. */
  id: string;
  /** Human-friendly label. */
  label: string;
  /** Default capability flags for this model. */
  defaults: DeepSeekSelectionOptions;
  /** Capabilities the model supports (used to guard option usage). */
  supports: { thinking: boolean; search: boolean; vision: boolean };
}

/** Default real model when none is specified. */
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';

/** Default model-type hint sent alongside the model id. */
export const DEEPSEEK_DEFAULT_MODEL_TYPE = 'default';

/**
 * Real DeepSeek models. The provider works directly with these ids;
 * aliases are resolved to one of them (or passed through as-is).
 */
export const DEEPSEEK_MODELS: DeepSeekModelDescriptor[] = [
  {
    id: 'deepseek-chat',
    label: 'DeepSeek Chat',
    defaults: { thinking: false, search: false, vision: false },
    supports: { thinking: false, search: true, vision: false },
  },
  {
    id: 'deepseek-reasoner',
    label: 'DeepSeek Reasoner',
    defaults: { thinking: true, search: false, vision: false },
    supports: { thinking: true, search: true, vision: false },
  },
  {
    id: 'deepseek-vl',
    label: 'DeepSeek Vision',
    defaults: { thinking: false, search: false, vision: true },
    supports: { thinking: false, search: false, vision: true },
  },
];

/** Map of model id -> descriptor for O(1) lookup. */
const MODEL_BY_ID: Record<string, DeepSeekModelDescriptor> = DEEPSEEK_MODELS.reduce(
  (acc, m) => {
    acc[m.id.toLowerCase()] = m;
    return acc;
  },
  {} as Record<string, DeepSeekModelDescriptor>,
);

/**
 * Backwards-compatible alias map. Each alias resolves to a real model id
 * plus optional capability presets. Kept so existing callers that pass
 * legacy aliases keep working.
 */
const ALIAS_TO_MODEL: Record<string, { model: string; opts: DeepSeekSelectionOptions }> = {
  'deepseek-default': { model: 'deepseek-chat', opts: {} },
  'deepseek-v3': { model: 'deepseek-chat', opts: {} },
  'deepseek-r1': { model: 'deepseek-reasoner', opts: { thinking: true } },
  'deepseek-expert': { model: 'deepseek-reasoner', opts: { thinking: true } },
  'deepseek-chat-search': { model: 'deepseek-chat', opts: { search: true } },
  'deepseek-reasoner-search': { model: 'deepseek-reasoner', opts: { thinking: true, search: true } },
  'deepseek-vision': { model: 'deepseek-vl', opts: { vision: true } },
};

/**
 * Resolve a requested model (real id or alias) + explicit options into the
 * concrete model id, model type, and capability flags to send to the API.
 *
 * Precedence: explicit options > alias preset > model defaults.
 */
export function resolveDeepSeekSelection(
  model: string,
  opts: DeepSeekSelectionOptions = {},
): DeepSeekModelSelection {
  const key = (model || '').trim().toLowerCase();

  // Resolve alias -> real model id, if applicable.
  const alias = ALIAS_TO_MODEL[key];
  const resolvedId = alias?.model ?? key;

  // Find descriptor for defaults/supports (fall back to default model).
  const descriptor = MODEL_BY_ID[resolvedId] ?? MODEL_BY_ID[DEEPSEEK_DEFAULT_MODEL];
  const aliasOpts = alias?.opts ?? {};

  const wantsThinking = opts.thinking ?? aliasOpts.thinking ?? descriptor.defaults.thinking ?? false;
  const wantsSearch = opts.search ?? aliasOpts.search ?? descriptor.defaults.search ?? false;
  const wantsVision = opts.vision ?? aliasOpts.vision ?? descriptor.defaults.vision ?? false;

  return {
    model: descriptor.id,
    modelType: DEEPSEEK_DEFAULT_MODEL_TYPE,
    // Guard unsupported capabilities rather than sending invalid flags.
    thinking: wantsThinking && descriptor.supports.thinking,
    search: wantsSearch && descriptor.supports.search,
    vision: wantsVision && descriptor.supports.vision,
  };
}

/** Build a display id like `deepseek-reasoner+thinking+search`. */
export function buildDeepSeekModelId(selection: DeepSeekModelSelection): string {
  const parts = [selection.model];
  if (selection.thinking) parts.push('thinking');
  if (selection.search) parts.push('search');
  if (selection.vision) parts.push('vision');
  return parts.join('+');
}
