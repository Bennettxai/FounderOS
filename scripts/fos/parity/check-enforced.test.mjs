// W16-10: node --test scripts/fos/parity/check-enforced.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkEnforced } from './check-enforced.mjs';
import { HERE, RECORDS_DIR } from './lib.mjs';

const funnel = JSON.parse(readFileSync(join(RECORDS_DIR, 'funnel.json'), 'utf8'));

function dirWith(records) {
  const dir = mkdtempSync(join(tmpdir(), 'check-enforced-'));
  for (const r of records) writeFileSync(join(dir, `${r.screen}.json`), JSON.stringify(r));
  return dir;
}
const cli = (args) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [join(HERE, 'check-enforced.mjs'), ...args], { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout}${e.stderr}` };
  }
};

test('a record due in P4 that is still pending fails --phase p4', async () => {
  const dir = dirWith([{ ...funnel, phase: 'P4', status: 'pending' }]);
  const r = await checkEnforced('p4', dir);
  assert.equal(r.ok, false);
  assert.deepEqual(r.late.map((x) => x.screen), ['funnel']);
  const run = cli(['--phase', 'p4', '--dir', dir]);
  assert.equal(run.code, 1);
  assert.match(run.out, /still pending though due by P4: funnel \(W11, P4\)/);
});

test('the same record passes an earlier phase, and passes P4 once enforced', async () => {
  const dir = dirWith([{ ...funnel, phase: 'P4', status: 'pending' }]);
  assert.equal((await checkEnforced('p3', dir)).ok, true);
  const done = dirWith([{ ...funnel, phase: 'P4', status: 'enforced' }]);
  assert.equal((await checkEnforced('p4', done)).ok, true);
  assert.equal(cli(['--phase', 'p9', '--dir', done]).code, 0);
});

test('the real records pass --phase p1', () => {
  const run = cli(['--phase', 'p1']);
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /11 records/);
});

test('no phase is a usage error', () => {
  assert.equal(cli([]).code, 2);
});
