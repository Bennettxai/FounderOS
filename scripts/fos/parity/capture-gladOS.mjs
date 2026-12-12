#!/usr/bin/env node
// W16-11 to W16-14: capture and measure GladOS from a `git archive` copy, read-only
// (spec/v2/workstreams/W16-parity.md §3.7). The frozen repo (~/projects/glados) only
// ever sees `git rev-parse` and `git archive`: never fetch, checkout, install or write.
//
//   node scripts/fos/parity/capture-gladOS.mjs --check
//       Validate the manifest, the selectors, the ports, the environment and the
//       browser settings. Starts nothing.
//   node scripts/fos/parity/capture-gladOS.mjs [--only id,id] [--measure-only] [--out DIR] [--scratch DIR] [--keep]
//       The full run: archive, npm ci + next build in the copy, both instances, the
//       setup, the captures (into research/v2/captures/gladOS, or --out), the measures
//       (into research/v2/layout-measures/gladOS), then stop, delete the copy, verify
//       the frozen repo is unchanged and log the run in CAPTURE-LOG.md.
//   --measure-only   measure without writing captures
//   --out DIR        write captures to DIR (a dry refresh: compare dimensions with the baseline)
//   --sha REV        capture this commit of the frozen repo instead of origin/main (rev-parse and
//                    archive only): a capture added to the baseline is taken at the baseline's sha,
//                    and --only refuses to merge measures taken at another sha into a measure file
//   --reuse-copy DIR an existing `git archive` copy with its install and build (when disk or
//                    the registry rules out a fresh one): verified file by file against the
//                    archive stream before use, and never deleted
//   --running film=URL,empty=URL --thread ID
//       Development aid: measure instances that are already running (no archive,
//       build or servers; nothing logged).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CAPTURES_DIR,
  FROZEN,
  HERE,
  MANIFEST_FILE,
  MEASURES_DIR,
  REGIONS_FILE,
  ROOT,
  harnessMeasure,
  loadAnnotations,
  manifestProblems,
  playwright,
  pngSize,
  readJson,
  regionsProblems,
  selectorIndex,
  selectorList,
  today,
} from './lib.mjs';

/** Names that must never reach a GladOS process. */
export const SECRET_NAME = /(_KEY|_TOKEN|_SECRET)$/i;
/** The one token-named variable the copy's own dev fixture needs: a fixed loopback dev value, not a secret. */
export const DEV_TOKENS = { GLASSJAW_WORKER_TOKEN: 'dev' };
/** What survives from this process's environment into the rebuilt one. Nothing else does. */
export const ENV_ALLOW = ['LANG', 'LC_ALL', 'TZ'];
/** The settings every GladOS process gets (research 01 §0: no CLIs, no keys, dead footage and Ollama ports). */
export const BASE_ENV = {
  NEXT_TELEMETRY_DISABLED: '1',
  GLADOS_BRAND: 'glados',
  GLADOS_HOST: '127.0.0.1',
  GLADOS_WARM: '0',
  FOOTAGE_SERVE_URL: 'http://127.0.0.1:9',
  OLLAMA_HOST: 'http://127.0.0.1:9',
  GBRAIN_BIN: '/usr/bin/false',
};
/** CLIs that must not resolve on the copy's PATH. */
export const BANNED_CLIS = ['claude', 'codex', 'miosa'];

// ---------------------------------------------------------------- refusals

/** Refuse a scratch path inside the frozen repo. */
export function refuseScratchInside(scratch, frozen = FROZEN) {
  const real = (p) => {
    let at = resolve(p);
    const rest = [];
    while (!existsSync(at)) {
      rest.unshift(at.slice(dirname(at).length + 1));
      const up = dirname(at);
      if (up === at) break;
      at = up;
    }
    return join(realpathSync(at), ...rest);
  };
  const s = real(scratch);
  const f = real(frozen);
  if (s === f || s.startsWith(f + sep)) throw new Error(`refused: the scratch path ${scratch} is inside the frozen repo ${frozen}`);
  return s;
}

