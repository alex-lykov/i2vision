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
 *
 * This module is side-effect free and does not mutate any global state.
 * Wire it into the tool dispatcher: if !guardToolCall(...).ok, short-circuit
 * and return the message instead of executing.
 */

export type GuardCode =
  | 'SHELL_MULTILINE'
  | 'SHELL_NESTED_QUOTES'
  | 'EDIT_EMPTY_MATCH';

export interface GuardResult {
  ok: boolean;
  code?: GuardCode;
  message?: string;
}

const PS_COMMAND_RE = /powershell[^\n]*-command/i;

/**
 * Validate a single tool call. Returns { ok: true } when the call looks safe,
 * or { ok: false, code, message } when it matches a known-bad pattern.
 */
export function guardToolCall(
  toolName: string,
  args: Record<string, any> = {},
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
    const edits = Array.isArray(args.edits) ? args.edits : [];
    if (edits.length === 0) {
      return {
        ok: false,
        code: 'EDIT_EMPTY_MATCH',
        message: 'BLOCKED: apply_edits requires at least one edit entry.',
      };
    }
    const hasSearchText = edits.some((e: any) => {
      const s = e?.search ?? e?.old_string;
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

  return { ok: true };
}
