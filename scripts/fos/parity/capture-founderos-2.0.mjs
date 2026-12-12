#!/usr/bin/env node
// W09-09, W16 §3.6: the 2.0 baseline of a screen 2.1 keeps as 2.0 built it (the Calendar).
//
//   node scripts/fos/parity/capture-founderos-2.0.mjs [--only screen,screen] [--scratch DIR] [--keep]
//       For each screen in founderos-2.0-regions.json: a `git worktree add` of the 2.0
//       build at the screen's tag inside DIR (never inside this checkout), `npm ci` there,
//       a production build into DIR, `vite preview` on 127.0.0.1:FOS_BASELINE_PORT (5393),
//       then headless Playwright on that tag's own e2e mocks, measuring the regions with
//       the harness's measureInPage (W16 §3.2, the function the GladOS pipeline and the
//       layout project use) and saving the first screen. Writes
//       research/v2/layout-measures/founderos-2.0/<screen>.json and
//       research/v2/captures/founderos-2.0/<screen>.png, appends a row to
//       research/v2/captures/founderos-2.0/CAPTURE-LOG.md, then stops the server and
//       removes the worktree and the build (unless --keep). Then run gen-records.mjs.
//   node scripts/fos/parity/capture-founderos-2.0.mjs --check
//       Validates the regions file, the tags, the port and the scratch path; starts nothing.
//
// This checkout is only read: `git worktree add` and `git worktree remove` are the only
// git commands that change anything, and they change only the scratch folder and the
// worktree list.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseHeaded, refuseTakenPorts } from './capture-gladOS.mjs';
import { KEPT_CAPTURES_DIR, KEPT_MEASURES_DIR, KEPT_RECORDS_DIR, KEPT_REGIONS_FILE, ROOT, WEB, loadAnnotations, pngSize, readJson, selectorIndex, selectorList, today } from './lib.mjs';

export const DEFAULT_PORT = 5393;
const log = (m) => console.log(`[capture-2.0] ${m}`);

/** The worktree and the build live outside this checkout. */
export function refuseScratchInsideCheckout(scratch, root = ROOT) {
  const s = resolve(scratch) + sep;
  const r = resolve(root) + sep;
  if (s.startsWith(r) || r.startsWith(s)) throw new Error(`refused: the scratch folder ${scratch} is inside this checkout (${root}); the 2.0 worktree must be built outside it`);
}

/** A tag's commit, or an error naming the tag. */
export function tagCommit(tag, root = ROOT) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', '--verify', `${tag}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error(`no tag ${tag} in ${root}`);
  }
}

/** Problems with the kept regions file (empty when it is valid). */
export function keptProblems(file, annotations = {}) {
  const out = [];
  for (const [screen, def] of Object.entries(file)) {
    if (screen === 'about') continue;
    for (const k of ['tag', 'route', 'ready', 'mock', 'captures', 'regions']) if (!def[k]) out.push(`${screen}: no ${k}`);
    if (def.route && !def.route.startsWith('/')) out.push(`${screen}: route must start with /`);
    if (def.mock && !(def.mock.module && def.mock.export)) out.push(`${screen}: mock needs module and export`);
    for (const [id, sel] of Object.entries(def.regions ?? {})) {
      if (!id.startsWith(`${screen}.`)) out.push(`${screen}: region ${id} must start with "${screen}."`);
      if (!selectorList(sel).every((s) => typeof s === 'string' && s.trim())) out.push(`${screen}: bad selector for ${id}`);
    }
    const a = annotations[screen];
    if (a) {
      for (const g of a.regions) if (!def.regions?.[g.id]) out.push(`${screen}: no selector for ${g.id}`);
      for (const id of Object.keys(def.regions ?? {})) if (!a.regions.some((g) => g.id === id)) out.push(`${screen}: selector for unknown region ${id}`);
      for (const [cap, c] of Object.entries(def.captures ?? {})) if (!(c.state in a.states)) out.push(`${screen}: capture ${cap} names unknown state ${c.state}`);
    }
  }
  return out;
}

/** The region targets of a kept screen, as measureInPage takes them. */
export function keptTargets(def) {
  return Object.entries(def.regions).map(([id, sel]) => ({ id, selectors: selectorList(sel), index: selectorIndex(sel) }));
}

