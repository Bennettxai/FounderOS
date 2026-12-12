import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SECTIONS } from '../src/catalog.ts';
import { USAGE, main, parseArgs } from '../src/cli.ts';
import { DEFAULT_PROFILE, UsageError, loadProfile, validateMeta } from '../src/meta.ts';
import { type ModuleLoader, publicBase, run } from '../src/runner.ts';
import { CONTRACTS, readJson, scratchContracts, writeJson } from './helpers.ts';

const TOKEN = 'member-token-do-not-log-7c1e';
const profile = loadProfile(DEFAULT_PROFILE);

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'fos-conf-'));
}

test('the FounderOS profile claims every K section', () => {
  assert.deepEqual(profile.claims, ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10']);
});

test('a bad profile is a usage error', () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, 'p.json'), JSON.stringify({ v: 1, name: 'X', claims: ['K11'] }));
    assert.throws(() => loadProfile(join(dir, 'p.json')), UsageError);
    assert.throws(() => loadProfile(join(dir, 'missing.json')), UsageError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the catalog lists every CONTRACTS conformance bullet, with K5 all [sec]', () => {
  const count = Object.fromEntries(SECTIONS.map((s) => [s.id, s.checks.length]));
  assert.deepEqual(count, { K1: 5, K2: 4, K3: 8, K4: 3, K5: 10, K6: 3, K7: 3, K8: 3, K9: 4, K10: 3 });
  assert.ok(SECTIONS.find((s) => s.id === 'K5')?.checks.every((c) => c.sec));
});

test('offline: every claimed section reports, the report validates, and nothing fails', async () => {
  const r = await run({ mode: 'offline', profile });
  assert.ok(validateMeta('report', r).ok, JSON.stringify(validateMeta('report', r).issues));
  assert.equal(r.summary.fail, 0, JSON.stringify(r.sections.flatMap((s) => s.checks).filter((c) => c.status === 'fail'), null, 2));
  assert.equal(r.summary.ok, true);
  assert.equal(r.target.base, null);
  assert.ok(r.fixtures && r.fixtures.checked >= 200 && r.fixtures.failed === 0);
  const status = Object.fromEntries(r.sections.flatMap((s) => s.checks).map((c) => [c.id, c.status]));
  for (const id of ['K2.1', 'K9.1', 'K10.2']) assert.equal(status[id], 'pass', id);
  for (const s of SECTIONS) assert.equal(status[`${s.id}.fixtures`], 'pass', s.id);
  assert.equal(status['K3.1'], 'skipped');
});

