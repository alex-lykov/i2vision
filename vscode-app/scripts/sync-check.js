#!/usr/bin/env node
/*
 * sync-check — verifies that code tags and doc anchors are consistent.
 *
 * Project-agnostic: the script does NOT assume it lives inside the project
 * it validates. The target root is resolved in this order:
 *
 *   1. --root <path> / --root=<path> CLI argument
 *   2. SYNC_ROOT environment variable
 *   3. process.cwd()  (the folder opened in VSCode / the repo root)
 *   4. nearest ancestor of cwd that contains .git (repository root);
 *      only if no .git exists up-tree, fall back to the nearest ancestor
 *      that contains tasks/
 *
 * Ordering matters: .git is checked FIRST so that a stray `<subdir>/tasks/`
 * folder inside a git repo cannot silently redefine the tracker root to a
 * subproject. `tasks/` is only used as a fallback when there is no repo.
 *
 * Likewise, the source directory defaults to `<repo>/vscode-app/src` — the
 * subproject that owns this script (`<scripts>/../src`) — and only falls back
 * to `<root>` when that does not exist (excluding node_modules, out, dist,
 * .git). Override with `--src <path>` (relative to <root>) or SYNC_SRC.
 *
 * Checks:
 *  1. Every @task:TNNN in the source tree points to an existing task file
 *     (in <root>/tasks/ or <root>/tasks/done/).
 *  2. No @task:TNNN tag references a task that is already done.
 *  3. Every @doc:<FILE>#<anchor> points to an existing '##' or '###' heading
 *     in that file (resolved relative to <root> and, failing that, to the
 *     subproject owning the source directory).
 *
 * Only code files (.ts/.tsx/.js/.jsx) are scanned. Markdown files are the
 * documentation targets, not tag hosts — see the file-scope note on readFiles().
 *
 * Exit code 1 on any violation. Run via `npm run sync:check`.
 */
const fs = require('fs');
const path = require('path');

function argValue(name) {
  const prefix = '--' + name + '=';
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--' + name) return process.argv[i + 1];
    if (a.startsWith(prefix)) return a.slice(prefix.length);
  }
  return undefined;
}

function nearestRoot(start) {
  const origin = path.resolve(start);
  // Pass 1: prefer the git repository root. This is the authoritative
  // project root — a stray `tasks/` folder in a subproject must never
  // win over the actual `.git` directory.
  let dir = origin;
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Pass 2: no git repo anywhere up-tree — fall back to the nearest
  // ancestor that has a `tasks/` directory (non-git projects).
  dir = origin;
  while (true) {
    if (fs.existsSync(path.join(dir, 'tasks'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return origin;
}

const ROOT = path.resolve(
  argValue('root') || process.env.SYNC_ROOT || nearestRoot(process.cwd())
);

// The source tree normally lives in the subproject that owns this script
// (`<repo>/vscode-app/src`), not at the tracker root: the script ships inside
// `vscode-app/scripts/`, so its own `..` is the authoritative `src` location.
// Scanning `<root>` instead would drag in `.vscode-test`, `out/` and vendored
// bundles. Explicit `--src` / SYNC_SRC still wins.
const explicitSrc = argValue('src') || process.env.SYNC_SRC;
const scriptSrc = path.resolve(__dirname, '..', 'src');
const SRC = explicitSrc
  ? path.resolve(ROOT, explicitSrc)
  : (fs.existsSync(scriptSrc) ? scriptSrc : ROOT);

// Subproject that owns SRC (e.g. `<repo>/vscode-app`); @doc: targets are
// resolved against both ROOT and this directory.
const SUB = path.resolve(SRC, '..');

const TASKS = path.join(ROOT, 'tasks');
const DONE = path.join(TASKS, 'done');

const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'build', '.git', '.vscode', '.vscode-test']);

const errors = [];

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// Scan ONLY code files. Markdown is the *target* of @doc: anchors and the
// place where the tag vocabulary is documented — .md files legitimately
// contain `@task:T4` / `@doc:FILE#anchor` as format examples, so scanning
// them produces false positives. Real tags belong in code.
const SELF = path.resolve(__filename);
function readFiles(dir) {
  return walk(dir, [])
    .filter(f => /\.(ts|tsx|js|jsx)$/.test(f))
    // Skip this script: its header comment documents the tag vocabulary
    // (`@task:TNNN`, `@doc:FILE#anchor`) and would otherwise self-flag.
    .filter(f => path.resolve(f) !== SELF);
}

const taskIds = new Map();
function collectTasks(dir, status) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md') || f.startsWith('_')) continue;
    const m = f.match(/^(T\d+)-/);
    if (m) taskIds.set(m[1], status);
  }
}
collectTasks(TASKS, 'open');
collectTasks(DONE, 'done');