/** The Playwright spec run inside the 2.0 worktree: that tag's own mocks, the harness's measure. */
export function baselineSpec({ screen, def, measurePath, outDir }) {
  const plan = Object.entries(def.captures).map(([id, c]) => ({
    id,
    state: c.state,
    out: join(outDir, `${id}.measure.json`),
    png: join(outDir, `${id}.png`),
  }));
  return `// Written by scripts/fos/parity/capture-founderos-2.0.mjs into a scratch worktree of ${def.tag}; never committed.
import { writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { ${def.mock.export} as mockOptions } from '../${def.mock.module}';
import { measureInPage } from ${JSON.stringify(measurePath)};

const SCREEN = ${JSON.stringify(screen)};
const ROUTE = ${JSON.stringify(def.route)};
const READY = ${JSON.stringify(def.ready)};
const CLOCK = ${JSON.stringify(def.clock ?? null)};
const TARGETS = ${JSON.stringify(keptTargets(def))};
const PLAN = ${JSON.stringify(plan)};

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce' });

for (const c of PLAN) {
  test(\`\${SCREEN} \${c.id}\`, async ({ page }) => {
    if (CLOCK) await page.clock.setFixedTime(new Date(CLOCK));
    const api = await mockApi(page, { welcomeChecked: true, ...mockOptions() });
    await page.addInitScript((id) => {
      localStorage.setItem('fos-workspace-id', id);
      localStorage.setItem('fos-sidebar', '1');
    }, E2E_WORKSPACE_ID);
    await page.goto(ROUTE);
    await page.locator(READY).first().waitFor({ state: 'visible', timeout: 30_000 });
    const dock = page.locator('[data-testid="chat-dock-toggle"][aria-pressed="true"]');
    if (await dock.count()) await dock.first().click();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(800);
    const measurement = await page.evaluate(measureInPage, { regions: TARGETS, countMatches: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: c.png, animations: 'disabled' });
    writeFileSync(c.out, JSON.stringify({ state: c.state, measurement, unmocked: api.unmocked, url: page.url() }));
  });
}
`;
}

export function baselineConfig({ port, dist, testDir }) {
  return `// Written by scripts/fos/parity/capture-founderos-2.0.mjs; never committed.
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: ${JSON.stringify(testDir)},
  workers: 1,
  retries: 0,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:${port}', headless: true },
  webServer: {
    command: 'npx vite preview --outDir ${dist}',
    url: 'http://127.0.0.1:${port}',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { FOS_WEB_PORT: '${port}' },
  },
});
`;
}

function args(argv) {
  const val = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    check: argv.includes('--check'),
    keep: argv.includes('--keep'),
    only: val('--only')?.split(','),
    scratch: resolve(val('--scratch') ?? join(tmpdir(), 'fos-parity-2.0')),
    port: Number(process.env.FOS_BASELINE_PORT || DEFAULT_PORT),
  };
}

