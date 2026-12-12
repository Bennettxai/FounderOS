// s22 for security-scan (S-X-05, SPEC §7 step 5): every S suite that is due
// by the current 2.2 phase runs, and the check fails when one is missing (its
// file, its named test or its Go func isn't in the repo), fails, or skips
// anything. The phase is s22-phase.mjs's (FOS22_PHASE, else the newest
// fos22-p<n> tag); with no phase, nothing is due yet.
//
// SUITES is S-security.md §8 item by item: the item, its phase and the test
// it names. A "file › title" test needs that title in the file and a passing
// line for it in the run's output. Go tests are found by func name under
// desktop/backend-go/internal and cmd (the spec names the package for most;
// searching keeps a moved test from going missing silently). Electron specs
// run hidden (FOS_HIDE_WINDOW=1) after one dev build. S-I-12 runs T-47's
// dry run on this Mac (CR64) with its report in .run/, never committed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { currentPhase, reached } from '../s22-phase.mjs';

const D = 'desktop/src/main/security';
const E = 'desktop/tests/electron';
const go = (item, phase, name, extra = {}) => ({ item, phase, kind: 'go', name, ...extra });
const tsx = (item, phase, file, title) => ({ item, phase, kind: 'tsx', file, ...(title ? { title } : {}) });
const node = (item, phase, file, title) => ({ item, phase, kind: 'node', file, ...(title ? { title } : {}) });
const electron = (item, phase, file, title) => ({ item, phase, kind: 'electron', file, ...(title ? { title } : {}) });
const e2e = (item, phase, file, title) => ({ item, phase, kind: 'web-e2e', file, ...(title ? { title } : {}) });

