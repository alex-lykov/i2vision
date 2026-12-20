// Regression proof for sync-check's acceptance-criteria gate (@task:T7).
// Builds a temp project root with fixtures and runs sync-check.js against it;
// prints the exit code and the matching error line per case, then exits
// non-zero itself if any case behaves unexpectedly.
//
//   node vscode-app/scripts/t7-gate-proof.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't7-gate-'));
fs.mkdirSync(path.join(root, 'tasks', 'done'), { recursive: true });
for (const f of ['_template.md', '_inbox.md', 'README.md']) {
  fs.copyFileSync(path.join(__dirname, '..', '..', 'tasks', f), path.join(root, 'tasks', f));
}

const head = (id, status, commits) =>
  `---\nid: ${id}\ntitle: "${id} fixture"\ntype: fix\nstatus: ${status}\ncommits: ${commits}\n---\n\n## Goal\nfixture\n\n## Acceptance criteria\n`;

const fixtures = {
  'T901-unchecked': head('T901', 'done', '["abc1234"]') + '- [ ] AC1 — outcome (no evidence)\n',
  'T902-noevidence': head('T902', 'done', '["abc1234"]') + '- [x] AC1 — outcome (manual check, no marker)\n',
  'T903-commits-empty': head('T903', 'done', '[]') + '- [x] AC1 — outcome (evidence: ran 2026-11-13)\n',
};
for (const [name, body] of Object.entries(fixtures)) {
  fs.writeFileSync(path.join(root, 'tasks', 'done', name + '.md'), body);
}
fs.writeFileSync(
  path.join(root, 'tasks', 'T904-still-open-done.md'),
  head('T904', 'done', '["abc1234"]') + '- [x] AC1 — outcome (evidence: x)\n'
);

// The gate's src default is `<scripts>/../src`; an explicit --src keeps the
// fixture self-contained and stops it scanning the real tree.
const run = () => {
  const src = path.join(root, 'src');
  fs.mkdirSync(src, { recursive: true });
  return spawnSync(
    process.execPath,
    [path.join(__dirname, 'sync-check.js'), '--root', root, '--src', src],
    { encoding: 'utf8' }
  );
};

let failed = false;
const expect = (label, result, wantExit, wantFile, wantReason) => {
  const lines = result.stderr.split('\n').filter(l => l.includes('  - '));
  const hit = lines.filter(l => l.includes(wantFile) && l.includes(wantReason));
  const ok = result.status === wantExit && hit.length > 0;
  console.log('--- ' + label + ' exit=' + result.status + (ok ? ' OK' : ' FAIL'));
  (hit.length ? hit : lines).forEach(l => console.log(l));
  if (!ok) failed = true;
};

console.log('FIXTURE_ROOT=' + root);
for (const [name, reason] of [
  ['T901-unchecked', 'acceptance criterion not checked'],
  ['T902-noevidence', 'checked criterion has no evidence marker'],
  ['T903-commits-empty', 'commits: is empty'],
]) {
  expect(name, run(), 1, name + '.md', reason);
}
expect('T904-still-open-done', run(), 1, 'T904-still-open-done.md', 'still in tasks/');

const all = run();
const mentions = all.stderr.split('\n').filter(l => /_template|_inbox/.test(l));
const ok5 = all.status === 1 && mentions.length === 0;
console.log('=== FULL RUN exit=' + all.status + ' template/inbox mentions=' + mentions.length + (ok5 ? ' OK' : ' FAIL'));
if (!ok5) failed = true;

// AC4 — a tree whose only closed task is fully evidenced must pass.
fs.rmSync(path.join(root, 'tasks', 'done'), { recursive: true, force: true });
fs.rmSync(path.join(root, 'tasks', 'T904-still-open-done.md'), { force: true });
fs.mkdirSync(path.join(root, 'tasks', 'done'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'tasks', 'done', 'T6-design-implement-agent-tasks-window-with-live-registry.md'),
  head('T6', 'done', '["9085aed"]').replace('## Acceptance criteria\n',
    'closed: 2026-11-13\n## Acceptance criteria\n- [x] AC1 — verified (evidence: `npm run sync:check` exit 0)\n')
);
const clean = run();
console.log('=== CLEAN RUN exit=' + clean.status + (clean.status === 0 ? ' OK' : ' FAIL'));
console.log((clean.stdout || '').trim());
console.log((clean.stderr || '').trim());
if (clean.status !== 0) failed = true;

fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? 'PROOF FAILED' : 'PROOF OK');
process.exit(failed ? 1 : 0);