function run(cmd, argv, { cwd, env }) {
  log(`${cmd} ${argv.join(' ')}  (in ${cwd})`);
  execFileSync(cmd, argv, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' });
}

/** The worktree at the tag's commit, made fresh or reused when it is already exactly that commit, clean. */
function worktree(tag, sha, dir) {
  if (existsSync(dir)) {
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
    if (head !== sha || dirty) throw new Error(`${dir} exists but is not a clean ${tag} (${head.slice(0, 9)}${dirty ? ', changed' : ''}); remove it first`);
    log(`reusing the worktree ${dir} at ${tag} ${sha.slice(0, 9)}`);
    return;
  }
  execFileSync('git', ['-C', ROOT, 'worktree', 'add', '--detach', dir, sha], { stdio: 'inherit' });
}

async function capture(screen, def, opts) {
  const sha = tagCommit(def.tag);
  const tree = join(opts.scratch, def.tag);
  const web = join(tree, 'web');
  const dist = join(opts.scratch, `dist-${def.tag}`);
  const out = join(opts.scratch, `out-${screen}`);
  const testDir = join(web, 'tests/e2e/_fos-baseline');
  worktree(def.tag, sha, tree);
  if (!existsSync(join(web, 'node_modules/.package-lock.json'))) run('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: web });
  // A dead API address: every call goes to the tag's own page.route mock, never to a running server.
  const apiEnv = { VITE_FOS_API_URL: 'http://127.0.0.1:9', FOS_E2E_API_URL: 'http://127.0.0.1:9' };
  run('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { cwd: web, env: apiEnv });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(testDir, { recursive: true });
  const measurePath = join(WEB, 'tests/e2e/layout/harness/measure.ts');
  writeFileSync(join(testDir, 'baseline.spec.ts'), baselineSpec({ screen, def, measurePath, outDir: out }));
  const config = join(web, '_fos-baseline.config.ts');
  writeFileSync(config, baselineConfig({ port: opts.port, dist, testDir }));
  await new Promise((ok, fail) => {
    const child = spawn('npx', ['playwright', 'test', '-c', config], { cwd: web, env: { ...process.env, ...apiEnv }, stdio: 'inherit' });
    child.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`the 2.0 capture run exited ${code}`))));
  });
  const captures = {};
  mkdirSync(KEPT_CAPTURES_DIR, { recursive: true });
  for (const id of Object.keys(def.captures)) {
    const m = JSON.parse(readFileSync(join(out, `${id}.measure.json`), 'utf8'));
    if (m.unmocked.length) throw new Error(`${screen} ${id}: API calls the ${def.tag} mock did not answer: ${m.unmocked.join(', ')}`);
    captures[id] = { state: m.state, at: 1440, url: def.route, regions: Object.keys(def.regions), measurement: m.measurement };
    writeFileSync(join(KEPT_CAPTURES_DIR, `${id}.png`), readFileSync(join(out, `${id}.png`)));
  }
  mkdirSync(KEPT_MEASURES_DIR, { recursive: true });
  const file = join(KEPT_MEASURES_DIR, `${screen}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      { screen, founderos_tag: def.tag, founderos_sha: sha, measured: today(), tool: 'scripts/fos/parity/capture-founderos-2.0.mjs', selectors: 'scripts/fos/parity/founderos-2.0-regions.json', captures },
      null,
      1,
    ) + '\n',
  );
  const shots = Object.keys(def.captures).map((id) => `${id}.png ${Object.values(pngSize(join(KEPT_CAPTURES_DIR, `${id}.png`))).join(' × ')}`);
  return { file, sha, tree, dist, out, config, shots };
}

function cleanup(r, opts) {
  if (opts.keep) return log(`kept ${r.tree} and ${r.dist}`);
  execFileSync('git', ['-C', ROOT, 'worktree', 'remove', '--force', r.tree], { stdio: 'inherit' });
  rmSync(r.dist, { recursive: true, force: true });
  rmSync(r.out, { recursive: true, force: true });
  log(`removed the worktree ${r.tree} and the build`);
}

async function main(argv) {
  const opts = args(argv);
  const regions = readJson(KEPT_REGIONS_FILE);
  const annotations = existsSync(KEPT_RECORDS_DIR) ? loadAnnotations(KEPT_RECORDS_DIR) : {};
  const problems = keptProblems(regions, annotations);
  try {
    refuseScratchInsideCheckout(opts.scratch);
  } catch (e) {
    problems.push(e.message);
  }
  try {
    await refuseTakenPorts([opts.port]);
  } catch (e) {
    problems.push(e.message);
  }
  try {
    refuseHeaded({ argv });
  } catch (e) {
    problems.push(e.message);
  }
  const screens = Object.keys(regions).filter((s) => s !== 'about' && (!opts.only || opts.only.includes(s)));
  for (const s of screens) {
    try {
      log(`${s}: ${regions[s].tag} is ${tagCommit(regions[s].tag).slice(0, 9)}`);
    } catch (e) {
      problems.push(e.message);
    }
  }
  if (problems.length) {
    for (const p of problems) console.error(`[capture-2.0] ${p}`);
    return 1;
  }
  if (opts.check) {
    log(`check: ${screens.length} screen(s), port ${opts.port} free, scratch ${opts.scratch} outside the checkout`);
    return 0;
  }
  for (const screen of screens) {
    let r;
    try {
      r = await capture(screen, regions[screen], opts);
      log(`${screen}: measures ${relative(ROOT, r.file)}; captures ${r.shots.join(', ')}`);
      mkdirSync(KEPT_CAPTURES_DIR, { recursive: true });
      const logFile = join(KEPT_CAPTURES_DIR, 'CAPTURE-LOG.md');
      if (!existsSync(logFile)) {
        writeFileSync(
          logFile,
          '# FounderOS 2.0 baseline captures\n\nOne row per run of `scripts/fos/parity/capture-founderos-2.0.mjs` (W09-09, W16 §3.6): screens 2.1 keeps as 2.0 built them, captured and measured from a scratch worktree of the 2.0 tag, its own `npm ci` and production build, `vite preview`, and that tag\'s own e2e mocks.\n\n| Date | Screen | Tag | Commit | Route | Captures |\n|---|---|---|---|---|---|\n',
        );
      }
      appendFileSync(logFile, `| ${today()} | ${screen} | ${regions[screen].tag} | \`${r.sha.slice(0, 9)}\` | \`${regions[screen].route}\` | ${r.shots.join(', ')} |\n`);
    } finally {
      if (r) cleanup(r, opts);
      else if (!opts.keep) {
        const tree = join(opts.scratch, regions[screen].tag);
        if (existsSync(tree)) execFileSync('git', ['-C', ROOT, 'worktree', 'remove', '--force', tree], { stdio: 'inherit' });
        rmSync(join(opts.scratch, `dist-${regions[screen].tag}`), { recursive: true, force: true });
      }
    }
  }
  log('next: node scripts/fos/parity/gen-records.mjs');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[capture-2.0] ${e.message}`);
      process.exit(2);
    },
  );
}
