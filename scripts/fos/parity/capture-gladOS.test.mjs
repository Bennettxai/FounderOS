// W16-11, W16-12: node --test scripts/fos/parity/capture-gladOS.test.mjs
// The pipeline's refusals, and that it runs only `git rev-parse` and `git archive`
// against the frozen repo and leaves its .git untouched. Nothing here starts GladOS.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  BASE_ENV,
  FROZEN_GIT,
  buildEnv,
  changedHashes,
  check,
  frozenGit,
  hashFrozen,
  measurePlan,
  refuseHeaded,
  refuseScratchInside,
  refuseLowDisk,
  refuseTakenPorts,
  resolveRev,
  tarFiles,
  verifyCopy,
} from './capture-gladOS.mjs';
import { HERE, MANIFEST_FILE, REGIONS_FILE, loadAnnotations, readJson } from './lib.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmpdir(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });

/** A throwaway "frozen" repo with an origin/main ref. */
function frozenRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'frozen-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'hello\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'one');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

test('refuses a scratch path inside the frozen repo', () => {
  const frozen = frozenRepo();
  assert.throws(() => refuseScratchInside(join(frozen, 'scratch'), frozen), /inside the frozen repo/);
  assert.throws(() => refuseScratchInside(frozen, frozen), /inside the frozen repo/);
  // Through a symlink, too.
  const link = join(mkdtempSync(join(tmpdir(), 'link-')), 'to-frozen');
  symlinkSync(frozen, link);
  assert.throws(() => refuseScratchInside(join(link, 'x', 'y'), frozen), /inside the frozen repo/);
  assert.doesNotThrow(() => refuseScratchInside(join(tmpdir(), 'fos-parity-ok'), frozen));
  // A sibling whose name starts the same is not inside.
  assert.doesNotThrow(() => refuseScratchInside(`${frozen}-scratch`, frozen));
});

test('refuses a surviving *_KEY, *_TOKEN or *_SECRET', () => {
  const parent = { LANG: 'en_US.UTF-8', OPENAI_API_KEY: 'sk-x', HOME: '/Users/someone', PATH: '/opt/homebrew/bin:/usr/bin' };
  // The default allow-list drops everything but LANG, LC_ALL and TZ.
  const env = buildEnv({ parent, set: { PATH: '/usr/bin:/bin' } });
  assert.deepEqual(Object.keys(env).sort(), ['LANG', 'PATH']);
  assert.throws(() => buildEnv({ parent, allow: ['LANG', 'OPENAI_API_KEY'] }), /OPENAI_API_KEY survived the environment rebuild/);
  assert.throws(() => buildEnv({ parent: {}, set: { STRIPE_SECRET: 'x' } }), /STRIPE_SECRET in the rebuilt environment/);
  assert.throws(() => buildEnv({ parent: {}, set: { GITHUB_TOKEN: 'x' } }), /GITHUB_TOKEN/);
  // The copy's own loopback dev token is allowed only with its dev value.
  assert.doesNotThrow(() => buildEnv({ parent: {}, set: { GLASSJAW_WORKER_TOKEN: 'dev' } }));
  assert.throws(() => buildEnv({ parent: {}, set: { GLASSJAW_WORKER_TOKEN: 'a-real-one' } }), /GLASSJAW_WORKER_TOKEN/);
  // The instance settings themselves carry no secret.
  assert.doesNotThrow(() => buildEnv({ parent: process.env, set: { PATH: '/usr/bin:/bin', ...BASE_ENV } }));
});

