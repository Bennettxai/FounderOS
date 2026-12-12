import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { type LongEntry, LOAD_LIMIT } from './summary.ts';

/**
 * C-05 (spec/v3/workstreams/C-canvas.md §4.1): the canvas metrics collector.
 * - rAF frame intervals and long tasks (and long animation frames, kept for
 *   the record) from an init script, so they cover the page from its start;
 * - renderer processes from CDP `SystemInfo.getProcessInfo` (which lists
 *   each process's type, id and CPU time), with each one's resident memory
 *   read from `ps`, because getProcessInfo carries no memory figure;
 * - WebGL context losses: `webglcontextlost` events in the page and
 *   Chrome's "Too many active WebGL contexts" console warning;
 * - iframe `load` counts (the surface reports them; the engine's perf page does).
 * Results go to `<outputDir>/canvas-perf.json` (web/test-results).
 */

const CHROME_PATHS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/google/chrome/chrome', '/usr/bin/google-chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];

/** perf-canvas never skips: without Google Chrome it fails. */
export function requireChrome(): void {
  if (!CHROME_PATHS.some((p) => existsSync(p))) throw new Error('perf-canvas needs Google Chrome');
}

/** Install the recorders before any page script runs. */
export async function instrument(page: Page): Promise<{ contextWarnings: () => number }> {
  let warnings = 0;
  page.on('console', (m) => {
    if (/too many active webgl contexts|context lost/i.test(m.text())) warnings++;
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const long: { type: string; d: number; t: number }[] = [];
    w.__long = long;
    for (const type of ['longtask', 'long-animation-frame']) {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.duration > 50) long.push({ type, d: Math.round(e.duration * 10) / 10, t: Math.round(e.startTime) });
        }).observe({ type, buffered: true });
      } catch {
        // Unsupported entry type: nothing recorded, and the guard spec checks support.
      }
    }
    w.__observes = PerformanceObserver.supportedEntryTypes;
    let lost = 0;
    w.__glLost = () => lost;
    addEventListener('webglcontextlost', () => lost++, true);
    const rec = { ts: [] as number[], gen: 0 };
    w.__rec = {
      start() {
        rec.ts = [];
        const gen = ++rec.gen;
        const loop = (t: number) => {
          if (rec.gen !== gen) return;
          rec.ts.push(t);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      },
      stop() {
        rec.gen++;
        const d: number[] = [];
        for (let i = 1; i < rec.ts.length; i++) d.push(Math.round((rec.ts[i]! - rec.ts[i - 1]!) * 1000) / 1000);
        return d;
      },
    };
  });
  return { contextWarnings: () => warnings };
}

type Win = { __rec: { start(): void; stop(): number[] }; __long: LongEntry[]; __glLost(): number };
export const recStart = (page: Page) => page.evaluate(() => (window as unknown as Win).__rec.start());
export const recStop = (page: Page) => page.evaluate(() => (window as unknown as Win).__rec.stop());
export const resetLong = (page: Page) => page.evaluate(() => void ((window as unknown as Win).__long.length = 0));
export const longTasks = (page: Page) => page.evaluate(() => (window as unknown as Win).__long.slice());
export const glLost = (page: Page) => page.evaluate(() => (window as unknown as Win).__glLost());

export type ProcInfo = { renderers: number; gpu: number; total: number; rendererRssMb: number[]; gpuRssMb: number; totalRssMb: number };

/** Chrome's processes (CDP SystemInfo.getProcessInfo) and each one's resident memory (ps). */
export async function processInfo(browser: Browser): Promise<ProcInfo> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { processInfo: list } = (await cdp.send('SystemInfo.getProcessInfo')) as { processInfo: { type: string; id: number; cpuTime: number }[] };
    const rss = rssMb(list.map((p) => p.id));
    const renderers = list.filter((p) => p.type === 'renderer');
    const gpu = list.filter((p) => p.type === 'GPU' || p.type === 'gpu-process');
    return {
      renderers: renderers.length,
      gpu: gpu.length,
      total: list.length,
      rendererRssMb: renderers.map((p) => rss.get(p.id) ?? 0).sort((a, b) => b - a),
      gpuRssMb: gpu.reduce((a, p) => a + (rss.get(p.id) ?? 0), 0),
      totalRssMb: Math.round(list.reduce((a, p) => a + (rss.get(p.id) ?? 0), 0)),
    };
  } finally {
    await cdp.detach();
  }
}