/** Space a run needs: a fresh copy with its install and build is about 2.3 GB; a reused one writes media and databases. */
export const DISK_NEEDED = { fresh: 4e9, reuse: 1e9 };

/** Refuse to start when the disk under the scratch folder is too full (a full disk stalls everything on the machine). */
export function refuseLowDisk(dir, need) {
  let at = resolve(dir);
  while (!existsSync(at)) at = dirname(at);
  const s = statfsSync(at);
  const free = s.bavail * s.bsize;
  if (free < need) throw new Error(`refused: ${(free / 1e9).toFixed(1)} GB free under ${at}, the run needs ${(need / 1e9).toFixed(1)} GB`);
  return free;
}

export function portFree(port, host = '127.0.0.1') {
  return new Promise((done) => {
    const srv = createServer();
    srv.once('error', () => done(false));
    srv.listen(port, host, () => srv.close(() => done(true)));
  });
}

export async function refuseTakenPorts(ports) {
  const taken = [];
  for (const p of ports) if (!(await portFree(p))) taken.push(p);
  if (taken.length) throw new Error(`refused: port${taken.length > 1 ? 's' : ''} ${taken.join(', ')} already in use`);
}

/**
 * The environment for a GladOS process: the allow-list from the parent, then the
 * given settings. Refuses any `*_KEY`, `*_TOKEN` or `*_SECRET` name, except the
 * fixed dev token, and a PATH that resolves claude, codex or miosa.
 */
export function buildEnv({ parent = process.env, allow = ENV_ALLOW, set = {} } = {}) {
  const env = {};
  for (const name of allow) if (parent[name] !== undefined) env[name] = parent[name];
  const survivors = Object.keys(env).filter((n) => SECRET_NAME.test(n));
  if (survivors.length) throw new Error(`refused: ${survivors.join(', ')} survived the environment rebuild`);
  Object.assign(env, set);
  const secrets = Object.keys(env).filter((n) => SECRET_NAME.test(n) && DEV_TOKENS[n] !== env[n]);
  if (secrets.length) throw new Error(`refused: ${secrets.join(', ')} in the rebuilt environment`);
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    for (const cli of BANNED_CLIS) if (existsSync(join(dir, cli))) throw new Error(`refused: ${cli} resolves on the copy's PATH (${join(dir, cli)})`);
  }
  return env;
}

/** Refuse anything that would show a browser window (run rule 4). */
export function refuseHeaded({ argv = process.argv, env = process.env, launch = { headless: true } } = {}) {
  if (argv.includes('--headed') || argv.includes('--debug')) throw new Error('refused: the browser must be headless (--headed given)');
  if (env.PWDEBUG || env.HEADED === '1' || env.PLAYWRIGHT_HEADED === '1') throw new Error('refused: the browser must be headless (PWDEBUG or HEADED set)');
  if (launch.headless !== true) throw new Error('refused: the browser must be headless');
  return launch;
}

// ---------------------------------------------------------------- the frozen repo

/** The only git subcommands this workstream runs against the frozen repo. */
export const FROZEN_GIT = ['rev-parse', 'archive'];

const defaultGit = (args, opts) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

/** Run git against the frozen repo: only rev-parse and archive, never a lock. */
export function frozenGit(args, { frozen = FROZEN, run = defaultGit } = {}) {
  if (!FROZEN_GIT.includes(args[0])) throw new Error(`refused: git ${args[0]} against the frozen repo (only ${FROZEN_GIT.join(' and ')})`);
  return run(['-C', frozen, ...args], { env: { PATH: '/usr/bin:/bin', HOME: tmpdir(), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
}

function gitDir(frozen) {
  const g = join(frozen, '.git');
  if (statSync(g).isFile()) {
    const m = /^gitdir: (.+)$/m.exec(readFileSync(g, 'utf8'));
    return resolve(frozen, m[1].trim());
  }
  return g;
}

/** Hashes of .git/HEAD, index, packed-refs and every file under refs/ (W16-12). */
export function hashFrozen(frozen = FROZEN) {
  const g = gitDir(frozen);
  const out = {};
  const file = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : 'missing');
  for (const name of ['HEAD', 'index', 'packed-refs']) out[name] = file(join(g, name));
  const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])) : []);
  const refs = createHash('sha256');
  for (const p of walk(join(g, 'refs')).sort()) refs.update(`${relative(g, p)}\0${file(p)}\n`);
  out.refs = refs.digest('hex');
  return out;
}

