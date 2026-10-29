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
 * Likewise, the source directory defaults to `<root>/src` when it exists,
 * otherwise to `<root>` itself (excluding node_modules, out, dist, .git).
 * Override with --src <path> or SYNC_SRC.
 *
 * Checks:
 *  1. Every @task:TNNN in the source tree points to an existing task file
 *     (in <root>/tasks/ or <root>/tasks/done/).
 *  2. No @task:TNNN tag references a task that is already done.
 *  3. Every @doc:<FILE>#<anchor> points to an existing '##' or '###' heading
 *     in that file (resolved relative to <root>).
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

const explicitSrc = argValue('src') || process.env.SYNC_SRC;
const SRC = explicitSrc
  ? path.resolve(ROOT, explicitSrc)
  : (fs.existsSync(path.join(ROOT, 'src')) ? path.join(ROOT, 'src') : ROOT);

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
  const abs = path.isAbsolute(fileRel) ? fileRel : path.resolve(ROOT, fileRel);
  if (!fs.existsSync(abs)) { anchorCache.set(fileRel, null); return null; }
  const text = fs.readFileSync(abs, 'utf8');
  const set = new Set();
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (h) {
      const slug = h[1].toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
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
    const set = headingsOf(docFile);
    if (set === null) {
      errors.push(path.relative(ROOT, file) + ': @doc:' + docFile + ' - file not found');
    } else if (!set.has(anchor)) {
      errors.push(path.relative(ROOT, file) + ': @doc:' + docFile + '#' + anchor + ' - heading not found');
    }
  }
}

if (errors.length) {
  console.error('sync:check failed (root=' + ROOT + ', src=' + SRC + '):');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('sync:check ok (root=' + ROOT + ', src=' + SRC + ', ' + taskIds.size + ' tasks known)');
