#!/usr/bin/env node
/*
 * task-new — allocate the next task id and scaffold a task file.
 *
 * Usage:
 *   node scripts/task-new.js "Short imperative title" [--type spike|feat|fix|chore]
 *   npm run task:new -- "Short imperative title" --type spike
 *
 * Id allocation: scans <root>/tasks/ and <root>/tasks/done/ for files named
 * TNNN-*.md and takes max(TNNN)+1. Hand-copying _template.md is how duplicate
 * ids happen; this makes allocation mechanical.
 *
 * Root resolution mirrors sync-check.js: .git first, tasks/ only as fallback.
 */
const fs = require('fs');
const path = require('path');

function nearestRoot(start) {
  const origin = path.resolve(start);
  let dir = origin;
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  dir = origin;
  while (true) {
    if (fs.existsSync(path.join(dir, 'tasks'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return origin;
}

const ROOT = nearestRoot(process.cwd());
const TASKS = path.join(ROOT, 'tasks');
const DONE = path.join(TASKS, 'done');
const TEMPLATE = path.join(TASKS, '_template.md');

const TYPES = new Set(['spike', 'feat', 'fix', 'chore']);

function parseArgs(argv) {
  let title = '';
  let type = 'feat';
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--type') { type = argv[++i] || ''; continue; }
    if (a.startsWith('--type=')) { type = a.slice('--type='.length); continue; }
    if (!title) title = a;
  }
  return { title: title.trim(), type };
}

const { title, type } = parseArgs(process.argv);

if (!title) {
  console.error('usage: task-new "Short imperative title" [--type spike|feat|fix|chore]');
  process.exit(2);
}
if (!TYPES.has(type)) {
  console.error('task-new: --type must be one of ' + [...TYPES].join(', '));
  process.exit(2);
}
if (!fs.existsSync(TEMPLATE)) {
  console.error('task-new: template not found at ' + TEMPLATE);
  process.exit(1);
}

function maxId(dir) {
  if (!fs.existsSync(dir)) return 0;
  let max = 0;
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^T(\d+)-.*\.md$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

const id = 'T' + (Math.max(maxId(TASKS), maxId(DONE)) + 1);

const slug = (title
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 60)
  .replace(/-+$/, '')) || 'task';

const today = new Date().toISOString().slice(0, 10);
const target = path.join(TASKS, id + '-' + slug + '.md');

if (fs.existsSync(target)) {
  console.error('task-new: refusing to overwrite ' + target);
  process.exit(1);
}

let body = fs.readFileSync(TEMPLATE, 'utf8');
body = body
  .replace(/^id: TNNN$/m, 'id: ' + id)
  .replace(/^title: .*$/m, 'title: ' + JSON.stringify(title))
  .replace(/^type: .*$/m, 'type: ' + type)
  .replace(/^created: YYYY-MM-DD$/m, 'created: ' + today)
  .replace(/TNNN/g, id)
  .replace(/YYYY-MM-DD/g, today)
  // The inherited checklist is feat-shaped (build green, remove @task tags from
  // src, changelog bullet). None of it applies to a spike, so replace it.
  // The `# closed:` line is a commented placeholder, not a real date. The
  // global YYYY-MM-DD replace above would otherwise stamp today's date into
  // it, so a later uncomment would falsely claim the task closed today.
  .replace(/^# closed: \d{4}-\d{2}-\d{2}/m, '# closed: YYYY-MM-DD');

if (type === 'spike') {
  body = body.replace(
    '## Definition of Done',
    '## Outcome\n\nThe decision, in one paragraph, plus a link to the durable doc where it landed\n(ADR, README section, or journal entry). A spike without that link is not done.\n\n## Definition of Done'
  );
}

fs.writeFileSync(target, body, 'utf8');

console.log('created ' + path.relative(ROOT, target));
console.log('  id:    ' + id);
console.log('  type:  ' + type);
if (type === 'spike') {
  console.log('  dod:   ## Outcome + link to the durable doc where the decision landed');
} else {
  console.log('  next:  fill ## Goal and ## Plan, add @task:' + id + ' tags in code');
}