for (const file of readFiles(SRC)) {
  const text = fs.readFileSync(file, 'utf8');
  const re = /@task:(T\d+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const id = m[1];
    const status = taskIds.get(id);
    if (!status) {
      errors.push(path.relative(ROOT, file) + ': @task:' + id + ' - no tasks/' + id + '-*.md');
    } else if (status === 'done') {
      errors.push(path.relative(ROOT, file) + ': @task:' + id + ' - task is already done, remove or convert to @anchor:');
    }
  }
}

const anchorCache = new Map();
function headingsOf(fileRel) {
  if (anchorCache.has(fileRel)) return anchorCache.get(fileRel);
  // @doc: targets are repo-relative (`README.md#agent-tasks`), but the README
  // ships inside the subproject that owns src. Headings from both `<root>` and
  // `<root>/vscode-app` are unioned so either layout resolves.
  const candidates = path.isAbsolute(fileRel)
    ? [fileRel]
    : [path.resolve(ROOT, fileRel), path.resolve(SUB, fileRel)];
  const found = candidates.filter(fs.existsSync);
  if (found.length === 0) { anchorCache.set(fileRel, null); return null; }
  const set = new Set();
  for (const abs of found) {
    for (const line of fs.readFileSync(abs, 'utf8').split(/\r?\n/)) {
      const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
      if (!h) continue;
      // GitHub-style slug: lowercase, drop punctuation, keep `_` and `-`.
      const slug = h[1].toLowerCase().replace(/[^a-z0-9\s_-]/g, '').trim().replace(/\s+/g, '-');
      set.add(slug);
    }
  }
  anchorCache.set(fileRel, set);
  return set;
}

for (const file of readFiles(SRC)) {
  const text = fs.readFileSync(file, 'utf8');
  const re = /@doc:([^\s#]+)#([\w-]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const docFile = m[1];
    const anchor = m[2];
    // `<FILE>` is the literal placeholder from the @doc:FILE#anchor vocabulary
    // (e.g. inside generated AGENTS.md guidance), not a real target.
    if (/^<.*>$/.test(docFile)) continue;
    const set = headingsOf(docFile);
    if (set === null) {
      errors.push(path.relative(ROOT, file) + ': @doc:' + docFile + ' - file not found');
    } else if (!set.has(anchor)) {
      errors.push(path.relative(ROOT, file) + ': @doc:' + docFile + '#' + anchor + ' - heading not found');
    }
  }
}

// ---------------------------------------------------------------------------
// Check 4 — acceptance-criteria gate (@task:T7)
//
// A file is "closed" when it lives in tasks/done/ or carries `status: done`.
// A closed task must be evidenced: a `## Acceptance criteria` section whose
// boxes are all `[x]` with an evidence marker, and a non-empty `commits:` list.
// Rules: tasks/README.md#acceptance-criteria-required-before-close
// ---------------------------------------------------------------------------
function parseFrontmatter(text) {
  const m = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
  return m ? m[1] : null;
}

function fmValue(fm, key) {
  // Keys are matched at column 0 only, so the commented-out `# closed:` line
  // shipped in _template.md can never satisfy a lookup for `closed`.
  const re = new RegExp('^' + key + ':[ \\t]*(.*)$', 'm');
  const m = fm.match(re);
  return m ? m[1].trim() : undefined;
}

function commitsList(fm) {
  const lines = fm.split(/\r?\n/);
  const idx = lines.findIndex(l => /^commits:/.test(l));
  if (idx === -1) return [];
  const inline = lines[idx].replace(/^commits:[ \t]*/, '').trim();
  if (inline) return inline === '[]' ? [] : [inline];
  const items = [];
  for (let i = idx + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i])) break;
    const m = lines[i].match(/^\s*-\s*(.+)$/);
    if (m && !/^["']?<.*>["']?$/.test(m[1].trim())) items.push(m[1].trim());
  }
  return items;
}