test('refuses a PATH where claude, codex or miosa resolve', () => {
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n');
  chmodSync(join(bin, 'codex'), 0o755);
  assert.throws(() => buildEnv({ parent: {}, set: { PATH: `${bin}:/usr/bin` } }), /codex resolves on the copy's PATH/);
});

test('refuses a taken port', async () => {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await assert.rejects(refuseTakenPorts([port]), new RegExp(`port ${port} already in use`));
  srv.close();
  await new Promise((r) => setTimeout(r, 50));
  await assert.doesNotReject(refuseTakenPorts([port]));
});

test('refuses a headed browser', () => {
  assert.throws(() => refuseHeaded({ argv: ['--headed'], env: {} }), /headless/);
  assert.throws(() => refuseHeaded({ argv: [], env: { PWDEBUG: '1' } }), /headless/);
  assert.throws(() => refuseHeaded({ argv: [], env: { HEADED: '1' } }), /headless/);
  assert.throws(() => refuseHeaded({ argv: [], env: {}, launch: { headless: false } }), /headless/);
  assert.deepEqual(refuseHeaded({ argv: [], env: {} }), { headless: true });
});

test('runs only rev-parse and archive against the frozen repo', () => {
  assert.deepEqual(FROZEN_GIT, ['rev-parse', 'archive']);
  for (const sub of ['fetch', 'checkout', 'pull', 'reset', 'clean', 'gc', 'status', 'worktree', 'config', 'update-ref']) {
    assert.throws(() => frozenGit([sub], { frozen: '/nowhere', run: () => assert.fail('ran git') }), /refused: git/);
  }
  const calls = [];
  frozenGit(['rev-parse', 'origin/main'], { frozen: '/f', run: (args, opts) => calls.push({ args, env: opts.env }) });
  assert.deepEqual(calls[0].args, ['-C', '/f', 'rev-parse', 'origin/main']);
  assert.equal(calls[0].env.GIT_OPTIONAL_LOCKS, '0');
  // The script has one git runner, and it is frozenGit's.
  const src = readFileSync(join(HERE, 'capture-gladOS.mjs'), 'utf8');
  assert.equal(src.match(/['"]git['"]/g)?.length, 1);
  assert.match(src, /const defaultGit = \(args, opts\) => execFileSync\('git'/);
  assert.doesNotMatch(src, /frozenGit\(\[\s*'(?!rev-parse|archive)/);
});

test('a real rev-parse and archive leave the frozen .git unchanged', () => {
  const frozen = frozenRepo();
  const before = hashFrozen(frozen);
  const sha = frozenGit(['rev-parse', 'origin/main'], { frozen }).trim();
  assert.match(sha, /^[0-9a-f]{40}$/);
  const out = mkdtempSync(join(tmpdir(), 'archive-'));
  frozenGit(['archive', '--format=tar', '-o', join(out, 'x.tar'), 'origin/main'], { frozen });
  mkdirSync(join(out, 'x'));
  execFileSync('tar', ['-xf', join(out, 'x.tar'), '-C', join(out, 'x')]);
  assert.equal(readFileSync(join(out, 'x', 'a.txt'), 'utf8'), 'hello\n');
  assert.deepEqual(changedHashes(before, hashFrozen(frozen)), []);
  // And the hashes do see a change.
  git(frozen, 'update-ref', 'refs/remotes/origin/main', 'HEAD~0');
  writeFileSync(join(frozen, 'b.txt'), 'x');
  git(frozen, 'add', 'b.txt');
  assert.deepEqual(changedHashes(before, hashFrozen(frozen)), ['index']);
  git(frozen, 'commit', '-q', '-m', 'two');
  assert.ok(changedHashes(before, hashFrozen(frozen)).includes('refs'));
});

test('--sha: a capture added to the baseline is taken at its commit, by rev-parse and archive only', () => {
  const frozen = frozenRepo();
  const first = resolveRev('origin/main', { frozen });
  writeFileSync(join(frozen, 'a.txt'), 'newer\n');
  git(frozen, 'commit', '-q', '-am', 'two');
  git(frozen, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const before = hashFrozen(frozen);
  assert.notEqual(resolveRev('origin/main', { frozen }), first);
  assert.equal(resolveRev(first.slice(0, 9), { frozen }), first);
  assert.throws(() => resolveRev('nope', { frozen }));
  const copy = mkdtempSync(join(tmpdir(), 'rev-'));
  writeFileSync(join(copy, 'a.txt'), 'hello\n');
  assert.deepEqual(verifyCopy(copy, { frozen, rev: first }), { files: 1, bad: [] });
  assert.deepEqual(verifyCopy(copy, { frozen }).bad, ['a.txt: differs']);
  assert.deepEqual(changedHashes(before, hashFrozen(frozen)), []);
});

test('--check validates the manifest, selectors and environment without starting anything', async () => {
  const manifest = readJson(MANIFEST_FILE);
  const regions = readJson(REGIONS_FILE);
  delete regions.about;
  const r = await check({ manifest, regions, annotations: loadAnnotations(), scratch: join(tmpdir(), 'fos-parity'), argv: [], env: {} });
  // Ports may be in use on a busy machine; everything else must pass.
  assert.deepEqual(r.problems.filter((p) => !/already in use/.test(p)), []);
  assert.ok(r.passed.some((l) => /manifest: 44 captures/.test(l)));
  const bad = structuredClone(manifest);
  bad.captures[0].viewport = [390, 844];
  bad.captures[1].file = 'nope.png';
  const r2 = await check({ manifest: bad, regions, annotations: loadAnnotations(), scratch: join(tmpdir(), 'fos-parity'), argv: ['--headed'], env: {} });
  assert.ok(r2.problems.some((p) => /home: viewport must be 1440 × 900/.test(p)));
  assert.ok(r2.problems.some((p) => /file must be home--full.png/.test(p)));
  assert.ok(r2.problems.some((p) => /headless/.test(p)));
});

test('every record region has a GladOS selector in a measured capture', () => {
  const regions = readJson(REGIONS_FILE);
  delete regions.about;
  const annotations = loadAnnotations();
  const plan = measurePlan(regions, annotations);
  for (const [screen, a] of Object.entries(annotations)) {
    const measured = new Set(Object.values(plan).flat().filter((p) => p.screen === screen).flatMap((p) => p.targets.map((t) => t.id)));
    for (const g of a.regions) assert.ok(measured.has(g.id), `${g.id} is measured by some capture`);
  }
});

test('a reused copy is verified file by file against the archive stream', () => {
  const frozen = frozenRepo();
  mkdirSync(join(frozen, 'deep/er'), { recursive: true });
  const long = 'n'.repeat(120);
  writeFileSync(join(frozen, 'deep/er', `${long}.txt`), 'pax name\n');
  git(frozen, 'add', '.');
  git(frozen, 'commit', '-q', '-m', 'two');
  git(frozen, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const out = mkdtempSync(join(tmpdir(), 'copy-'));
  frozenGit(['archive', '--format=tar', '-o', join(out, 'x.tar'), 'origin/main'], { frozen });
  const names = tarFiles(readFileSync(join(out, 'x.tar'))).map((f) => f.name).sort();
  assert.deepEqual(names, ['a.txt', `deep/er/${long}.txt`]);
  const copy = join(out, 'copy');
  mkdirSync(copy);
  execFileSync('tar', ['-xf', join(out, 'x.tar'), '-C', copy]);
  writeFileSync(join(copy, 'extra-build-output.js'), 'not in the archive');
  assert.deepEqual(verifyCopy(copy, { frozen }), { files: 2, bad: [] });
  writeFileSync(join(copy, 'a.txt'), 'changed\n');
  assert.deepEqual(verifyCopy(copy, { frozen }).bad, ['a.txt: differs']);
});

test('refuses to start on a nearly full disk', () => {
  assert.throws(() => refuseLowDisk(join(tmpdir(), 'not-made-yet', 'x'), 1e18), /GB free under .* the run needs/);
  assert.ok(refuseLowDisk(tmpdir(), 1) > 0);
});
