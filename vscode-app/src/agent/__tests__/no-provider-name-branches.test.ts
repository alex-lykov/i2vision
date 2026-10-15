/**
 * Guard test (item 4): the agent/orchestration layer must NEVER branch on a
 * provider *name*. Provider differences belong in ProviderProfile data
 * (Layer B) and are read by generic policies (Layer C).
 *
 * Allowed exceptions:
 *  - SettingsPanel.ts (UI enumeration of <option> values)
 *  - this test file itself
 */

import * as fs from 'fs';
import * as path from 'path';

const AGENT_DIR = path.resolve(__dirname, '..');

// Matches: provider === 'ollama' / provider !== 'deepseek' / etc.
const BRANCH_RE = /\b(?:provider|providerType|providerId)\s*[!=]==?\s*['"][a-z0-9-]+['"]/i;

const ALLOWLIST = new Set<string>(['SettingsPanel.ts', 'no-provider-name-branches.test.ts']);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...walk(full));
    } else if (entry.name.endsWith('.ts') && !ALLOWLIST.has(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('no provider-name branches in agent layer', () => {
  it('has no `provider === "<name>"` comparisons outside the allowlist', () => {
    const offenders: string[] = [];
    for (const file of walk(AGENT_DIR)) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (BRANCH_RE.test(line)) {
          offenders.push(`${path.relative(AGENT_DIR, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
