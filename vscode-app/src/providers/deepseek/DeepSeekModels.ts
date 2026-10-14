/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek model selection helpers.
 *
 * The proxy historically accepted legacy aliases plus ad-hoc `thinking`/`search`
 * booleans. This module centralises the mapping between the caller-facing
 * "real model + options" surface and the concrete model id sent upstream.
 */

export type DeepSeekModelType = 'chat' | 'reasoner';

/** Model used when the caller does not specify one. */
export const DEEPSEEK_DEFAULT_MODEL_TYPE: DeepSeekModelType = 'chat';

export interface DeepSeekModelSelection {
  /** Base family: `chat` (V3) or `reasoner` (R1). */
  type: DeepSeekModelType;
  /** Chain-of-thought / reasoning enabled. */
  thinking: boolean;
  /** Web-search augmentation enabled. */
  search: boolean;
  /** Vision input enabled. */
  vision: boolean;
}

/** Legacy aliases → canonical family. */
const MODEL_ALIASES: Record<string, DeepSeekModelType> = {
  'deepseek-chat': 'chat',
  'deepseek-v3': 'chat',
  'deepseek-reasoner': 'reasoner',
  'deepseek-r1': 'reasoner',
};

/**
 * Resolve a caller-supplied model string + option bag into a canonical selection.
 * Unknown/empty models fall back to {@link DEEPSEEK_DEFAULT_MODEL_TYPE}.
 */
export function resolveDeepSeekSelection(
  model: string,
  opts: { thinking?: boolean; search?: boolean; vision?: boolean } = {},
): DeepSeekModelSelection {
  const key = (model || '').trim().toLowerCase();
  const aliasType = MODEL_ALIASES[key];
  const baseType = aliasType ?? DEEPSEEK_DEFAULT_MODEL_TYPE;

  // `reasoner` implies thinking unless explicitly disabled; a `thinking: true`
  // flag promotes a `chat` request to the reasoner family.
  const thinking = opts.thinking ?? (baseType === 'reasoner');
  const type: DeepSeekModelType = thinking ? 'reasoner' : baseType;

  return {
    type,
    thinking,
    search: opts.search ?? false,
    vision: opts.vision ?? false,
  };
}

/**
 * Build the concrete model id to send upstream from a canonical selection.
 * Options that the proxy cannot express in the model id are carried separately.
 */
export function buildDeepSeekModelId(selection: DeepSeekModelSelection): string {
  return selection.thinking ? 'deepseek-reasoner' : 'deepseek-chat';
}

/** Human-readable summary for logs / diagnostics. */
export function describeDeepSeekSelection(selection: DeepSeekModelSelection): string {
  const parts: string[] = [selection.type];
  if (selection.search) parts.push('search');
  if (selection.vision) parts.push('vision');
  return parts.join('+');
}