export const changedHashes = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);

/** Regular files in a tar stream (ustar and pax names, as git archive writes them). */
export function tarFiles(buf) {
  const files = [];
  let pax = null;
  for (let at = 0; at + 512 <= buf.length; ) {
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const str = (o, n) => h.subarray(o, o + n).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const body = buf.subarray(at + 512, at + 512 + size);
    const prefix = str(345, 155);
    const name = pax?.path ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    if (type === 'x') {
      pax = {};
      for (const rec of body.toString('utf8').split('\n').filter(Boolean)) {
        const kv = rec.slice(rec.indexOf(' ') + 1);
        pax[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1);
      }
    } else {
      if (type === '0') files.push({ name, body });
      if (type !== 'g') pax = null;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * Verify an existing copy against `git archive <rev>` (origin/main by default), streamed in memory:
 * every archived file must exist in the copy with the same bytes. Files the copy
 * adds (node_modules, the build, data restored at run time) are not checked.
 */
export function verifyCopy(copy, { frozen = FROZEN, rev = 'origin/main' } = {}) {
  const tar = frozenGit(['archive', '--format=tar', rev], { frozen, run: (args, opts) => defaultGit(args, { ...opts, encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 * 1024 }) });
  const files = tarFiles(tar);
  const bad = [];
  for (const f of files) {
    const p = join(copy, f.name);
    if (!existsSync(p)) bad.push(`${f.name}: missing`);
    else if (!readFileSync(p).equals(f.body)) bad.push(`${f.name}: differs`);
  }
  return { files: files.length, bad };
}

// ---------------------------------------------------------------- helpers

function args(argv) {
  const get = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    check: argv.includes('--check'),
    measureOnly: argv.includes('--measure-only'),
    keep: argv.includes('--keep'),
    only: get('--only')?.split(',').filter(Boolean) ?? null,
    out: get('--out') ? resolve(get('--out')) : CAPTURES_DIR,
    scratch: resolve(get('--scratch') ?? process.env.SCRATCH ?? join(tmpdir(), 'fos-parity')),
    running: get('--running') ? Object.fromEntries(get('--running').split(',').map((kv) => kv.split('='))) : null,
    reuseCopy: get('--reuse-copy') ? resolve(get('--reuse-copy')) : null,
    thread: get('--thread'),
    rev: get('--sha') ?? 'origin/main',
  };
}

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
const fillAll = (obj, vars) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fill(String(v), vars)]));
const log = (...a) => console.log('[capture-gladOS]', ...a);

