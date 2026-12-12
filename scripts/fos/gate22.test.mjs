// gate22's argument parsing: node --test scripts/fos/gate22.test.mjs
// GATE22_PARSE_ONLY=1 makes the script print what it parsed and stop before it
// touches git, a worktree or a port.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gate22');

function gate(...args) {
  const r = spawnSync('bash', [GATE, ...args], { encoding: 'utf8', env: { ...process.env, GATE22_PARSE_ONLY: '1' } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr };
}

test('a commit and a phase', () => {
  assert.deepEqual(gate('7804bd0e', 'P0'), { code: 0, out: 'commit=7804bd0e phase=P0 skip_perf=0 only=', err: '' });
});

test('the phase is case-insensitive and flags go anywhere', () => {
  assert.equal(gate('--skip-perf', 'main', 'p3').out, 'commit=main phase=P3 skip_perf=1 only=');
});

test('--only takes one step, a comma list, or repeats', () => {
  assert.equal(gate('HEAD', 'P1', '--only', 'go').out, 'commit=HEAD phase=P1 skip_perf=0 only=go');
  assert.equal(gate('HEAD', 'P1', '--only=web,e2e').out, 'commit=HEAD phase=P1 skip_perf=0 only=web,e2e');
  assert.equal(gate('HEAD', 'P1', '--only', 'go', '--only', 'perf').out, 'commit=HEAD phase=P1 skip_perf=0 only=go,perf');
});

test('usage errors exit 2', () => {
  for (const args of [
    [],
    ['HEAD'],
    ['HEAD', 'P0', 'extra'],
    ['HEAD', 'P8'],
    ['HEAD', 'phase0'],
    ['HEAD', 'P0', '--only'],
    ['HEAD', 'P0', '--only', '--skip-perf'],
    ['HEAD', 'P0', '--only', 'nope'],
    ['HEAD', 'P0', '--only=go,nope'],
    ['HEAD', 'P0', '--frobnicate'],
    ['HEAD', 'P0', '--skip-perf', '--only', 'perf'],
    ['$(touch x)', 'P0'],
  ]) {
    const r = gate(...args);
    assert.equal(r.code, 2, `${JSON.stringify(args)} -> ${r.code} ${r.out}`);
    assert.match(r.err, /gate22: /);
    assert.match(r.err, /Usage: scripts\/fos\/gate22/);
  }
});

test('--help prints the usage and the steps', () => {
  const r = gate('--help');
  assert.equal(r.code, 0);
  assert.match(r.out, /Usage: scripts\/fos\/gate22 <commit> <phase>/);
  assert.match(r.out, /Steps: setup go api contracts conformance web e2e layout visual desktop packaged contentlab studio security gitleaks terminals multiplayer perf/);
});