/** S-security.md §8, in its order. */
export const SUITES = [
  // P0: threat models.
  node('S-TM-01', 'P0', 'scripts/fos/s22-tm-check.test.mjs'),
  node('S-TM-02', 'P0', 'scripts/fos/s22-tm-check.test.mjs'),
  node('S-TM-03', 'P0', 'scripts/fos/s22-tm-check.test.mjs'),
  node('S-TM-04', 'P0', 'scripts/fos/security-docs-check.test.mjs'),
  // P1: the local browser view.
  tsx('S-E-01', 'P1', `${D}/browser-local.test.ts`),
  electron('S-E-02', 'P1', `${E}/s22-browser-local.spec.ts`),
  electron('S-E-03', 'P1', `${E}/s22-browser-local.spec.ts`),
  // P2: harnesses.
  tsx('S-H-01', 'P2', `${D}/pty-env.test.ts`),
  electron('S-H-02', 'P2', `${E}/s22-harness.spec.ts`, 'env'),
  tsx('S-H-03', 'P2', `${D}/harness-policy.test.ts`, 'cwd'),
  tsx('S-H-04', 'P2', `${D}/bypass-flags.test.ts`),
  go('S-H-04', 'P2', 'TestBypassFlagListsAgree'),
  tsx('S-H-05', 'P2', `${D}/harness-policy.test.ts`, 'seeded presets'),
  electron('S-H-06', 'P2', `${E}/s22-harness.spec.ts`, 'prompt corpus'),
  tsx('S-H-07', 'P2', `${D}/binary-resolve.test.ts`),
  go('S-H-07', 'P2', 'TestHarnessPinScopedToMachine'),
  electron('S-H-08', 'P2', `${E}/s22-harness.spec.ts`, 'gate'),
  go('S-H-09', 'P2', 'TestHarnessesOffOutsideOperatorMode'),
  go('S-H-10', 'P2', 'TestHostedBuildHasNoHarnessOrImporter'),
  { item: 'S-H-10', phase: 'P2', kind: 'vitest', file: 'web/tests/security/s22-bundles.test.ts' },
  electron('S-H-13', 'P2', `${E}/s22-harness.spec.ts`, 'configs'),
  go('S-H-14', 'P2', 'TestHarnessLaunchWritesSecurityEvent'),
  electron('S-H-15', 'P2', `${E}/s22-daemon.spec.ts`),
  electron('S-H-16', 'P2', `${E}/s22-daemon.spec.ts`, 'logs'),
  node('S-H-17', 'P2', 'scripts/fos/scan/ported.test.mjs'),
  go('S-H-18', 'P2', 'TestNoPermissionBypassFlags'),
  tsx('S-H-18', 'P2', 'desktop/tests/s22-no-runner.test.ts'),
  node('S-H-19', 'P2', 'scripts/fos/s22-pg-auth.test.mjs'),
  // P2: the importer.
  tsx('S-I-01', 'P2', `${D}/read-guard.test.ts`),
  { item: 'S-I-01', phase: 'P2', kind: 'semgrep' },
  tsx('S-I-02', 'P2', `${D}/read-guard.test.ts`, 'never-read wins'),
  tsx('S-I-03', 'P2', `${D}/import-canary.test.ts`),
  electron('S-I-03', 'P2', `${E}/s22-import-canary.spec.ts`),
  tsx('S-I-04', 'P2', `${D}/import-canary.test.ts`, 'corrupt json'),
  tsx('S-I-05', 'P2', `${D}/import-canary.test.ts`, 'sqlite'),
  tsx('S-I-05', 'P2', `${D}/import-sql.test.ts`),
  tsx('S-I-06', 'P2', `${D}/import-canary.test.ts`, 'git'),
  tsx('S-I-07', 'P2', `${D}/import-canary.test.ts`, 'paths and presets'),
  electron('S-I-08', 'P2', `${E}/s22-import-canary.spec.ts`, 'gate'),
  electron('S-I-09', 'P2', `${E}/s22-import-canary.spec.ts`, 'scripts need a confirmed hash'),
  go('S-I-10', 'P2', 'TestImportRecordsRefuseSecretShapes'),
  tsx('S-I-11', 'P2', `${D}/read-guard.test.ts`, 'single source'),
  { item: 'S-I-12', phase: 'P2', kind: 'script', cmd: ['scripts/fos/terminals/import-dry-run', '--audit', '--json'], out: '.run/s22-import-audit.json' },
  // P2: cross-cutting gates.
  node('S-X-01', 'P2', 'scripts/fos/scan/licences.test.mjs'),
  node('S-X-02', 'P2', 'scripts/fos/scan/ported.test.mjs'),
  { item: 'S-X-03', phase: 'P2', kind: 'source', file: 'scripts/fos/security-scan', includes: ["'contracts/conformance'", 'DAEMON_PACKAGES'] },
  { item: 'S-X-04', phase: 'P2', kind: 'semgrep' },
  node('S-X-05', 'P2', 'scripts/fos/scan/s22.test.mjs'),
  // P3: dispatch to a harness.
  go('S-H-11', 'P3', 'TestGuestRunNeverLaunchesLocalHarness'),
  go('S-H-12', 'P3', 'TestTaintedDispatchToHarnessNeedsApproval'),
  // P4: sharing.
  go('S-SH-01', 'P4', 'TestMountedRoutesMatchAllowList'),
  go('S-SH-01', 'P4', 'TestRemovedUpstreamPathsAre404'),
  { item: 'S-SH-01', phase: 'P4', kind: 'script', cmd: ['node', 'scripts/fos/firewall-gen.mjs', '--check'] },
  go('S-SH-02', 'P4', 'TestShareRoutesRequireShareSession'),
  go('S-SH-03', 'P4', 'TestTenancyCoversShareRoutes'),
  go('S-SH-03', 'P4', 'TestShareTenancySuiteCatchesMissingCase'),
  go('S-SH-04', 'P4', 'TestTenancyCoversRouteTable'),
  go('S-SH-04', 'P4', 'TestCanvasSocketTenancy'),
  go('S-SH-05', 'P4', 'TestProjectionProperty'),
  go('S-SH-05', 'P4', 'FuzzProjection', { fuzz: '60s' }),
  go('S-SH-06', 'P4', 'TestNonShareableKindsNeverReachGuest'),
  e2e('S-SH-06', 'P4', 'web/tests/e2e/s22-share-kinds.spec.ts'),
  go('S-SH-07', 'P4', 'TestLocalOnlyDataNeverReachesGuest'),
  go('S-SH-08', 'P4', 'TestShareRoleCatalog'),
  go('S-SH-08', 'P4', 'TestShareRoleGrantsMatchAllowList'),
  go('S-SH-08', 'P4', 'TestShareRoleSeesOnlyScope'),
  go('S-SH-08', 'P4', 'TestShareRoleEmptyScopeSeesNothing'),
  go('S-SH-09', 'P4', 'TestShareTokenStoredOnlyAsHash'),
  go('S-SH-10', 'P4', 'TestShareRedeemDenialParity'),
  go('S-SH-11', 'P4', 'TestShareSingleUseRace'),
  e2e('S-SH-12', 'P4', 'web/tests/e2e/s22-share-logs.spec.ts'),
  go('S-SH-12', 'P4', 'TestShareTokenNeverLogged'),
  e2e('S-SH-13', 'P4', 'web/tests/e2e/s22-share-page.spec.ts'),
  e2e('S-SH-14', 'P4', 'web/tests/e2e/s22-share-xss.spec.ts'),
  go('S-SH-15', 'P4', 'TestGuestNavigateSchemes'),
  e2e('S-SH-15', 'P4', 'web/tests/e2e/s22-share-xss.spec.ts', 'iframe attributes'),
  go('S-SH-16', 'P4', 'TestCanvasSocketsRefuseForeignOrigin'),
  e2e('S-SH-16', 'P4', 'web/tests/e2e/s22-share-origin.spec.ts'),
  go('S-SH-17', 'P4', 'TestGuestPromptSpendCapped'),
  go('S-SH-17', 'P4', 'TestGuestCannotWakeMachines'),
  go('S-SH-18', 'P4', 'TestShareAbuseLimits'),
  go('S-SH-19', 'P4', 'TestShareReachSpoofing'),
  go('S-SH-20', 'P4', 'TestShareCannotReachLocalShell'),
  go('S-SH-21', 'P4', 'TestGuestMiosaTokensViewOnlyAndShort'),
  { item: 'S-SH-22', phase: 'P4', kind: 'conformance' },
  // P6: docs and the pen-test scope.
  node('S-D-01', 'P6', 'scripts/fos/s22-tm-check.test.mjs'),
  node('S-D-02', 'P6', 'scripts/fos/s22-tm-check.test.mjs'),
  node('S-D-03', 'P6', 'scripts/fos/s22-pentest-scope-check.test.mjs'),
  node('S-D-04', 'P6', 'scripts/fos/s22-tm-check.test.mjs'),
];