test('offline: a broken fixture fails the run', async () => {
  const dir = scratchContracts();
  try {
    const p = join(dir, 'video', 'fixtures', 'valid', 'timeline--hf-mini.json');
    writeJson(p, { ...readJson<object>(p), fps: 0 });
    const r = await run({ mode: 'offline', profile, contractsDir: dir });
    const k9 = r.sections.find((s) => s.id === 'K9')?.checks ?? [];
    assert.equal(k9.find((c) => c.id === 'K9.fixtures')?.status, 'fail');
    assert.equal(k9.find((c) => c.id === 'K9.1')?.status, 'fail');
    assert.equal(r.summary.ok, false);
    assert.ok(r.fixtures?.failures.some((f) => f.file === 'video/fixtures/valid/timeline--hf-mini.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('online in P0: every claimed check is not_built, and unclaimed sections run nothing', async () => {
  const sub = { ...profile, name: 'Subset', claims: ['K1', 'K9'] as typeof profile.claims };
  const none: ModuleLoader = async () => null;
  const r = await run({ mode: 'online', profile: sub, base: 'http://127.0.0.1:1', member: TOKEN, loadModule: none });
  assert.ok(validateMeta('report', r).ok);
  assert.deepEqual(r.profile.claims, ['K1', 'K9']);
  assert.equal(r.summary.not_built, 9);
  assert.equal(r.summary.pass + r.summary.fail + r.summary.skipped, 0);
  for (const s of r.sections) assert.equal(s.claimed, s.id === 'K1' || s.id === 'K9');
  assert.ok(r.sections.filter((s) => !s.claimed).every((s) => s.checks.length === 0));
});

test('online: the default loader runs the K1, K2, K6 and K8 modules; every other check is not_built', async () => {
  const r = await run({ mode: 'online', profile, base: 'http://127.0.0.1:1', member: TOKEN });
  // K1 (5), K2.1, K2.4, K6 (3, B-63) and K8 (3, P-26) run, and fail against a
  // server that isn't there; K2.2 and K2.3 wait on guest sessions (K5) and say so.
  const ran = r.sections.flatMap((s) => s.checks).filter((c) => c.status !== 'not_built');
  assert.deepEqual(ran.map((c) => c.id), ['K1.1', 'K1.2', 'K1.3', 'K1.4', 'K1.5', 'K2.1', 'K2.4', 'K6.1', 'K6.2', 'K6.3', 'K8.1', 'K8.2', 'K8.3']);
  assert.ok(ran.every((c) => c.status === 'fail'));
  assert.equal(r.summary.not_built, 33);
});

test('online: a section module fills its checks; a throw is a fail; the token never reaches the report', async () => {
  const seen: string[] = [];
  const loader: ModuleLoader = async (name) =>
    name === 'k9.ts'
      ? {
          checks: {
            'K9.2': async (ctx) => {
              seen.push(ctx.member);
              return { status: 'pass', detail: 'snapped to 900..1600' };
            },
            'K9.3': async () => {
              throw new Error(`boom with ${TOKEN.slice(0, 4)}`);
            },
          },
        }
      : null;
  const r = await run({ mode: 'online', profile, base: `https://user:pw@example.test:8443/api/?token=${TOKEN}#x`, member: TOKEN, loadModule: loader });
  const k9 = Object.fromEntries((r.sections.find((s) => s.id === 'K9')?.checks ?? []).map((c) => [c.id, c.status]));
  assert.deepEqual(k9, { 'K9.1': 'not_built', 'K9.2': 'pass', 'K9.3': 'fail', 'K9.4': 'not_built' });
  assert.deepEqual(seen, [TOKEN], 'checks get the token');
  assert.equal(r.target.base, 'https://example.test:8443/api');
  assert.ok(!JSON.stringify(r).includes(TOKEN), 'the token is not in the report');
  assert.ok(validateMeta('report', r).ok);
});

test('publicBase drops credentials, query and fragment', () => {
  assert.equal(publicBase('http://a:b@127.0.0.1:5394/?x=1#y'), 'http://127.0.0.1:5394');
});

test('cli: arguments, defaults and usage errors', () => {
  const a = parseArgs(['--base', 'http://127.0.0.1:5394', '--member', TOKEN, '--profile', DEFAULT_PROFILE], {});
  assert.equal(a.base, 'http://127.0.0.1:5394');
  assert.equal(a.out, 'conformance-report.json');
  assert.equal(parseArgs(['--base', 'http://127.0.0.1:5394'], { FOS_CONFORMANCE_MEMBER: TOKEN }).member, TOKEN);
  assert.equal(parseArgs(['--offline'], {}).offline, true);
  assert.throws(() => parseArgs([], {}), /--base is required/);
  assert.throws(() => parseArgs(['--base', 'http://127.0.0.1:1'], {}), /--member is required/);
  assert.throws(() => parseArgs(['--base', 'ftp://x', '--member', 't'], {}), /http or https/);
  assert.throws(() => parseArgs(['--base', 'http://u:p@x', '--member', 't'], {}), /credentials/);
  assert.throws(() => parseArgs(['--offline', '--out'], {}), /needs a value/);
  assert.throws(() => parseArgs(['--nope'], {}), /unknown argument/);
  assert.match(USAGE, /--base <url> --member <token> --profile <file>/);
});

test('cli: offline writes a valid report and exits 0; a usage error exits 2; --fail-on-not-built exits 1', async () => {
  const dir = tmp();
  const lines: string[] = [];
  const out = { log: (s: string) => lines.push(s), err: (s: string) => lines.push(s) };
  try {
    const report = join(dir, 'conformance-report.json');
    assert.equal(await main(['--offline', '--quiet', '--out', report], out), 0);
    const r = readJson(report);
    assert.ok(validateMeta('report', r).ok);
    assert.equal(r.mode, 'offline');
    assert.equal(await main(['--member', TOKEN], out), 2);
    const online = join(dir, 'online.json');
    // The K1 and K2 checks fail against a server that isn't there.
    assert.equal(await main(['--base', 'http://127.0.0.1:1', '--member', TOKEN, '--quiet', '--out', online], out), 1);
    assert.equal(await main(['--base', 'http://127.0.0.1:1', '--member', TOKEN, '--quiet', '--fail-on-not-built', '--out', online], out), 1);
    assert.ok(!readFileSync(online, 'utf8').includes(TOKEN));
    assert.ok(!lines.join('\n').includes(TOKEN), 'the token is never printed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the contracts directory the runner uses by default is this checkout', () => {
  assert.ok(readFileSync(join(CONTRACTS, 'common.json'), 'utf8').includes('contracts.founderos.invalid'));
});
