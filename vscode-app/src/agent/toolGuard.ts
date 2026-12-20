/**
 * Pre-flight tool-call guard.
 *
 * Catches known-bad call shapes BEFORE dispatch so the agent gets an
 * actionable error instead of a downstream shell/edit failure.
 *
 * Motivation (observed failure modes on Windows host):
 *  - run_terminal with multi-line commands or PowerShell -Command + nested
 *    quotes returns "Command failed" with no useful detail.
 *  - apply_edits with empty/mismatched search text returns "All edits failed".
 *    Common cause: CRLF vs LF line-ending mismatch between search text and file.
 *  - Missing required parameters (e.g., read_file without path).
 *
 * This module is side-effect free and does not mutate any global state.
 * Wire it into the tool dispatcher: if !guardToolCall(...).ok, short-circuit
 * and return the message instead of executing.
 */

export type GuardCode =
  | 'SHELL_MULTILINE'
  | 'SHELL_NESTED_QUOTES'
  | 'EDIT_EMPTY_MATCH'
  | 'MISSING_REQUIRED_PARAMS';

export interface GuardResult {
  ok: boolean;
  code?: GuardCode;
  message?: string;
}

export interface ToolSchema {
  parameters: {
    type: string;
    properties: Record<string, any>;
    required?: string[];
  };
}

const PS_COMMAND_RE = /powershell[^\n]*-command/i;

/**
 * Canonicalize one apply_edits entry to {search, replace}.
 *
 * Models mix the two documented schemas:
 * {search, replace} and {old_string, new_string} — including the hybrid
 * {new_string: <new>, replace: <old>} where `replace` holds the OLD text.
 * Alias-normalize nested edits[] items to the canonical fields so the
 * guard (and handler) see one shape. (`@anchor:edit-alias-normalization`)
 */
export function canonicalizeEdit(edit: any): any {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return edit;
  const out: Record<string, any> = { ...edit };
  const str = (k: string): string | undefined => (typeof out[k] === 'string' ? out[k] : undefined);

  const hasSearch = str('search') !== undefined || str('old_string') !== undefined
    || str('oldText') !== undefined || str('old_str') !== undefined;
  const hybrid = !hasSearch && str('new_string') !== undefined && str('replace') !== undefined;

  if (hybrid) {
    out.search = out.replace;
    out.replace = out.new_string;
  } else {
    if (str('search') === undefined) {
      const s = str('old_string') ?? str('oldText') ?? str('old_str') ?? str('from');
      if (s !== undefined) out.search = s;
    }
    if (str('replace') === undefined) {
      const r = str('new_string') ?? str('newText') ?? str('new_str') ?? str('to');
      if (r !== undefined) out.replace = r;
    }
  }
  for (const alias of ['old_string', 'oldText', 'old_str', 'from', 'new_string', 'newText', 'new_str', 'to']) {
    delete out[alias];
  }
  return out;
}

/** Canonicalize the edits[] array of an apply_edits arguments object. */
export function canonicalizeApplyEditsArgs(args: Record<string, any>): Record<string, any> {
  if (!args || !Array.isArray(args.edits)) return args;
  return { ...args, edits: args.edits.map(canonicalizeEdit) };
}

/**
 * Validate that all required parameters are present in the arguments.
 * Returns { ok: true } if all required params are present, or { ok: false, ... } with details.
 */
export function validateRequiredParams(
  toolName: string,
  args: Record<string, any>,
  schema: ToolSchema
): GuardResult {
  const required = schema.parameters?.required || [];
  if (required.length === 0) {
    return { ok: true };
  }

  const missing: string[] = [];
  for (const param of required) {
    if (args[param] === undefined || args[param] === null || args[param] === '') {
      missing.push(param);
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      code: 'MISSING_REQUIRED_PARAMS',
      message: `BLOCKED: ${toolName} requires the following parameter(s): ${missing.join(', ')}. All required parameters must be provided.`,
    };
  }

  return { ok: true };
}

/**
 * Validate a single tool call. Returns { ok: true } when the call looks safe,
 * or { ok: false, code, message } when it matches a known-bad pattern.
 */
export function guardToolCall(
  toolName: string,
  args: Record<string, any> = {},
  schema?: ToolSchema,
): GuardResult {
  if (toolName === 'run_terminal') {
    const cmd = String(args.command ?? '');

    if (/\n/.test(cmd)) {
      return {
        ok: false,
        code: 'SHELL_MULTILINE',
        message:
          'BLOCKED: multi-line run_terminal commands fail on this host. ' +
          'Use write_file to drop a script, then ONE run_terminal: node script.js',
      };
    }

    if (PS_COMMAND_RE.test(cmd) && /["'].*["'].*["']/.test(cmd)) {
      return {
        ok: false,
        code: 'SHELL_NESTED_QUOTES',
        message:
          'BLOCKED: PowerShell -Command with nested quotes is unreliable here. ' +
          'Use a single cmd /c statement, or drop a script via write_file.',
      };
    }
  }

  if (toolName === 'apply_edits') {
    const edits = Array.isArray(args.edits) ? args.edits.map(canonicalizeEdit) : [];
    if (edits.length === 0) {
      return {
        ok: false,
        code: 'EDIT_EMPTY_MATCH',
        message: 'BLOCKED: apply_edits requires at least one edit entry.',
      };
    }
    const hasSearchText = edits.some((e: any) => {
      const s = e?.search;
      return typeof s === 'string' && s.length > 0;
    });
    if (!hasSearchText) {
      return {
        ok: false,
        code: 'EDIT_EMPTY_MATCH',
        message:
          'BLOCKED: apply_edits with empty search text always fails. ' +
          'Provide the exact existing text, and match the file line endings ' +
          '(this repo may use CRLF).',
      };
    }
  }

  // Validate required parameters if schema is provided
  if (schema) {
    const paramValidation = validateRequiredParams(toolName, args, schema);
    if (!paramValidation.ok) {
      return paramValidation;
    }
  }

  return { ok: true };
}