const GO_ROOT = 'desktop/backend-go';
const GO_SEARCH = ['internal', 'cmd'];
const q = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Go test funcs by package dir (relative to desktop/backend-go): Map<name, [dirs]>. */
export function goFuncs(root, read = (f) => readFileSync(f, 'utf8')) {
  const out = new Map();
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, GO_ROOT, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!['testdata', 'vendor', 'node_modules'].includes(e.name)) walk(path.join(rel, e.name));
      } else if (e.name.endsWith('_test.go')) {
        for (const m of read(path.join(root, GO_ROOT, rel, e.name)).matchAll(/^func ((?:Test|Fuzz)\w+)\(/gm)) {
          const dirs = out.get(m[1]) ?? [];
          if (!dirs.includes(rel)) dirs.push(rel);
          out.set(m[1], dirs);
        }
      }
    }
  };
  for (const r of GO_SEARCH) walk(r);
  return out;
}

/** A title named as a test in a file: in quotes, as test or describe names are. */
export const hasTitle = (text, title) => new RegExp(`["'\`]${q(title)}["'\`]`).test(text);

/** Did a run's output pass this title? */
function passedTitle(kind, out, title) {
  const lines = out.split('\n');
  if (kind === 'node' || kind === 'tsx') return lines.some((l) => /^\s*✔ /.test(l) && l.includes(title));
  if (kind === 'electron' || kind === 'web-e2e') return lines.some((l) => /^\s*(✓|ok)\s/.test(l) && l.includes(title));
  return true;
}

