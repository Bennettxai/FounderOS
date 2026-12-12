// node --test scripts/fos/scan/s22.test.mjs (S-X-05): the S suite runner on
// fake suites, a fake repo and a fake exec. No real suite runs here.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { goFuncs, hasTitle, judge, runSuites, SUITES } from './s22.mjs';

const NODE_OK = '✔ never-read wins (2ms)\n✔ single source (1ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0\nℹ skipped 0\nℹ todo 0\n';
const GO_OK = (...n) => n.map((x) => `--- PASS: ${x} (0.01s)`).join('\n') + '\nok\n';

/** A fake world: files (rel -> text), go funcs (name -> dirs), and canned outputs by command. */
function world({ files = {}, funcs = {}, outputs = {} } = {}) {
  const calls = [];
  const written = {};
  const deps = {
    exists: (rel) => rel in files,
    read: (rel) => files[rel],
    goFuncs: () => new Map(Object.entries(funcs)),
    write: (rel, text) => void (written[rel] = text),
    exec: (cmd, args, opts) => {
      const key = `${cmd} ${args.join(' ')}`;
      calls.push({ key, opts });
      const hit = Object.entries(outputs).find(([k]) => key.includes(k));
      return hit ? hit[1] : { status: 0, out: '' };
    },
  };
  return { deps, calls, written };
}

const suites = [
  { item: 'S-A', phase: 'P1', kind: 'node', file: 'a.test.mjs' },
  { item: 'S-B', phase: 'P2', kind: 'tsx', file: 'desktop/src/b.test.ts', title: 'never-read wins' },
  { item: 'S-C', phase: 'P2', kind: 'tsx', file: 'desktop/src/b.test.ts', title: 'single source' },
  { item: 'S-D', phase: 'P2', kind: 'go', name: 'TestThing' },
  { item: 'S-E', phase: 'P4', kind: 'go', name: 'TestLater' },
];
const files = { 'a.test.mjs': '', 'desktop/src/b.test.ts': 'test("never-read wins", () => {}); test("single source", () => {});' };
const funcs = { TestThing: ['internal/founderos/security'] };

test('only suites due by the phase run, each file once; all green passes', () => {
  const w = world({ files, funcs, outputs: { '--test a.test.mjs': { status: 0, out: NODE_OK }, 'tsx --test src/b.test.ts': { status: 0, out: NODE_OK }, 'go test': { status: 0, out: GO_OK('TestThing') } } });
  const r = runSuites({ phase: 'P2', suites, deps: w.deps });
  assert.deepEqual(r.failures, []);
  assert.equal(r.due.length, 4);
  assert.equal(w.calls.length, 3, 'b.test.ts runs once for both titles; TestLater (P4) never runs');
  const goCall = w.calls.find((c) => c.key.startsWith('go '));
  assert.equal(goCall.key, 'go test ./internal/founderos/security -run ^(TestThing)$ -count=1 -v');
  assert.equal(goCall.opts.cwd, 'desktop/backend-go');
  assert.match(r.lines[0], /phase P2: 4 suites due across 4 items; 4 items passed/);
});

test('no phase: nothing is due', () => {
  const w = world();
  const r = runSuites({ phase: null, suites, deps: w.deps });
  assert.deepEqual(r.failures, []);
  assert.equal(w.calls.length, 0);
  assert.match(r.lines[0], /no S suite is due yet/);
});

test('a missing file, title or Go func fails by name, and is not run', () => {
  const w = world({ files: { 'desktop/src/b.test.ts': 'test("single source", () => {})' }, funcs: {}, outputs: { tsx: { status: 0, out: NODE_OK } } });
  const r = runSuites({ phase: 'P2', suites, deps: w.deps });
  assert.deepEqual(r.failures.slice(0, 3), ['S-A (P1): missing a.test.mjs', 'S-B (P2): missing test "never-read wins" in desktop/src/b.test.ts', 'S-D (P2): missing Go test TestThing']);
  assert.ok(!w.calls.some((c) => c.key.startsWith('go ') || c.key.includes('a.test.mjs')));
});

