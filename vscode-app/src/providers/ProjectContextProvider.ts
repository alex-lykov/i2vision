/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Project Context Provider
 *
 * Supplies dynamic, workspace-scoped context that is injected into the
 * provider system prompt (in addition to the static provider YAML template):
 *
 *  - AGENTS.md / agents.md     -> persistent project description & rules
 *  - .i2vision/goal.md         -> current generic goal (editable per repo)
 *  - workspace settings         -> `i2vision.projectGoal` override
 *
 * Design goals:
 *  1. Zero runtime dependency on the legacy ProviderPromptConfig.ts.
 *  2. Pure, synchronous-friendly API so it can be wired into
 *     ProviderPromptBuilder without a large refactor.
 *  3. Safe-by-default: every read is bounded in size and failures degrade
 *     silently to an empty contribution (never break the prompt pipeline).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface ProjectContext {
  /** Raw content of AGENTS.md / agents.md, if present. */
  agentsMd?: string;
  /** Explicit goal defined in .i2vision/goal.md or workspace settings. */
  goal?: string;
  /** Absolute path of the workspace root, if known. */
  workspaceRoot?: string;
}

export interface ProjectContextOptions {
  /** Max bytes read from any context file (default 16 KB). */
  maxBytes?: number;
  /** Override goal source. When set, filesystem goal lookup is skipped. */
  goalOverride?: string;
}

const DEFAULT_MAX_BYTES = 16 * 1024;
const AGENTS_CANDIDATES = ['AGENTS.md', 'agents.md', 'Agents.md'];
const GOAL_RELATIVE_PATH = path.join('.i2vision', 'goal.md');

/**
 * Loads dynamic project context. Never throws - returns an empty object on
 * any failure so it is always safe to call from prompt assembly.
 */
export function loadProjectContext(
  workspaceRoot: string | undefined,
  options: ProjectContextOptions = {}
): ProjectContext {
  const ctx: ProjectContext = { workspaceRoot };
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  if (workspaceRoot) {
    ctx.agentsMd = tryReadFirst(workspaceRoot, AGENTS_CANDIDATES, maxBytes);

    if (options.goalOverride === undefined) {
      ctx.goal = tryReadFirst(workspaceRoot, [GOAL_RELATIVE_PATH], maxBytes);
    }
  }

  if (options.goalOverride !== undefined) {
    ctx.goal = options.goalOverride;
  } else if (!ctx.goal) {
    // Fallback: workspace settings `i2vision.projectGoal`.
    try {
      const cfg = vscode.workspace.getConfiguration('i2vision');
      const fromSettings = cfg.get<string>('projectGoal');
      if (fromSettings && fromSettings.trim().length > 0) {
        ctx.goal = fromSettings;
      }
    } catch {
      /* not in a VSCode runtime (tests) - ignore */
    }
  }

  return ctx;
}

/**
 * Renders a project context block suitable for appending to a system prompt.
 * Returns an empty string when no context is available, so callers can do
 * `prompt + buildProjectContextBlock(ctx)` unconditionally.
 */
export function buildProjectContextBlock(
  ctx: ProjectContext,
  options: { header?: string } = {}
): string {
  const sections: string[] = [];
  const header = options.header ?? '## PROJECT CONTEXT (workspace-scoped, always authoritative)';

  if (ctx.agentsMd && ctx.agentsMd.trim().length > 0) {
    sections.push(
      '### Project description (from AGENTS.md)\n' +
        'Treat this as the canonical description of the project. Prefer these\n' +
        'conventions over generic defaults whenever they conflict.\n\n' +
        ctx.agentsMd.trim()
    );
  }

  if (ctx.goal && ctx.goal.trim().length > 0) {
    sections.push(
      '### Current goal\n' +
        'This is the high-level objective driving the current session.\n' +
        'Keep every edit consistent with it.\n\n' +
        ctx.goal.trim()
    );
  }

  if (sections.length === 0) {
    return '';
  }

  return `\n\n${header}\n\n${sections.join('\n\n')}\n`;
}

/**
 * Convenience: load + render in a single call. Useful for call sites that
 * only need the final string.
 */
export function getProjectContextBlock(
  workspaceRoot: string | undefined,
  options: ProjectContextOptions = {}
): string {
  return buildProjectContextBlock(loadProjectContext(workspaceRoot, options));
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

function tryReadFirst(root: string, relatives: string[], maxBytes: number): string | undefined {
  for (const rel of relatives) {
    const abs = path.isAbsolute(rel) ? rel : path.join(root, rel);
    const content = tryReadBounded(abs, maxBytes);
    if (content !== undefined && content.trim().length > 0) {
      return content;
    }
  }
  return undefined;
}

function tryReadBounded(absPath: string, maxBytes: number): string | undefined {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      return undefined;
    }
    const fd = fs.openSync(absPath, 'r');
    try {
      const size = Math.min(stat.size, maxBytes);
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      let text = buf.toString('utf8');
      if (stat.size > maxBytes) {
        text += `\n\n[... truncated at ${maxBytes} bytes ...]`;
      }
      return text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