/** Problems with a run's output by kind: failure, skip, todo or nothing run. */
export function judge(kind, r, names = []) {
  const out = r.out ?? '';
  const bad = [];
  if (r.status !== 0) bad.push(`exit ${r.status}`);
  const num = (re) => Number((out.match(re) || [])[1] ?? 0);
  if (kind === 'node' || kind === 'tsx') {
    if (num(/^ℹ skipped (\d+)/m) > 0) bad.push(`${num(/^ℹ skipped (\d+)/m)} skipped`);
    if (num(/^ℹ todo (\d+)/m) > 0) bad.push(`${num(/^ℹ todo (\d+)/m)} todo`);
    if (num(/^ℹ pass (\d+)/m) === 0) bad.push('no test passed');
  } else if (kind === 'vitest') {
    if (/\b\d+ (skipped|todo)\b/.test(out)) bad.push('skipped or todo tests');
    if (!/Tests\s+\d+ passed/.test(out)) bad.push('no test passed');
  } else if (kind === 'electron' || kind === 'web-e2e') {
    if (num(/(\d+) skipped/) > 0) bad.push(`${num(/(\d+) skipped/)} skipped`);
    if (/did not run/.test(out)) bad.push('some tests did not run');
    if (num(/(\d+) passed/) === 0) bad.push('no test passed');
  } else if (kind === 'go') {
    for (const n of names) {
      if (new RegExp(`^\\s*--- SKIP: ${q(n)}\\b`, 'm').test(out)) bad.push(`${n} skipped`);
      else if (!new RegExp(`^\\s*--- PASS: ${q(n)}\\b`, 'm').test(out) && !(n.startsWith('Fuzz') && r.status === 0)) bad.push(`${n} didn't pass`);
    }
  } else if (kind === 'semgrep') {
    const m = out.match(/(\d+)\/(\d+): ✓ All tests passed/);
    if (!m || m[1] !== m[2]) bad.push('semgrep --test did not pass every rule');
  }
  return bad;
}

const tail = (out) => out.trim().split('\n').slice(-12).join('\n');

/**
 * Run the suites due at `phase`. `deps` (all injectable for the tests):
 * exec(cmd, args, {cwd, env}) -> {status, out}; exists(rel); read(rel);
 * goFuncs() -> Map; write(rel, text).
 * Returns { due, failures: string[], lines: string[] }.
 */