function rssMb(pids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!pids.length || process.platform === 'win32') return out;
  try {
    const text = execFileSync('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { encoding: 'utf8' });
    for (const line of text.trim().split('\n')) {
      const [pid, kb] = line.trim().split(/\s+/).map(Number);
      if (pid && kb) out.set(pid, Math.round(kb / 102.4) / 10);
    }
  } catch {
    // A process ended between the two calls: its memory is unknown, left out.
  }
  return out;
}

/** CR27: sample the 1-minute load every 10 s while `fn` runs. */
export async function withLoadSamples<T>(fn: () => Promise<T>, everyMs = 10_000): Promise<{ value: T; load: number[] }> {
  const load: number[] = [];
  const sample = () => load.push(Math.round(os.loadavg()[0]! * 100) / 100);
  sample();
  const timer = setInterval(sample, everyMs);
  try {
    const value = await fn();
    sample();
    return { value, load };
  } finally {
    clearInterval(timer);
  }
}

/**
 * Wait (up to `maxMs`) for the 1-minute load to drop under `below` (8 by
 * default), polling every 10 s, and never less than `minMs`: the 1-minute
 * average lags, so a moment under the line right after a spike isn't quiet.
 */
export async function waitForQuiet(maxMs: number, below = LOAD_LIMIT, minMs = 0): Promise<number> {
  const t0 = Date.now();
  for (;;) {
    const l = os.loadavg()[0]!;
    const waited = Date.now() - t0;
    if ((l < below && waited >= minMs) || waited >= maxMs) return Math.round(l * 100) / 100;
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

/**
 * C-07: open WebGL2 contexts in one page until Chrome loses one. The cap is
 * how many were alive when the first was lost. Contexts are released after.
 */
export async function measureWebglCap(page: Page, max = 64): Promise<{ cap: number; opened: number }> {
  return page.evaluate(async (limit) => {
    const ctxs: WebGL2RenderingContext[] = [];
    let lost = -1;
    for (let i = 0; i < limit && lost < 0; i++) {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      const gl = c.getContext('webgl2');
      if (!gl) break;
      c.addEventListener('webglcontextlost', () => {
        if (lost < 0) lost = ctxs.length;
      });
      ctxs.push(gl);
      // A draw, so each context is really in use; then let the loss event land.
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      if (lost < 0 && ctxs.some((g) => g.isContextLost())) lost = ctxs.length;
    }
    const opened = ctxs.length;
    for (const gl of ctxs) gl.getExtension('WEBGL_lose_context')?.loseContext();
    // `lost` counts the contexts open when the first one went, the new one included.
    return { cap: lost < 0 ? opened : lost - 1, opened };
  }, max);
}

export const machine = () => ({
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  memGb: Math.round(os.totalmem() / 2 ** 30),
  os: `${os.type()} ${os.release()}`,
  macos: process.platform === 'darwin' ? macVersion() : null,
});

function macVersion(): string | null {
  try {
    return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** Merge `data` under `section` in <outputDir>/canvas-perf.json (written as it goes, so a failure keeps the rest). */
export function writePerf(info: TestInfo, section: string, data: unknown): string {
  const file = path.join(info.project.outputDir, 'canvas-perf.json');
  mkdirSync(path.dirname(file), { recursive: true });
  let all: Record<string, unknown>;
  try {
    all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    all = {};
  }
  all[section] = data;
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n');
  return file;
}
