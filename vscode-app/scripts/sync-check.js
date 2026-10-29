#!/usr/bin/env node
/*
 * sync-check — verifies that code tags and doc anchors are consistent.
 *
 * Checks:
 *  1. Every @task:TNNN in vscode-app/src points to an existing task file
 *     (in tasks/ or tasks/done/).
 *  2. No @task:TNNN tag references a task that is already done.
 *  3. Every @doc:FILE#anchor points to an existing '##' or '###' heading
 *     in that file (resolved relative to vscode-app/).
 *
 * Exit code 1 on any violation. Run via `npm run sync:check`.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const TASKS = path.join(ROOT, 'tasks');
const DONE = path.join(TASKS, 'done');

const errors = [];

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'out' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function readFiles(dir) {
  return walk(dir, []).filter(f => /\.(ts|tsx|js|md)$/.test(f));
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
  const abs = path.join(ROOT, fileRel);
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
  console.error('sync:check failed:');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('sync:check ok (' + taskIds.size + ' tasks known)');