test('a skip fails: node, Go, playwright, vitest', () => {
  assert.deepEqual(judge('node', { status: 0, out: 'ℹ pass 3\nℹ skipped 1\nℹ todo 0' }), ['1 skipped']);
  assert.deepEqual(judge('tsx', { status: 0, out: 'ℹ pass 3\nℹ todo 2' }), ['2 todo']);
  assert.deepEqual(judge('go', { status: 0, out: '--- SKIP: TestThing (0.00s)\n    fostest: FOS_TEST_SKIP_DB=1' }, ['TestThing']), ['TestThing skipped']);
  assert.deepEqual(judge('electron', { status: 0, out: '  3 passed (12s)\n  1 skipped' }), ['1 skipped']);
  assert.deepEqual(judge('vitest', { status: 0, out: 'Tests  4 passed | 1 skipped (5)' }), ['skipped or todo tests']);
  // And the clean forms pass.
  assert.deepEqual(judge('electron', { status: 0, out: '  4 passed (12s)' }), []);
  assert.deepEqual(judge('vitest', { status: 0, out: 'Tests  4 passed (4)' }), []);
  assert.deepEqual(judge('semgrep', { status: 0, out: '20/20: ✓ All tests passed' }), []);
  assert.deepEqual(judge('semgrep', { status: 1, out: '19/20: 1 unit tests did not pass' }), ['exit 1', 'semgrep --test did not pass every rule']);
});

test('a failing run, a run with nothing passing, or a title with no passing line fails', () => {
  assert.deepEqual(judge('node', { status: 1, out: 'ℹ pass 0\nℹ fail 2' }), ['exit 1', 'no test passed']);
  assert.deepEqual(judge('go', { status: 0, out: 'ok  \tpkg\t0.1s [no tests to run]' }, ['TestThing']), ["TestThing didn't pass"]);
  const w = world({ files, funcs, outputs: { tsx: { status: 0, out: '✔ single source (1ms)\nℹ pass 1\nℹ skipped 0' }, 'a.test.mjs': { status: 0, out: NODE_OK }, 'go test': { status: 0, out: GO_OK('TestThing') } } });
  const r = runSuites({ phase: 'P2', suites, deps: w.deps });
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /^S-B, S-C: desktop\/src\/b\.test\.ts: "never-read wins" didn't pass/);
});

test('a Go test in two packages is ambiguous and fails', () => {
  const w = world({ funcs: { TestThing: ['internal/a', 'internal/b'] } });
  const r = runSuites({ phase: 'P2', suites: [suites[3]], deps: w.deps });
  assert.deepEqual(r.failures, ['S-D (P2): TestThing is defined in more than one package (internal/a, internal/b)']);
});

test('electron specs build once and run hidden; a failed build fails them all', () => {
  const sp = [
    { item: 'S-X', phase: 'P2', kind: 'electron', file: 'desktop/tests/electron/s22-a.spec.ts', title: 'env' },
    { item: 'S-Y', phase: 'P2', kind: 'electron', file: 'desktop/tests/electron/s22-b.spec.ts' },
  ];
  const f = { 'desktop/tests/electron/s22-a.spec.ts': 'test("env", async () => {})', 'desktop/tests/electron/s22-b.spec.ts': '' };
  const ok = world({ files: f, outputs: { playwright: { status: 0, out: '  ✓  1 tests/electron/s22-a.spec.ts:3:1 › env (2.1s)\n  1 passed' } } });
  assert.deepEqual(runSuites({ phase: 'P2', suites: sp, deps: ok.deps }).failures, []);
  assert.equal(ok.calls.filter((c) => c.key === 'npm run build:dev').length, 1);
  assert.deepEqual(ok.calls.find((c) => c.key.includes('playwright')).opts.env, { FOS_HIDE_WINDOW: '1' });
  const broken = world({ files: f, outputs: { 'build:dev': { status: 1, out: 'vite error' } } });
  const r = runSuites({ phase: 'P2', suites: sp, deps: broken.deps });
  assert.equal(r.failures.length, 2);
  assert.ok(r.failures.every((x) => /the Electron dev build failed/.test(x)));
  assert.ok(!broken.calls.some((c) => c.key.includes('playwright')));
});

