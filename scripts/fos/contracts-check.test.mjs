// node --test scripts/fos/contracts-check.test.mjs (SPEC §7 gate step 1): the
// offline contracts check passes on the tree and fails when a fixture breaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const check = path.join(root, 'scripts/fos/contracts-check');
const run = (...args) => spawnSync(check, args, { encoding: 'utf8' });

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-contracts-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'contracts'), dir, {
    recursive: true,
    filter: (src) => !src.startsWith(path.join(root, 'contracts', 'conformance')),
  });
  return dir;
}
const edit = (file, fn) => fs.writeFileSync(file, JSON.stringify(fn(JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2));

test('the contracts in the tree pass, and the report is written where asked', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-contracts-report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'report.json');
  const res = run('--out', out);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /offline, FounderOS 2\.2\): \d+ pass, 0 fail/);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(report.mode, 'offline');
  assert.equal(report.summary.ok, true);
  assert.equal(report.fixtures.failed, 0);
});

test('a valid fixture that no longer validates fails the check', (t) => {
  const dir = scratch(t);
  edit(path.join(dir, 'canvas/fixtures/valid/window--video.json'), (w) => ({ ...w, rect: { ...w.rect, w: 100 } }));
  const res = run('--contracts', dir);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /FAIL K1\.fixtures/);
  assert.match(res.stderr, /canvas\/fixtures\/valid\/window--video\.json/);
});

test('an invalid fixture that starts to pass fails the check', (t) => {
  const dir = scratch(t);
  edit(path.join(dir, 'agents/fixtures/invalid/events--state-needs-setup.json'), (e) => ({ ...e, state: 'disabled', state_reason: 'needs_setup' }));
  const res = run('--contracts', dir);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /events--state-needs-setup\.json: passed, but must fail/);
});

test('a schema change that loosens a rule is caught by its fixture', (t) => {
  const dir = scratch(t);
  edit(path.join(dir, 'common.json'), (c) => ({ ...c, $defs: { ...c.$defs, guest_role: { enum: ['view', 'comment', 'edit', 'control'] } } }));
  const res = run('--contracts', dir);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /link--role-control\.json: passed, but must fail/);
});

test('a bad argument is a usage error', () => {
  const res = run('--nope');
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown argument --nope/);
});
