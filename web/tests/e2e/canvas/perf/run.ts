import type { Browser, Page } from '@playwright/test';
import { CANVAS_BASE_URL } from '../../../../playwright.config.ts';
import { glLost, instrument, longTasks, processInfo, type ProcInfo, recStart, recStop, resetLong, waitForQuiet, withLoadSamples } from './metrics.ts';
import type { LiveBudgets } from '../../../../src/canvas/lod/budgets.ts';
import { engineBench, engineCamera, engineLevels, engineReset, type Fixture, type Live, openEngine } from './engine.ts';
import { buildScript, domTarget, runScript, type ScriptRun } from './script.ts';
import { type FrameSummary, LOAD_LIMIT, quiet, summarize } from './summary.ts';

/**
 * One measured run of the shared script on the engine (C-33 to C-35), and
 * a point of a sweep (3 runs), under CR27's quiet-machine rule. (The P0
 * prototype it first measured was deleted by C-35.)
 */

/**
 * What a run measures: the engine, its own LOD deciding the levels from the
 * budgets given (or budgets.json), with a script that may be shortened to
 * some phases (scenario B pans).
 */
export type Surface = { kind: 'engine'; budgets?: LiveBudgets; phases?: readonly string[] };
const ENGINE: Surface = { kind: 'engine' };

export const VIEWPORT = { width: 1440, height: 900 };

export type RunResult = {
  fixture: Fixture;
  live: Live;
  frames: FrameSummary;
  script: ScriptRun;
  procs: ProcInfo;
  levels: Record<string, Record<string, number>>;
  /** The camera before and after the script: pan and pinch come back to where they started. */
  camera: { start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } };
  /** During the script: iframe reloads (must be 0), WebGL contexts lost, console context warnings, and the load fed in. */
  iframeReloads: number;
  glLost: number;
  contextWarnings: number;
  termBytesPerSec: number;
  streamFps: number;
  load: number[];
  valid: boolean;
  tries: number;
};

async function once(browser: Browser, fixture: Fixture, live: Live, surface: Surface): Promise<Omit<RunResult, 'load' | 'valid' | 'tries'>> {
  const io = { open: (p: Page) => openEngine(p, fixture, surface.budgets), bench: engineBench, reset: engineReset, camera: engineCamera };
  // The window and scale come from the project's launch flags (a real DPR of 2, 1440 x 900): no viewport emulation.
  const ctx = await browser.newContext({ baseURL: CANVAS_BASE_URL, viewport: null });
  try {
    const page = await ctx.newPage();
    const { contextWarnings } = await instrument(page);
    const before = await io.open(page);
    const zoom = await io.reset(page);
    // Let first paints, decoders and GL warm-up finish before the clock starts.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 2000)));
    const w0 = contextWarnings();
    const lost0 = await glLost(page);
    await resetLong(page);
    const all = buildScript({ startZoom: zoom, dragWorldDx: 1600 });
    // A surface may play only some phases (scenario B pans): those steps, re-timed one per frame.
    const phases = surface.phases;
    const steps = phases ? all.filter((st) => phases.includes(st.phase)).map((st, i) => ({ ...st, at: i * (1000 / 60) })) : all;
    const levels = await engineLevels(page);
    const cam0 = await io.camera(page);
    await recStart(page);
    const script = await runScript(page, steps, domTarget(page, before.ids, () => io.reset(page)), VIEWPORT);
    const deltas = await recStop(page);
    const long = await longTasks(page);
    const after = await io.bench(page);
    const cam1 = await io.camera(page);
    const procs = await processInfo(browser);
    const secs = script.ms / 1000;
    return {
      fixture,
      live,
      frames: summarize(deltas, long),
      script,
      procs,
      levels,
      camera: { start: cam0, end: cam1 },
      iframeReloads: after.stats.iframeLoads - before.stats.iframeLoads,
      glLost: (await glLost(page)) - lost0 + (after.stats.glContextLost - before.stats.glContextLost),
      contextWarnings: contextWarnings() - w0,
      termBytesPerSec: Math.round((after.stats.termBytes - before.stats.termBytes) / secs),
      streamFps: Math.round(((after.stats.streamFrames - before.stats.streamFrames) / secs) * 10) / 10,
    };
  } finally {
    await ctx.close();
  }
}