export function runSuites({ phase, suites = SUITES, deps }) {
  const failures = [];
  const lines = [];
  const due = suites.filter((s) => reached(s.phase, phase));
  if (phase == null) return { due, failures, lines: ['s22: no 2.2 phase (FOS22_PHASE unset and no fos22-p<n> tag), so no S suite is due yet'] };
  const funcs = due.some((s) => s.kind === 'go') ? deps.goFuncs() : new Map();
  const fail = (s, msg) => failures.push(`${s.item} (${s.phase}): ${msg}`);
  const ok = new Map(); // item -> true while nothing failed

  // 1. Presence: every due test exists.
  const runnable = [];
  for (const s of due) {
    if (s.file) {
      if (!deps.exists(s.file)) {
        fail(s, `missing ${s.file}`);
        continue;
      }
      if (s.title && !hasTitle(deps.read(s.file), s.title)) {
        fail(s, `missing test "${s.title}" in ${s.file}`);
        continue;
      }
    }
    if (s.kind === 'go') {
      const dirs = funcs.get(s.name) ?? [];
      if (!dirs.length) {
        fail(s, `missing Go test ${s.name}`);
        continue;
      }
      if (dirs.length > 1) {
        fail(s, `${s.name} is defined in more than one package (${dirs.join(', ')})`);
        continue;
      }
      runnable.push({ ...s, pkg: dirs[0] });
      continue;
    }
    if (s.kind === 'conformance') {
      fail(s, 'the K5 [sec] conformance group runs in the gate\'s conformance step against a fresh server; wire it here when k5-share-sec.ts lands');
      continue;
    }
    runnable.push(s);
  }

  // 2. Run, grouped so each file, package or command runs once.
  const groups = new Map();
  const keyOf = (s) => (s.kind === 'go' ? `go ${s.pkg} ${s.fuzz ? s.name : ''}` : s.kind === 'semgrep' ? 'semgrep' : s.kind === 'script' ? `script ${s.cmd.join(' ')}` : `${s.kind} ${s.file}`);
  for (const s of runnable) {
    const k = keyOf(s);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  let built = null;
  for (const [, group] of groups) {
    const s = group[0];
    const titles = group.map((g) => g.title).filter(Boolean);
    const names = [...new Set(group.map((g) => g.name).filter(Boolean))];
    let r;
    if (s.kind === 'source') {
      const text = deps.read(s.file);
      const missing = s.includes.filter((x) => !text.includes(x));
      r = { status: missing.length ? 1 : 0, out: missing.length ? `missing ${missing.join(', ')}` : 'ok' };
    } else if (s.kind === 'node') r = deps.exec('node', ['--test', s.file], { cwd: '.' });
    else if (s.kind === 'tsx') r = deps.exec('node_modules/.bin/tsx', ['--test', path.relative('desktop', s.file)], { cwd: 'desktop' });
    else if (s.kind === 'vitest') r = deps.exec('node_modules/.bin/vitest', ['run', path.relative('web', s.file)], { cwd: 'web' });
    else if (s.kind === 'electron') {
      if (built === null) {
        const b = deps.exec('npm', ['run', 'build:dev'], { cwd: 'desktop' });
        built = b.status === 0 ? true : tail(b.out);
      }
      r = built === true ? deps.exec('node_modules/.bin/playwright', ['test', '-c', 'tests/electron/playwright.config.ts', path.relative('desktop', s.file)], { cwd: 'desktop', env: { FOS_HIDE_WINDOW: '1' } }) : { status: 1, out: `the Electron dev build failed:\n${built}` };
    } else if (s.kind === 'web-e2e') r = deps.exec('node_modules/.bin/playwright', ['test', path.relative('web', s.file)], { cwd: 'web' });
    else if (s.kind === 'go') {
      const args = s.fuzz ? ['test', `./${s.pkg}`, '-run', '^$', '-fuzz', `^${s.name}$`, '-fuzztime', s.fuzz] : ['test', `./${s.pkg}`, '-run', `^(${names.join('|')})$`, '-count=1', '-v'];
      if (s.tags) args.splice(1, 0, '-tags', s.tags);
      r = deps.exec('go', args, { cwd: GO_ROOT, env: { FOS_TEST_DB_PREFIX: deps.dbPrefix ?? 'fos_s22scan' } });
    } else if (s.kind === 'semgrep') r = deps.exec('semgrep', ['--metrics=off', '--disable-version-check', '--test', 'scripts/fos/semgrep/'], { cwd: '.' });
    else if (s.kind === 'script') {
      r = deps.exec(s.cmd[0], s.cmd.slice(1), { cwd: '.' });
      if (s.out) deps.write(s.out, r.out); // machine paths: .run/ only, never committed
    }
    const bad = judge(s.kind, r, names);
    for (const t of titles) if (!passedTitle(s.kind, r.out ?? '', t)) bad.push(`"${t}" didn't pass`);
    const items = [...new Set(group.map((g) => g.item))].join(', ');
    const what = s.file ?? (s.kind === 'go' ? `go ${names.join(', ')}` : s.kind === 'script' ? s.cmd.join(' ') : s.kind);
    if (bad.length) {
      for (const g of group) ok.set(g.item, false);
      failures.push(`${items}: ${what}: ${bad.join('; ')}${s.kind === 'script' && s.out ? ` (report in ${s.out})` : `\n${tail(r.out ?? '')}`}`);
    } else {
      for (const g of group) if (!ok.has(g.item)) ok.set(g.item, true);
    }
  }
  const passedItems = [...ok].filter(([, v]) => v).map(([k]) => k);
  lines.push(`s22: phase ${phase}: ${due.length} suites due across ${new Set(due.map((s) => s.item)).size} items; ${passedItems.length} items passed`);
  return { due, failures, lines };
}

/** The real dependencies, from the repo root. */
export function realDeps(root, env = process.env) {
  return {
    dbPrefix: env.FOS_TEST_DB_PREFIX || 'fos_s22scan',
    exists: (rel) => existsSync(path.join(root, rel)),
    read: (rel) => readFileSync(path.join(root, rel), 'utf8'),
    goFuncs: () => goFuncs(root),
    write: (rel, text) => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text, { mode: 0o600 });
    },
    exec: (cmd, args, { cwd, env: extra = {} }) => {
      const r = spawnSync(cmd, args, { cwd: path.join(root, cwd), encoding: 'utf8', maxBuffer: 256 << 20, env: { ...env, ...extra } });
      return { status: r.error ? 127 : r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
    },
  };
}

export function s22Scan({ root, env = process.env }) {
  return runSuites({ phase: currentPhase({ env, root }), deps: realDeps(root, env) });
}