// An evidence marker is an explicit `evidence:` label, a file:line cite, a
// commit SHA, or a backticked command/path. Bare `(test name)` is not enough.
function hasEvidence(text) {
  if (/evidence\s*:/i.test(text)) return true;
  if (/\b[\w./-]+\.(?:ts|tsx|js|jsx|md|html|json|css|yml|yaml):\d+/.test(text)) return true;
  if (/\b[0-9a-f]{7,40}\b/i.test(text)) return true;
  if (/`[^`\n]+`/.test(text)) return true;
  return false;
}

function validateTaskFile(absFile, locatedInDone) {
  const rel = path.relative(ROOT, absFile).split(path.sep).join('/');
  const lines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/);
  const fm = parseFrontmatter(lines.join('\n'));
  if (!fm) { errors.push(rel + ':1 - missing YAML frontmatter'); return; }

  if (!locatedInDone) {
    errors.push(rel + ':1 - status: done but the file is still in tasks/ (move it to tasks/done/)');
  }

  if (commitsList(fm).length === 0) {
    const ln = lines.findIndex(l => /^commits:/.test(l)) + 1 || 1;
    errors.push(rel + ':' + ln + ' - commits: is empty (append the closing SHA)');
  }

  const start = lines.findIndex(l => /^##\s+acceptance criteria\s*$/i.test(l));
  if (start === -1) {
    errors.push(rel + ':1 - missing "## Acceptance criteria" section');
    return;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^##\s+/.test(lines[i])) { end = i; break; }

  const items = [];
  for (let i = start + 1; i < end; i++) {
    const m = lines[i].match(/^\s*[-*]\s*\[([ xX])\]\s*(.*)$/);
    if (m) items.push({ checked: m[1].toLowerCase() === 'x', line: i + 1, text: m[2] });
    else if (items.length) items[items.length - 1].text += ' ' + lines[i];
  }
  if (items.length === 0) {
    errors.push(rel + ':' + (start + 1) + ' - "## Acceptance criteria" has no criteria');
  }
  for (const it of items) {
    if (!it.checked) errors.push(rel + ':' + it.line + ' - acceptance criterion not checked');
    else if (!hasEvidence(it.text)) {
      errors.push(rel + ':' + it.line +
        ' - checked criterion has no evidence marker (evidence: / file:line / command / SHA)');
    }
  }
}

function mdTaskFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.md') && !f.startsWith('_') && f !== 'README.md')
    .map(f => path.join(dir, f));
}

const toValidate = [];
for (const f of mdTaskFiles(DONE)) toValidate.push([f, true]);
for (const f of mdTaskFiles(TASKS)) {
  if (!/^T\d+-/.test(path.basename(f))) continue;
  const fm = parseFrontmatter(fs.readFileSync(f, 'utf8'));
  if (fm && (fmValue(fm, 'status') || '').trim() === 'done') toValidate.push([f, false]);
}
for (const [f, inDone] of toValidate) validateTaskFile(f, inDone);

if (errors.length) {
  console.error('sync:check failed (root=' + ROOT + ', src=' + SRC + '):');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('sync:check ok (root=' + ROOT + ', src=' + SRC + ', ' + taskIds.size + ' tasks known)');