/**
 * CR27: the run counts only if the 1-minute load stayed under 8, sampled
 * every 10 s. If it crossed 8, wait for the machine to go quiet and run
 * again, up to 3 tries. The waiting is bounded for the whole process
 * (30 minutes by default, FOS_CANVAS_QUIET_BUDGET_MS): once it is spent, a
 * run that crosses 8 is kept as it is, marked invalid, and whatever it feeds
 * is report-only.
 */
let quietBudgetMs = Number(process.env.FOS_CANVAS_QUIET_BUDGET_MS || 30 * 60_000);
export async function measureRun(browser: Browser, fixture: Fixture, live: Live, log: (s: string) => void = () => {}, surface: Surface = ENGINE): Promise<RunResult> {
  let last: RunResult | null = null;
  // FOS_CANVAS_CR27_TRIES=1 is for trying the harness out: one try, never a wait. Measurements keep the default 3.
  const maxTries = Math.max(1, Number(process.env.FOS_CANVAS_CR27_TRIES || 3));
  for (let tries = 1; tries <= maxTries; tries++) {
    const { value, load } = await withLoadSamples(() => once(browser, fixture, live, surface));
    last = { ...value, load, valid: quiet(load), tries };
    if (last.valid) return last;
    if (tries === maxTries || quietBudgetMs <= 0) {
      log(`load crossed 8 (${load.join(', ')}); kept as invalid after ${tries} tr${tries === 1 ? 'y' : 'ies'}`);
      return last;
    }
    const t0 = Date.now();
    const now = await waitForQuiet(Math.min(10 * 60_000, quietBudgetMs), LOAD_LIMIT, Math.min(60_000, quietBudgetMs));
    quietBudgetMs -= Date.now() - t0;
    log(`load crossed 8 (${load.join(', ')}); waited ${Math.round((Date.now() - t0) / 1000)} s (load now ${now}, ${Math.max(0, Math.round(quietBudgetMs / 60_000))} min of waiting left), try ${tries + 1}`);
  }
  return last!;
}

/**
 * Before the first measured run: the build that perf-canvas starts with
 * leaves the load high for a minute or two. Wait until the 1-minute load is
 * under 6 (and at least 60 s), out of the same waiting budget.
 */
export async function settle(log: (s: string) => void = () => {}): Promise<void> {
  const t0 = Date.now();
  const now = await waitForQuiet(Math.min(10 * 60_000, quietBudgetMs), 6, 60_000);
  quietBudgetMs -= Date.now() - t0;
  log(`settled for ${Math.round((Date.now() - t0) / 1000)} s; load ${now}`);
}

export type PointResult = { live: Live; fixture: Fixture; pass: boolean; valid: boolean; runs: RunResult[] };

/** A sweep point: up to `runs` runs; it passes only if every run passes, so the first failing run ends it. */
export async function measurePoint(browser: Browser, fixture: Fixture, live: Live, runs = 3, log: (s: string) => void = () => {}, surface: Surface = ENGINE): Promise<PointResult> {
  const out: RunResult[] = [];
  for (let i = 0; i < runs; i++) {
    const r = await measureRun(browser, fixture, live, log, surface);
    out.push(r);
    // An iframe that leaves the screen goes cold and unmounts by design (C §3.7), so its reload when it comes
    // back is recorded, not judged.
    const ok = r.frames.pass && r.glLost === 0;
    log(`${fixture} ${JSON.stringify(live)} run ${i + 1}: ${ok ? 'pass' : 'FAIL'} fps ${r.frames.fps} p95 ${r.frames.p95} long ${r.frames.longTasks}${r.frames.why.length ? ` (${r.frames.why.join('; ')})` : ''} load ${r.load.join('/')}${r.valid ? '' : ' INVALID'}`);
    if (!ok) break;
  }
  const pass = out.length === runs && out.every((r) => r.frames.pass && r.glLost === 0);
  return { live, fixture, pass, valid: out.every((r) => r.valid), runs: out };
}

/** The compact form of a point for the records. */
export const brief = (p: PointResult) => ({
  live: p.live,
  pass: p.pass,
  valid: p.valid,
  runs: p.runs.map((r) => ({ fps: r.frames.fps, p95: r.frames.p95, p99: r.frames.p99, max: r.frames.max, long: r.frames.longTasks, worstLong: r.frames.worstLongTask, glLost: r.glLost, reloads: r.iframeReloads, renderers: r.procs.renderers, rssMb: r.procs.totalRssMb, load: r.load, lateP95: Math.round(r.script.lateP95 * 10) / 10 })),
});
