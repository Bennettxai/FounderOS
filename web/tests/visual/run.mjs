#!/usr/bin/env node
// `npm run test:visual` (W03-09, W03-25): the flicker harness's phases, one
// after another on one build: visual-selftest, visual-dom, visual-frames
// (sharded by route, CR20b), visual-frames-solo, visual-pixels. Each phase
// runs whatever the one before found, so a route's failure in the DOM probes
// never hides the frame measurements; the exit code is non-zero when any phase
// failed. Builds web into dist-visual (or FOS_VISUAL_DIST) once and serves it
// with vite preview on FOS_VISUAL_PORT (5390), unless FOS_VISUAL_REUSE=1 and a
// server already answers there.
//
// W03-25's budget is the gating wall time (CR30: self-test, DOM, frames,
// frames-solo). Every phase's seconds, the workers, the machine's 1-minute
// load at each phase's start and end, and the worker-seconds per project go
// to timing.json; `gating` is the verdict and its time, then the report-only
// pixel phase runs and is timed on its own (`pixels`). The exit code is the
// gating verdict.
//
// Extra arguments go to every phase (--grep, --output=<dir>: each phase writes
// to <dir>/<phase>). `--list` lists every test in one go.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '../..');
const port = process.env.FOS_VISUAL_PORT || '5390';
const api = process.env.FOS_E2E_API_URL || 'http://127.0.0.1:8899';
const base = `http://127.0.0.1:${port}`;
const PHASES = ['visual-selftest', 'visual-dom', 'visual-frames', 'visual-frames-solo', 'visual-pixels'];
/** Report-only phases (W03-14, Q-W03-4): run after the verdict, outside W03-25's budget (CR30), and never fail the run. */
const REPORT_ONLY = ['visual-pixels'];
const dist = process.env.FOS_VISUAL_DIST || 'dist-visual';
const load1 = () => Math.round(os.loadavg()[0] * 10) / 10;
const config = path.join(here, 'visual.config.ts');

const args = process.argv.slice(2);
const outArg = args.find((a) => a.startsWith('--output='));
const rest = args.filter((a) => a !== outArg);

const run = (cmd, argv, env = {}) =>
  new Promise((resolve) => {
    const p = spawn(cmd, argv, { cwd: web, stdio: 'inherit', env: { ...process.env, ...env } });
    p.on('exit', (code) => resolve(code ?? 1));
  });

async function up() {
  try {
    return (await fetch(`${base}/`)).ok;
  } catch {
    return false;
  }
}

async function main() {
  if (rest.includes('--list')) process.exit(await run('npx', ['playwright', 'test', '-c', config, ...rest]));

  const started = Date.now();
  const timing = { at: new Date().toISOString(), workers: { dom: Number(process.env.FOS_VISUAL_WORKERS || 4), frames: Number(process.env.FOS_VISUAL_FRAMES_WORKERS || 3) }, cpus: os.cpus().length, build: null, phases: {}, total: null };
  let preview = null;
  if (!(process.env.FOS_VISUAL_REUSE === '1' && (await up()))) {
    const t0 = Date.now();
    const built = await run('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'], { VITE_FOS_API_URL: api });
    if (built !== 0) process.exit(built);
    timing.build = Math.round((Date.now() - t0) / 1000);
    console.log(`test:visual: built ${dist} in ${timing.build} s`);
    preview = spawn('npx', ['vite', 'preview', '--outDir', dist, '--port', port, '--strictPort', '--host', '127.0.0.1'], { cwd: web, stdio: 'ignore', env: { ...process.env, VITE_FOS_API_URL: api, FOS_WEB_PORT: port } });
    process.on('exit', () => preview?.kill('SIGTERM'));
    for (let i = 0; i < 120 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));
    if (!(await up())) {
      console.error(`test:visual: vite preview didn't answer on ${base}`);
      process.exit(1);
    }
  }

  // one run, one parts folder: cleared here, kept across the phases
  const results = process.env.FOS_VISUAL_RESULTS ? path.resolve(process.env.FOS_VISUAL_RESULTS) : path.join(web, 'test-results/visual');
  if (process.env.FOS_VISUAL_KEEP_PARTS !== '1') rmSync(path.join(results, 'parts'), { recursive: true, force: true });

  const codes = {};
  // W14-04: at a phone width the self-test's plants (desktop overlays on view-only screens) don't apply; the probes do.
  const phases = process.env.FOS_VISUAL_PHONE ? PHASES.filter((p) => p !== 'visual-selftest') : PHASES;
  const gatingFrom = Date.now();
  const writeTiming = () => {
    mkdirSync(results, { recursive: true });
    writeFileSync(path.join(results, 'timing.json'), JSON.stringify(timing, null, 1));
  };
  const runPhase = async (phase) => {
    const t0 = Date.now();
    const loadStart = load1();
    const out = outArg ? [`${outArg}/${phase}`] : [];
    codes[phase] = await run('npx', ['playwright', 'test', '-c', config, '--project', phase, '--no-deps', '--pass-with-no-tests', ...out, ...rest], {
      FOS_VISUAL_REUSE: '1',
      FOS_VISUAL_KEEP_PARTS: '1',
      FOS_VISUAL_PORT: port,
    });
    const s = Math.round((Date.now() - t0) / 1000);
    timing.phases[phase] = { s, exit: codes[phase], load: [loadStart, load1()] };
    writeTiming();
    console.log(`test:visual: ${phase} exit ${codes[phase]} in ${s} s (1-minute load ${loadStart} -> ${load1()})`);
  };
  /** Worker-seconds per project, from the parts each test wrote (W03-25's budget arithmetic). */
  const workerSeconds = () => {
    const by = {};
    let files = [];
    try {
      files = readdirSync(path.join(results, 'parts')).filter((f) => f.endsWith('.json'));
    } catch {
      /* no parts */
    }
    for (const f of files) {
      const p = JSON.parse(readFileSync(path.join(results, 'parts', f), 'utf8'));
      by[p.project] = (by[p.project] ?? 0) + p.ms / 1000;
    }
    return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round(v)]));
  };

  // CR30: the 30 minutes covers the phases that gate; the report-only pixel phase runs after the verdict, timed apart.
  for (const phase of phases.filter((p) => !REPORT_ONLY.includes(p))) await runPhase(phase);
  const failed = Object.entries(codes).filter(([, c]) => c !== 0);
  timing.gating = { s: Math.round((Date.now() - gatingFrom) / 1000), phases: Object.keys(codes), workerSeconds: workerSeconds(), pass: failed.length === 0 };
  writeTiming();
  console.log(`test:visual: verdict ${failed.length ? `failed in ${failed.map(([p]) => p).join(', ')}` : 'every gating phase passed'}; gating wall time ${Math.floor(timing.gating.s / 60)} min ${timing.gating.s % 60} s (budget 30 min, W03-25, CR30)`);

  const pixelsFrom = Date.now();
  for (const phase of phases.filter((p) => REPORT_ONLY.includes(p))) await runPhase(phase);
  const ws = workerSeconds();
  timing.pixels = { s: Math.round((Date.now() - pixelsFrom) / 1000), workerSeconds: ws['visual-pixels'] ?? 0, exit: codes['visual-pixels'] ?? null, reportOnly: true };
  preview?.kill('SIGTERM');
  timing.total = Math.round((Date.now() - started) / 1000);
  writeTiming();
  console.log(`test:visual: pixel phase (report only) exit ${codes['visual-pixels']} in ${timing.pixels.s} s; whole run ${Math.floor(timing.total / 60)} min ${timing.total % 60} s`);
  process.exit(failed.length ? 1 : 0);
}

void main();
