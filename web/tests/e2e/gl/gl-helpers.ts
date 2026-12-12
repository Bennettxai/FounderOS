import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';

/**
 * Shared helpers for the graph engine's GPU specs (W06-01, W06-12): the GPU
 * guard, the spike page, frame and long-task recorders, the React commit
 * counter and the results file.
 */

/** Software renderers: a run on one of these is not a GPU measurement (master §3.5, research 03). */
export const SOFTWARE = /SwiftShader|llvmpipe|Software|Basic Render/i;

const CHROME_PATHS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome', '/usr/bin/google-chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];

/** perf-gl never skips: without Google Chrome it fails with this message. */
export function requireChrome(): void {
  if (!CHROME_PATHS.some((p) => existsSync(p))) throw new Error('perf-gl needs Google Chrome');
}

export type GpuInfo = { webgl2: boolean; renderer: string; vendor: string; timer: boolean };

export async function readGpu(page: Page): Promise<GpuInfo> {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return { webgl2: false, renderer: '', vendor: '', timer: false };
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      webgl2: true,
      renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
      vendor: String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
      timer: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')),
    };
  });
}

/** What disqualifies a browser from the GPU budgets; empty when it passes. */
export function guardProblems(g: GpuInfo): string[] {
  const out: string[] = [];
  if (!g.webgl2) out.push('no WebGL2');
  if (SOFTWARE.test(g.renderer)) out.push(`software renderer: ${g.renderer}`);
  if (!g.timer) out.push('no EXT_disjoint_timer_query_webgl2');
  return out;
}

/** Fail unless the page renders on a hardware GPU with the timer query. */
export async function expectGpu(page: Page): Promise<GpuInfo> {
  await page.goto('about:blank');
  const g = await readGpu(page);
  expect(guardProblems(g), `GPU guard: ${g.renderer}`).toEqual([]);
  return g;
}

/**
 * Before the app loads: a React commit counter (the DevTools hook, which
 * production React calls on every commit; the Profiler API is a no-op in a
 * production build), long tasks and long animation frames over 50 ms, and a
 * rAF interval recorder.
 */
export async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => {
        w.__commits = (w.__commits as number) + 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      checkDCE: () => {},
      on: () => {},
      off: () => {},
      emit: () => {},
      sub: () => () => {},
    };
    type Script = { sourceURL: string; invoker: string; duration: number };
    const long: { type: string; d: number; t: number; scripts?: { src: string; invoker: string; d: number }[] }[] = [];
    w.__long = long;
    for (const type of ['longtask', 'long-animation-frame']) {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.duration <= 50) continue;
            const scripts = (e as unknown as { scripts?: Script[] }).scripts?.map((s) => ({ src: s.sourceURL.split('/').pop() ?? '', invoker: s.invoker, d: Math.round(s.duration) }));
            long.push({ type, d: e.duration, t: e.startTime, scripts });
          }
        }).observe({ type, buffered: true });
      } catch {
        // Not supported: the count stays 0, and the gate's own check (below) says so.
      }
    }
    w.__observes = PerformanceObserver.supportedEntryTypes;
    const rec = {
      ts: [] as number[],
      gen: 0,
      start() {
        rec.ts = [];
        // A new generation: a loop from an earlier start stops at its next frame.
        const gen = ++rec.gen;
        const loop = (t: number) => {
          if (rec.gen !== gen) return;
          rec.ts.push(t);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      },
      stop(): number[] {
        rec.gen++;
        const d: number[] = [];
        for (let i = 1; i < rec.ts.length; i++) d.push(rec.ts[i] - rec.ts[i - 1]);
        return d;
      },
    };
    w.__rec = rec;
  });
}

export type Fixture = 'brain-230' | 'brain-530' | 'brain-1000';

/** Open the spike on a fixture and wait for the scene and its entrance. */
export async function openSpike(page: Page, fixture: Fixture, query = ''): Promise<void> {
  await page.goto(`/__kg-spike?fixture=${fixture}${query}`);
  await page.waitForFunction(() => window.__kgSpike?.ready || window.__kgSpike?.error, null, { timeout: 20_000 });
  const err = await page.evaluate(() => window.__kgSpike?.error ?? null);
  expect(err, 'spike error').toBeNull();
  await page.waitForFunction(() => (window.__kgSpike?.timings.settled ?? 0) > 0 || !!new URLSearchParams(location.search).get('kgTime'), null, { timeout: 10_000 });
}