function run(cmd, argv, { cwd, env, logFile, input } = {}) {
  const fd = logFile ? openSync(logFile, 'a') : 'inherit';
  return execFileSync(cmd, argv, { cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', logFile ? fd : 'pipe', logFile ? fd : 'inherit'], input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function start(cmd, argv, { cwd, env, logFile }) {
  const fd = openSync(logFile, 'a');
  const child = spawn(cmd, argv, { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    return;
  }
  for (let i = 0; i < 50 && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* gone */
  }
}

async function waitFor(url, timeoutMs = 240_000) {
  const until = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return res.status;
      last = String(res.status);
    } catch (e) {
      last = e.message;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not answer within ${timeoutMs / 1000} s (${last})`);
}

/** Which screens measure which capture: capture id → [{ screen, state, at, regions }]. */
export function measurePlan(regionsFile, annotations) {
  const plan = {};
  for (const [screen, r] of Object.entries(regionsFile)) {
    if (screen === 'about') continue;
    const a = annotations[screen];
    for (const [cap, def] of Object.entries(r.captures)) {
      const inState = a.regions.filter((g) => !g.states || g.states.includes(def.state)).map((g) => g.id);
      const at390 = def.at === 390 ? a.at390?.order.filter((id) => inState.includes(id)) : null;
      const ids = def.regions ?? at390 ?? inState;
      const targets = ids.map((id) => ({ id, selectors: selectorList(r.regions[id]), index: selectorIndex(r.regions[id]) }));
      (plan[cap] ??= []).push({ screen, state: def.state, at: def.at ?? 1440, targets });
    }
  }
  return plan;
}

// ---------------------------------------------------------------- --check

export async function check({ manifest, regions, annotations, scratch, frozen = FROZEN, argv = process.argv, env = process.env }) {
  const problems = [...manifestProblems(manifest), ...regionsProblems(regions, manifest, annotations)];
  const ok = [];
  try {
    refuseScratchInside(scratch, frozen);
    ok.push(`scratch ${scratch} is outside ${frozen}`);
  } catch (e) {
    problems.push(e.message);
  }
  try {
    await refuseTakenPorts(Object.values(manifest.instances).map((i) => i.port));
    ok.push(`ports ${Object.values(manifest.instances).map((i) => i.port).join(', ')} free`);
  } catch (e) {
    problems.push(e.message);
  }
  for (const [name, inst] of Object.entries(manifest.instances)) {
    try {
      const vars = { work: join(scratch, 'glados-check'), copy: join(scratch, 'glados-check', 'app') };
      buildEnv({ parent: env, set: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: vars.work, ...BASE_ENV, ...fillAll(inst.env, vars), PORT: String(inst.port) } });
      ok.push(`${name}: environment rebuilt from ${ENV_ALLOW.join(', ')} with no *_KEY, *_TOKEN or *_SECRET`);
    } catch (e) {
      problems.push(`${name}: ${e.message}`);
    }
  }
  try {
    refuseHeaded({ argv, env });
    ok.push('browser headless');
  } catch (e) {
    problems.push(e.message);
  }
  ok.unshift(`manifest: ${manifest.captures.length} captures`, `regions: ${Object.keys(annotations).length} screens`);
  return { ok: problems.length === 0, problems, passed: ok };
}

// ---------------------------------------------------------------- the run

async function capture({ opts, manifest, regions, annotations, sha, bases, vars, startLive, stopLive }) {
  const { chromium } = await playwright();
  const { measureInPage } = await harnessMeasure();
  const launch = refuseHeaded({ launch: { headless: true } });
  const browser = await chromium.launch(launch);
  const plan = measurePlan(regions, annotations);
  const wanted = manifest.captures.filter((c) => !opts.only || opts.only.includes(c.id));
  // Film without the live editor, film with it (the Queue), then the empty instance.
  const ordered = [...wanted.filter((c) => c.instance === 'film' && !c.live), ...wanted.filter((c) => c.live), ...wanted.filter((c) => c.instance !== 'film')];
  const measures = {};
  const shots = [];
  let live = false;
  try {
    for (const c of ordered) {
      if (c.live && !live) {
        await startLive();
        live = true;
      }
      if (!c.live && live) {
        await stopLive();
        live = false;
      }
      const base = bases[c.instance];
      const [width, height] = c.viewport;
      const phone = width < 600;
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: manifest.look.deviceScaleFactor, colorScheme: manifest.look.colorScheme, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      await ctx.addCookies([{ name: 'glados-appearance', value: manifest.look.appearance, domain: new URL(base).hostname, path: '/' }]);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));
      await page.goto(base + fill(c.route, vars), { waitUntil: 'networkidle', timeout: 90_000 }).catch((e) => errors.push(`goto: ${e.message.slice(0, 120)}`));
      await page.waitForTimeout(c.wait ?? 2500);
      for (const s of c.steps ?? []) {
        try {
          if (s.waitFor) await page.locator(s.waitFor).first().waitFor({ state: 'visible', timeout: 120_000 });
          if (s.click) await page.locator(s.click).first().click({ timeout: 10_000 });
          if (s.scroll !== undefined) await page.evaluate((y) => window.scrollTo(0, y), s.scroll);
          if (s.eval) await page.evaluate(s.eval);
        } catch (e) {
          errors.push(`step ${JSON.stringify(s)}: ${e.message.slice(0, 120)}`);
        }
        await page.waitForTimeout(s.wait ?? 1200);
      }
      for (const p of plan[c.id] ?? []) {
        const measurement = await page.evaluate(measureInPage, { regions: p.targets, countMatches: false });
        await page.evaluate(() => window.scrollTo(0, 0));
        const m = (measures[p.screen] ??= {});
        m[c.id] = { state: p.state, at: p.at, url: measurement.url, regions: p.targets.map((t) => t.id), measurement };
      }
      if (!opts.measureOnly) {
        const file = join(opts.out, c.file);
        const before = existsSync(join(CAPTURES_DIR, c.file)) ? pngSize(join(CAPTURES_DIR, c.file)) : null;
        if (c.page === 'tall') {
          const docH = await page.evaluate(() => document.documentElement.scrollHeight);
          const h = Math.min(docH, c.maxH ?? 4200);
          if (h > height) {
            await page.setViewportSize({ width, height: h });
            await page.waitForTimeout(1500);
          }
        }
        mkdirSync(opts.out, { recursive: true });
        await page.screenshot({ path: file, fullPage: c.page === 'full', animations: 'disabled' });
        const after = pngSize(file);
        shots.push({ id: c.id, before, after, same: !!before && before.w === after.w && before.h === after.h, errors });
      }
      if (errors.length) log(`${c.id}: ${errors.join(' | ')}`);
      await ctx.close();
    }
  } finally {
    if (live) await stopLive();
    await browser.close();
  }
  const written = [];
  mkdirSync(MEASURES_DIR, { recursive: true });
  for (const [screen, caps] of Object.entries(measures)) {
    const file = join(MEASURES_DIR, `${screen}.json`);
    const before = opts.only && existsSync(file) ? readJson(file) : null;
    if (before && before.glados_sha !== sha) throw new Error(`refused: ${relative(ROOT, file)} was measured at ${before.glados_sha.slice(0, 9)}; this run is ${sha.slice(0, 9)}. Add to it with --sha ${before.glados_sha.slice(0, 9)}, or re-measure every capture`);
    const prior = before ? before.captures : {};
    const out = { screen, glados_sha: sha, measured: today(), tool: 'scripts/fos/parity/capture-gladOS.mjs', selectors: 'scripts/fos/parity/gladOS-regions.json', captures: { ...prior, ...caps } };
    writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
    written.push(relative(ROOT, file));
  }
  return { shots, measured: written };
}

/** The commit a run captures: origin/main, or --sha. */
export const resolveRev = (rev, opts) => frozenGit(['rev-parse', '--verify', `${rev}^{commit}`], opts).trim();

async function fullRun(opts, manifest, regions, annotations) {
  const sha = resolveRev(opts.rev);
  const before = hashFrozen();
  const work = join(refuseScratchInside(opts.scratch), `glados-${sha.slice(0, 9)}`);
  refuseScratchInside(work);
  await refuseTakenPorts(Object.values(manifest.instances).map((i) => i.port));
  refuseLowDisk(opts.scratch, opts.reuseCopy ? DISK_NEEDED.reuse : DISK_NEEDED.fresh);
  rmSync(work, { recursive: true, force: true });
  const copy = opts.reuseCopy ? refuseScratchInside(opts.reuseCopy) : join(work, 'app');
  for (const d of ['bin', 'binx', 'db', 'logs', 'media', 'emptydata', 'setup', ...(opts.reuseCopy ? [] : ['app'])]) mkdirSync(join(work, d), { recursive: true });
  const logs = join(work, 'logs');
  // A short TMPDIR: tsx listens on a unix socket there, and socket paths are capped near 104 characters.
  const shortTmp = mkdtempSync(join(tmpdir().length > 60 ? '/tmp' : tmpdir(), 'fosp-'));
  const children = [];
  let live = null;
  let result;
  try {
    if (!opts.reuseCopy) {
      log(`archive ${opts.rev} ${sha} into ${work}`);
      frozenGit(['archive', '--format=tar', '-o', join(work, 'glados.tar'), sha]);
      run('tar', ['-xf', join(work, 'glados.tar'), '-C', copy]);
      rmSync(join(work, 'glados.tar'));
      writeFileSync(join(copy, '.glados-modules.json'), JSON.stringify({ off: [] }));
    } else {
      log(`reuse the copy at ${opts.reuseCopy}: verify it against git archive ${opts.rev} ${sha}`);
      const v = verifyCopy(copy, { rev: sha });
      if (v.bad.length) throw new Error(`refused: the copy differs from ${opts.rev} in ${v.bad.length} file(s): ${v.bad.slice(0, 5).join(', ')}`);
      log(`the copy matches ${opts.rev}: ${v.files} files`);
      const modules = existsSync(join(copy, '.glados-modules.json')) ? readFileSync(join(copy, '.glados-modules.json'), 'utf8') : '';
      if (JSON.stringify(JSON.parse(modules || '{}')) !== JSON.stringify({ off: [] })) throw new Error('refused: the reused copy must have every module on (.glados-modules.json {"off": []})');
      for (const d of ['node_modules/next', 'node_modules/tsx', '.next/BUILD_ID']) if (!existsSync(join(copy, d))) throw new Error(`refused: the reused copy has no ${d}`);
    }

    // PATH: node (and npm for the install) only; ffmpeg only for the fixture.
    const node = realpathSync(process.execPath);
    symlinkSync(node, join(work, 'bin', 'node'));
    const npmCli = resolve(dirname(node), '../lib/node_modules/npm/bin/npm-cli.js');
    writeFileSync(join(work, 'binx', 'npm'), `#!/bin/sh\nexec "${node}" "${npmCli}" "$@"\n`, { mode: 0o755 });
    let ffmpeg = null;
    try {
      ffmpeg = execFileSync('/bin/sh', ['-c', 'command -v ffmpeg'], { encoding: 'utf8' }).trim();
    } catch {
      log('no ffmpeg: the fixture writes no media (posters are blank)');
    }
    if (ffmpeg) symlinkSync(realpathSync(ffmpeg), join(work, 'binx', 'ffmpeg'));
    const PATH = `${join(work, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`;
    const PATHX = `${join(work, 'bin')}:${join(work, 'binx')}:/usr/bin:/bin:/usr/sbin:/sbin`;

    // Native addons (better-sqlite3) build against this node's own headers, never a download from nodejs.org.
    const nodedir = resolve(dirname(node), '..');
    const buildEnvFor = buildEnv({
      set: {
        PATH: PATHX,
        HOME: join(work, 'home-build'),
        TMPDIR: shortTmp,
        NEXT_TELEMETRY_DISABLED: '1',
        ...(existsSync(join(nodedir, 'include/node/node.h')) ? { npm_config_nodedir: nodedir } : {}),
        npm_config_cache: join(opts.scratch, 'npm-cache'),
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_update_notifier: 'false',
        // A slow registry (four tries for some tarballs on 2026-11-24) gets more retries, not a failed run.
        npm_config_fetch_retries: '6',
        npm_config_fetch_retry_maxtimeout: '120000',
        npm_config_fetch_timeout: '600000',
        npm_config_maxsockets: '8',
      },
    });
    if (!opts.reuseCopy) {
      log('npm ci --prefer-offline (the one outside fetch: the npm registry)');
      run(join(work, 'binx', 'npm'), ['ci', '--prefer-offline'], { cwd: copy, env: buildEnvFor, logFile: join(logs, 'npm-ci.log') });
      log('next build');
      run(node, ['node_modules/next/dist/bin/next', 'build'], { cwd: copy, env: buildEnvFor, logFile: join(logs, 'build.log') });
    }

    const vars = { work, copy };
    const envFor = (name, extra = {}) => {
      const inst = manifest.instances[name];
      return buildEnv({ set: { PATH, HOME: join(work, `home-${name}`), TMPDIR: shortTmp, ...BASE_ENV, ...fillAll(inst.env, vars), PORT: String(inst.port), ...extra } });
    };
    const tsx = (name, script, argv = [], extra = {}) => run(node, ['node_modules/tsx/dist/cli.mjs', script, ...argv], { cwd: copy, env: envFor(name, extra), logFile: join(logs, `${name}-setup.log`) });
    const tsxOut = (name, script) => run(node, ['node_modules/tsx/dist/cli.mjs', script], { cwd: copy, env: envFor(name) });
    const bases = {};
    for (const [name, inst] of Object.entries(manifest.instances)) {
      mkdirSync(join(work, `home-${name}`), { recursive: true });
      if (inst.setup.includes('film-db')) copyFileSync(join(copy, 'filming/demo-data/glados.db'), join(work, 'db/film.db'));
      log(`start ${name} on 127.0.0.1:${inst.port}`);
      children.push(start(node, ['scripts/serve.mjs', 'start'], { cwd: copy, env: envFor(name), logFile: join(logs, `${name}.log`) }));
      bases[name] = `http://127.0.0.1:${inst.port}`;
      await waitFor(`${bases[name]}/`);
      if (inst.setup.includes('fixture')) {
        log('studio fixture (scripts/glassjaw-fixture.ts)');
        tsx(name, 'scripts/glassjaw-fixture.ts', ['--base', bases[name], '--media', join(work, 'media')], { PATH: PATHX });
      }
      // The seed scripts run from the work folder; tsx resolves their @/ imports through the copy's tsconfig.
      if (inst.setup.includes('seed-chat')) {
        copyFileSync(join(HERE, 'setup/seed-chat.ts'), join(work, 'setup/seed-chat.ts'));
        vars.thread = tsxOut(name, join(work, 'setup/seed-chat.ts')).trim().split('\n').pop();
        log(`thread ${vars.thread}`);
      }
      if (inst.setup.includes('seed-usage')) {
        copyFileSync(join(HERE, 'setup/seed-usage.ts'), join(work, 'setup/seed-usage.ts'));
        log(tsxOut(name, join(work, 'setup/seed-usage.ts')).trim());
      }
    }
    const startLive = async () => {
      log('live editor (glassjaw-fixture.ts --live)');
      live = start(node, ['node_modules/tsx/dist/cli.mjs', 'scripts/glassjaw-fixture.ts', '--base', bases.film, '--media', join(work, 'media'), '--live'], { cwd: copy, env: envFor('film', { PATH: PATHX }), logFile: join(logs, 'fixture-live.log') });
      await new Promise((r) => setTimeout(r, 12_000));
    };
    const stopLive = async () => {
      await stop(live);
      live = null;
    };
    result = await capture({ opts, manifest, regions, annotations, sha, bases, vars, startLive, stopLive });
  } finally {
    await stop(live);
    for (const c of children) await stop(c);
    rmSync(shortTmp, { recursive: true, force: true });
    if (!opts.keep) rmSync(work, { recursive: true, force: true });
  }
  const after = hashFrozen();
  const changed = changedHashes(before, after);
  if (changed.length) throw new Error(`THE FROZEN REPO CHANGED during the run: ${changed.join(', ')} (${FROZEN})`);
  return { sha, ...result, frozenUnchanged: true };
}

function logRun(entry) {
  const file = join(CAPTURES_DIR, 'CAPTURE-LOG.md');
  if (!existsSync(file)) {
    writeFileSync(
      file,
      '# GladOS capture log\n\nOne row per run of `scripts/fos/parity/capture-gladOS.mjs` (W16 §3.7). The frozen repo is read only with `git rev-parse` and `git archive`; every run checks its `.git` hashes before and after.\n\n| Date | GladOS sha | Mode | Instances | Captures | Measures | Dimensions vs baseline | Frozen repo |\n|---|---|---|---|---|---|---|---|\n',
    );
  }
  appendFileSync(file, `| ${entry.date} | \`${entry.sha.slice(0, 9)}\` | ${entry.mode} | ${entry.instances} | ${entry.captures} | ${entry.measures} | ${entry.dims} | ${entry.frozen} |\n`);
}

async function main(argv) {
  const opts = args(argv);
  const manifest = readJson(MANIFEST_FILE);
  const regions = readJson(REGIONS_FILE);
  delete regions.about;
  const annotations = loadAnnotations();
  if (opts.check) {
    const r = await check({ manifest, regions, annotations, scratch: opts.scratch, argv });
    for (const line of r.passed) console.log(`ok    ${line}`);
    for (const p of r.problems) console.log(`FAIL  ${p}`);
    console.log(r.ok ? 'capture-gladOS --check: ok' : `capture-gladOS --check: ${r.problems.length} problem(s)`);
    return r.ok ? 0 : 1;
  }
  // A capture this run writes for the first time has no PNG yet; every other problem stands.
  const writes = new Set(opts.out === CAPTURES_DIR && !opts.measureOnly ? manifest.captures.filter((c) => opts.only?.includes(c.id)).map((c) => `${c.id}: no ${c.file} in ${CAPTURES_DIR}`) : []);
  const problems = [...manifestProblems(manifest), ...regionsProblems(regions, manifest, annotations)].filter((p) => !writes.has(p));
  if (problems.length) throw new Error(`the manifest or selectors are invalid:\n  ${problems.join('\n  ')}`);
  refuseHeaded({ argv });
  let res;
  if (opts.running) {
    const sha = resolveRev(opts.rev);
    res = { sha, ...(await capture({ opts, manifest, regions, annotations, sha, bases: opts.running, vars: { thread: opts.thread }, startLive: async () => {}, stopLive: async () => {} })) };
  } else {
    res = await fullRun(opts, manifest, regions, annotations);
  }
  const same = res.shots.filter((s) => s.same).length;
  const dims = res.shots.length ? `${same} of ${res.shots.length} match` : 'no captures written';
  for (const s of res.shots.filter((x) => !x.same)) log(`dimensions differ: ${s.id} ${s.before ? `${s.before.w}x${s.before.h}` : 'new'} -> ${s.after.w}x${s.after.h}`);
  log(`captures: ${res.shots.length} written to ${relative(ROOT, opts.out) || opts.out}; dimensions ${dims}`);
  log(`measures: ${res.measured.length} files: ${res.measured.join(', ')}`);
  if (!opts.running) {
    log('frozen repo unchanged (HEAD, index, packed-refs, refs/)');
    logRun({
      date: today(),
      sha: res.sha,
      mode: [opts.measureOnly ? 'measure only' : opts.out === CAPTURES_DIR ? 'refresh' : 'dry refresh (captures to scratch, compared with the baseline)', opts.reuseCopy ? 'reused archive copy, verified file by file' : 'fresh archive, npm ci, next build', ...(opts.only ? [`only ${opts.only.join(', ')}`] : []), ...(opts.rev !== 'origin/main' ? [`--sha ${opts.rev}`] : [])].join('; '),
      instances: Object.entries(manifest.instances).map(([n, i]) => `${n} :${i.port}`).join(', '),
      captures: res.shots.length,
      measures: res.measured.length,
      dims,
      frozen: 'unchanged',
    });
  }
  const { diffRecords } = await import(pathToFileURL(join(HERE, 'gen-records.mjs')).href);
  const diff = await diffRecords();
  log(diff.length ? `records differ from the new measures: ${diff.join(', ')} (run gen-records.mjs to update them)` : 'records match the measures');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[capture-gladOS] ${e.message}`);
      process.exit(2);
    },
  );
}
