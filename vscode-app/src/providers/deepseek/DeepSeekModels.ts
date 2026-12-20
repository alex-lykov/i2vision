/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * DeepSeek model selection + option resolution for the OFFICIAL API.
 *
 * Contract source: https://api-docs.deepseek.com/ (Models & Pricing,
 * Thinking Mode, Chat Completions API reference).
 *
 * The official API exposes exactly two model ids (`deepseek-flash` and
 * `deepseek-v4-pro`). Everything else — thinking on/off, thinking effort,
 * vision — is a REQUEST OPTION, not a model alias. Aliases only exist so that
 * configurations written for the old naming keep working; they always resolve
 * to a real id + explicit options.
 */

/** Real model ids accepted by POST /chat/completions. */
export const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export type DeepSeekModelId = (typeof DEEPSEEK_MODELS)[number];

/** Default model: cheapest Flash tier, the only one with vision. */
export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-flash';

/** Official OpenAI-compatible base URL. */
export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** Retired ids still accepted by the API; served by DeepSeek-V4.1-Flash. */
export const DEEPSEEK_RETIRED_IDS = ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'] as const;

/** Context window shared by both models. */
export const DEEPSEEK_MAX_CONTEXT_LENGTH = 1_000_000;

/** Output cap: `max_tokens` must be between 1 and 393216. */
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 393_216;

export type DeepSeekReasoningEffort = 'none' | 'low' | 'high' | 'max';

export interface DeepSeekSelectionOptions {
  /** Toggle thinking mode. Omitted => the API default (enabled). */
  thinking?: boolean;
  /** Thinking effort; `none` disables thinking mode. */
  reasoningEffort?: DeepSeekReasoningEffort;
  /** Vision (image input). Only `deepseek-flash` supports it. */
  vision?: boolean;
}

export interface DeepSeekModelSelection {
  /** Real model id sent as `model`. */
  model: DeepSeekModelId;
  /** Whether thinking mode is requested. */
  thinking: boolean;
  /** Effort value to send, or undefined to let the API default apply. */
  reasoningEffort?: DeepSeekReasoningEffort;
  /** Whether image input is requested. */
  vision: boolean;
}

/**
 * Legacy alias -> real id + capability preset.
 *
 * Only names that configurations may already contain are listed; the mapping is
 * lossy on purpose (the retired aliases have no dedicated model today).
 */
const ALIAS_PRESETS: Record<string, { model: DeepSeekModelId } & DeepSeekSelectionOptions> = {
  // Official ids (identity).
  'deepseek-flash': { model: 'deepseek-flash' },
  'deepseek-v4-pro': { model: 'deepseek-v4-pro' },

  // Retired ids: still accepted by the API, normalised here so the request
  // carries a current id.
  'deepseek-v4-flash': { model: 'deepseek-flash' },
  'deepseek-v4-flash-vision-exp': { model: 'deepseek-flash', vision: true },

  // Pre-V4 names: chat/coder were the non-thinking model, reasoner/r1 the
  // thinking one.
  'deepseek-chat': { model: 'deepseek-flash', thinking: false },
  'deepseek-coder': { model: 'deepseek-flash', thinking: false },
  'deepseek-default': { model: 'deepseek-flash', thinking: false },
  'deepseek-reasoner': { model: 'deepseek-flash', thinking: true },
  'deepseek-r1': { model: 'deepseek-flash', thinking: true },
  'deepseek-expert': { model: 'deepseek-v4-pro', thinking: true },
  'deepseek-pro': { model: 'deepseek-v4-pro', thinking: true },

  // Vision variants.
  'deepseek-vision': { model: 'deepseek-flash', vision: true },

  // Search names: the API has no `search` flag — web access is a tool
  // (`deepseek_web_search`). These older ids keep their thinking preset only.
  'deepseek-chat-search': { model: 'deepseek-flash', thinking: false },
  'deepseek-default-search': { model: 'deepseek-flash', thinking: false },
  'deepseek-reasoner-search': { model: 'deepseek-flash', thinking: true },
  'deepseek-r1-search': { model: 'deepseek-flash', thinking: true },
  'deepseek-expert-search': { model: 'deepseek-v4-pro', thinking: true },
};

/** True when `id` is one of the two live model ids. */
export function isDeepSeekModelId(id: string): id is DeepSeekModelId {
  return (DEEPSEEK_MODELS as readonly string[]).includes(id);
}

/**
 * Resolve a requested id/alias + explicit options into the concrete model and
 * the request options to send.
 *
 * Precedence: explicit options > alias preset > API default.
 * `deepseek-v4-pro` does not support vision, so vision is forced off for it.
 */
export function resolveDeepSeekSelection(
  model: string,
  opts: DeepSeekSelectionOptions = {},
): DeepSeekModelSelection {
  const key = (model || '').trim().toLowerCase();
  const preset = ALIAS_PRESETS[key];
  const resolved: DeepSeekModelId = preset?.model ?? DEEPSEEK_DEFAULT_MODEL;

  // Default ON: thinking is enabled by default in the DeepSeek API (effort
  // high). `undefined` means "the user never toggled" — keep the API default
  // rather than overriding it with `false`. Providers that ship their own preset
  // (e.g. `deepseek-reasoner`) can still force `true` / `false`.
  const thinking = opts.thinking ?? preset?.thinking ?? true;
  const reasoningEffort = opts.reasoningEffort ?? preset?.reasoningEffort;
  const visionRequested = opts.vision ?? preset?.vision ?? false;

  return {
    model: resolved,
    // `reasoningEffort: 'none'` is the documented way to disable thinking.
    thinking: reasoningEffort === 'none' ? false : thinking,
    reasoningEffort,
    // Published constraint: Vision is not supported on deepseek-v4-pro.
    vision: resolved === 'deepseek-v4-pro' ? false : visionRequested,
  };
}

/**
 * Normalise a base URL for this API: no trailing slash, and a trailing `/v1`
 * removed because the chat path is appended per request (the `/v1` alias is
 * accepted by the API, but joining blindly would produce `/v1/v1/...`).
 */
export function normalizeDeepSeekBaseUrl(baseUrl: string | undefined): string {
  const raw = (baseUrl || DEEPSEEK_DEFAULT_BASE_URL).trim();
  return raw.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

/** Clamp `max_tokens` into the documented 1..393216 range. */
export function clampDeepSeekMaxTokens(maxTokens: number | undefined, fallback: number): number {
  const value = Number.isFinite(maxTokens as number) && (maxTokens as number) > 0
    ? Math.floor(maxTokens as number)
    : fallback;
  return Math.min(Math.max(value, 1), DEEPSEEK_MAX_OUTPUT_TOKENS);
}

/** Build a display id like `deepseek-flash+thinking:high+vision`. */
export function buildDeepSeekModelId(selection: DeepSeekModelSelection): string {
  const parts: string[] = [selection.model];
  if (selection.thinking) {
    parts.push(selection.reasoningEffort ? `thinking:${selection.reasoningEffort}` : 'thinking');
  }
  if (selection.vision) parts.push('vision');
  return parts.join('+');
}