export type LongFrame = { type: string; d: number; t: number; scripts?: { src: string; invoker: string; d: number }[] };
export const longTasks = (page: Page) => page.evaluate(() => (window as unknown as { __long: LongFrame[] }).__long.slice());
/** The engine's frame counter and the page clock, for a rate over a window. */
export const frameMark = (page: Page) => page.evaluate(() => ({ f: window.__kgStats!.frames, t: performance.now() }));
export const rate = (a: { f: number; t: number }, b: { f: number; t: number }) => ((b.f - a.f) * 1000) / Math.max(1, b.t - a.t);
export const resetLong = (page: Page) => page.evaluate(() => ((window as unknown as { __long: unknown[] }).__long.length = 0));
export const commits = (page: Page) => page.evaluate(() => (window as unknown as { __commits: number }).__commits);
export const recStart = (page: Page) => page.evaluate(() => (window as unknown as { __rec: { start(): void } }).__rec.start());
export const recStop = (page: Page) => page.evaluate(() => (window as unknown as { __rec: { stop(): number[] } }).__rec.stop());
export const statsReset = (page: Page) => page.evaluate(() => window.__kgStats!.reset());
export const stats = (page: Page) =>
  page.evaluate(() => {
    const s = window.__kgStats!;
    return { frames: s.frames, cpu: s.cpu, gpu: s.gpu, drawCalls: s.drawCalls, drawCallsMax: s.drawCallsMax, uniformWritesMax: s.uniformWritesMax, instances: s.instances, renderer: s.renderer, layout: s.layout.slice() };
  });

export function pct(xs: readonly number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** Frames missed against a 60 Hz cadence (an interval of 2 frames is 1 dropped). */
export function dropped(deltas: readonly number[], hz = 60): { dropped: number; expected: number; percent: number } {
  const f = 1000 / hz;
  let d = 0;
  let total = 0;
  for (const x of deltas) {
    total += x;
    if (x > 1.5 * f) d += Math.round(x / f) - 1;
  }
  const expected = Math.round(total / f);
  return { dropped: d, expected, percent: expected ? (100 * d) / expected : 0 };
}

/**
 * Frame intervals on the vsync grid. At vsync every interval is a whole
 * number of refreshes; the page clock adds ±0.1 ms of jitter (16.6 to 16.8 ms
 * for one 60 Hz frame). Snapping each interval to the nearest whole number of
 * refreshes removes the jitter and keeps every missed refresh (a 33 ms
 * interval stays 33.3).
 */
export function onVsync(deltas: readonly number[], hz = 60): number[] {
  const p = 1000 / hz;
  return deltas.map((d) => Math.max(1, Math.round(d / p)) * p);
}

export const fps = (deltas: readonly number[]) => (deltas.length ? (1000 * deltas.length) / deltas.reduce((a, b) => a + b, 0) : 0);

/** Wait on the page's clock (no test sleeps on a timer outside the page). */
export const waitMs = (page: Page, ms: number) => page.evaluate((m) => new Promise((r) => setTimeout(r, m)), ms);

export type Row = { actual: number | string; budget: string; pass: boolean; note?: string };

/** Merge rows into <outputDir>/brain-perf.json (written as it goes, so a failure keeps the rest). */
export function record(info: TestInfo, section: string, rows: Record<string, Row>, extra: Record<string, unknown> = {}): void {
  const file = path.join(info.project.outputDir, 'brain-perf.json');
  mkdirSync(path.dirname(file), { recursive: true });
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    data = {};
  }
  const sec = (data[section] as Record<string, unknown>) ?? {};
  data[section] = { ...sec, ...rows, ...extra };
  writeFileSync(file, JSON.stringify(data, null, 2));
}

/** A row: record it and check it softly, so every row is measured even when one fails. */
export function row(rows: Record<string, Row>, name: string, raw: number, op: '<=' | '>=' | '==', budget: number, unit = ''): void {
  // Page clocks tick in 0.1 ms steps; compare at 1 µs so float noise (16.700000000000728) can't decide a row.
  const actual = Number.isFinite(raw) ? Math.round(raw * 1000) / 1000 : raw;
  const pass = op === '<=' ? actual <= budget : op === '>=' ? actual >= budget : actual === budget;
  rows[name] = { actual: Number.isFinite(actual) ? actual : String(actual), budget: `${op} ${budget}${unit}`, pass };
  expect.soft(pass, `${name}: ${actual} ${op} ${budget}${unit}`).toBe(true);
}
