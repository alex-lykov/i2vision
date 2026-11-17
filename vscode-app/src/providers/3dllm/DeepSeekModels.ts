export const DEEPSEEK_REAL_MODEL = 'deepseek-chat';
export const DEEPSEEK_DEFAULT_MODEL_TYPE = 'default';
export interface DeepSeekModelSelection { model: string; modelType: string; thinking: boolean; search: boolean; vision: boolean; }
export interface DeepSeekSelectionOptions { thinking?: boolean; search?: boolean; vision?: boolean; }
const ALIAS_PRESETS: Record<string, DeepSeekSelectionOptions> = {
  'deepseek-chat': { thinking: false, search: false },
  'deepseek-default': { thinking: false, search: false },
  'deepseek-v4-flash': { thinking: false, search: false },
  'deepseek-v4.1-flash': { thinking: false, search: false },
  'deepseek-v3': { thinking: false, search: false },
  'deepseek-reasoner': { thinking: true, search: false },
  'deepseek-r1': { thinking: true, search: false },
  'deepseek-expert': { thinking: true, search: false },
  'deepseek-v4-pro': { thinking: true, search: false },
  'deepseek-chat-search': { thinking: false, search: true },
  'deepseek-default-search': { thinking: false, search: true },
  'deepseek-reasoner-search': { thinking: true, search: true },
  'deepseek-r1-search': { thinking: true, search: true },
  'deepseek-expert-search': { thinking: true, search: true },
  'deepseek-vision': { vision: true },
};
export function resolveDeepSeekSelection(model: string, opts: DeepSeekSelectionOptions = {}): DeepSeekModelSelection {
  const key = (model || '').trim().toLowerCase();
  const preset = ALIAS_PRESETS[key] ?? {};
  return {
    model: DEEPSEEK_REAL_MODEL,
    modelType: DEEPSEEK_DEFAULT_MODEL_TYPE,
    thinking: opts.thinking ?? preset.thinking ?? false,
    search: opts.search ?? preset.search ?? false,
    vision: opts.vision ?? preset.vision ?? false,
  };
}
export function buildDeepSeekModelId(selection: DeepSeekModelSelection): string {
  // 3dllm sends this alias as `model`. Search-only is 'deepseek-chat-search';
  // 'deepseek-search' is NOT a supported wire model id. (free-deepseek does
  // not use this mapping — it sends a base id + option flags.)
  // (`@anchor:3dllm-alias-wire-model`)
  if (selection.thinking && selection.search) return 'deepseek-reasoner-search';
  if (selection.thinking) return 'deepseek-reasoner';
  if (selection.search) return 'deepseek-chat-search';
  return 'deepseek-chat';
}
export function describeDeepSeekSelection(selection: DeepSeekModelSelection): string {
  const parts: string[] = [selection.model];
  if (selection.thinking) parts.push('thinking');
  if (selection.search) parts.push('search');
  if (selection.vision) parts.push('vision');
  return parts.join('+');
}