test('the import audit script writes its report to .run/ only', () => {
  const sp = [{ item: 'S-I-12', phase: 'P2', kind: 'script', cmd: ['scripts/fos/terminals/import-dry-run', '--audit', '--json'], out: '.run/s22-import-audit.json' }];
  const w = world({ outputs: { 'import-dry-run': { status: 1, out: '{"openedOutsideAllowlist":["/Users/x/secret"]}' } } });
  const r = runSuites({ phase: 'P2', suites: sp, deps: w.deps });
  assert.equal(Object.keys(w.written)[0], '.run/s22-import-audit.json');
  assert.equal(r.failures.length, 1);
  assert.doesNotMatch(r.failures[0], /\/Users\/x/, 'machine paths stay in the report, not the scan output');
});

test('the real SUITES list: every S item of S-security.md §8 is there with its spec phase', () => {
  const items = new Set(SUITES.map((s) => s.item));
  const want = [
    ...['S-TM-01', 'S-TM-02', 'S-TM-03', 'S-TM-04'],
    ...['S-E-01', 'S-E-02', 'S-E-03'],
    ...Array.from({ length: 19 }, (_, i) => `S-H-${String(i + 1).padStart(2, '0')}`),
    ...Array.from({ length: 12 }, (_, i) => `S-I-${String(i + 1).padStart(2, '0')}`),
    ...Array.from({ length: 22 }, (_, i) => `S-SH-${String(i + 1).padStart(2, '0')}`),
    ...['S-X-01', 'S-X-02', 'S-X-03', 'S-X-04', 'S-X-05'],
    ...['S-D-01', 'S-D-02', 'S-D-03', 'S-D-04'],
  ];
  assert.deepEqual(want.filter((i) => !items.has(i)), []);
  assert.deepEqual([...items].filter((i) => !want.includes(i)), []);
  const phase = (i) => new Set(SUITES.filter((s) => s.item === i).map((s) => s.phase));
  for (const i of ['S-H-11', 'S-H-12']) assert.deepEqual([...phase(i)], ['P3']);
  for (const i of want.filter((x) => /^S-(H|I|X)-/.test(x) && !['S-H-11', 'S-H-12'].includes(x))) assert.deepEqual([...phase(i)], ['P2'], i);
  for (const i of want.filter((x) => x.startsWith('S-SH-'))) assert.deepEqual([...phase(i)], ['P4'], i);
  // Every titled entry is a test the item names with "file › title" in the spec.
  for (const s of SUITES.filter((x) => x.title)) assert.ok(s.file, s.item);
});

test('hasTitle and goFuncs read real shapes', () => {
  assert.ok(hasTitle(`test('corrupt json', () => {})`, 'corrupt json'));
  assert.ok(hasTitle('test.describe("gate", () => {})', 'gate'));
  assert.ok(!hasTitle('// the gate runs', 'gate'));
  const root = mkdtempSync(path.join(os.tmpdir(), 'fos-s22-go-'));
  try {
    const dir = path.join(root, 'desktop/backend-go/internal/founderos/security');
    mkdirSync(dir, { recursive: true });
    mkdirSync(path.join(root, 'desktop/backend-go/internal/founderos/security/testdata'), { recursive: true });
    writeFileSync(path.join(dir, 's22_x_test.go'), 'package security_test\n\nfunc TestA(t *testing.T) {}\nfunc FuzzB(f *testing.F) {}\nfunc helper() {}\n');
    writeFileSync(path.join(dir, 'testdata', 'x_test.go'), 'func TestIgnored(t *testing.T) {}\n');
    const m = goFuncs(root);
    assert.deepEqual(m.get('TestA'), ['internal/founderos/security']);
    assert.deepEqual(m.get('FuzzB'), ['internal/founderos/security']);
    assert.equal(m.get('TestIgnored'), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
