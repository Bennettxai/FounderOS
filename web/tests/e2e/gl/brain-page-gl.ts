import { expect, type Page } from '@playwright/test';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { BRAIN_230, BRAIN_530, withBrain, type BrainMockOptions } from '../mocks/brain';
import type { MockApiOptions } from '../mock-api';

/**
 * The Brain page on the GPU (W06-39 to W06-46): the real `/brain` in the
 * perf-gl production build with the test hooks (`window.__kgBrain`,
 * `__kgStats`, `?kgTime`), against the brain mocks.
 */
export type PageFixture = 'brain-230' | 'brain-530' | 'brain-1000';

/** The mock options for a fixture: brain-1000 is the 530 org layer with the 1,000-page dive behind the core. */
export function pageApi(fx: PageFixture, extra: BrainMockOptions = {}, base: MockApiOptions = {}): MockApiOptions {
  return withBrain({ brainGraph: fx === 'brain-230' ? BRAIN_230 : BRAIN_530, ...extra }, { connections: 'live', ...base });
}

export type Ground = 'white' | 'grey' | 'black' | 'dots';

/** Before the app loads: the ground and the motion setting (the appearance the app reads first). */
export async function appearance(page: Page, ground: Ground = 'grey', motion: 'auto' | 'reduced' | 'full' = 'auto'): Promise<void> {
  const v = JSON.stringify({ ground, accent: 'ice', transparency: 'auto', motion });
  // The app's first paint reads localStorage; the server's copy (the settings mock) reads the cookie.
  await page.context().addCookies([{ name: 'fos-appearance', value: encodeURIComponent(v), url: 'http://127.0.0.1' }]);
  await page.addInitScript((x) => localStorage.setItem('fos-appearance', x), v);
}

/** Open /brain and wait for the scene (and, with a running clock, the settled entrance). */
export async function openBrainGl(page: Page, query = '', opts: { core?: boolean } = {}): Promise<void> {
  await page.goto(`/brain${query}`);
  await page.waitForFunction(() => window.__kgBrain?.ready, null, { timeout: 30_000 });
  if (!/kgTime=/.test(query)) await page.waitForFunction(() => (window.__kgBrain?.timings.settled ?? 0) > 0, null, { timeout: 10_000 });
  // The dive's payload loads once the entrance settles and rebuilds the scene with it; wait for that,
  // so a measure never straddles the rebuild (a live brain only).
  if (opts.core !== false) await page.waitForFunction(() => window.__kgBrain!.coreLoaded() || !document.querySelector('[data-testid="brain-orb"][data-state="live"]'), null, { timeout: 15_000 });
  // Every department's focus extras (W06-19) join the scene in one rebuild at rest: wait for that too.
  // A brain that can't answer them leaves the rest set's fans (a soft wait).
  await page.waitForFunction(() => window.__kgBrain!.extrasLoaded(), null, { timeout: 5_000 }).catch(() => undefined);
}

/** The dive: open the core and wait until it is laid out and settled. */
export async function openCore(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__kgBrain!.coreLoaded(), null, { timeout: 15_000 });
  await page.evaluate(() => window.__kgBrain!.openCore());
  await page.waitForFunction(() => window.__kgBrain!.mode() === 'core', null, { timeout: 10_000 });
  await page.waitForTimeout(1300);
}

/** The ask pill types once after the entrance (once the sections are in); React is idle once it rests. */
export async function pillResting(page: Page): Promise<void> {
  const pill = page.getByTestId('brain-ask-pill');
  await expect(pill).toHaveAttribute('data-typed', 'true', { timeout: 15_000 });
  await expect(pill).toHaveAttribute('data-typing', 'false', { timeout: 15_000 });
}

/** A PNG's RGBA pixels. */
export function decode(png: Buffer): { w: number; h: number; data: Buffer } {
  const img = PNG.sync.read(png);
  return { w: img.width, h: img.height, data: img.data };
}

/** Peak signal-to-noise ratio of two same-size images (dB); Infinity when identical. `skip` leaves out one disc (image px). */
export function psnr(a: Buffer, b: Buffer, skip?: { x: number; y: number; r: number }): number {
  const x = decode(a);
  const y = decode(b);
  if (x.w !== y.w || x.h !== y.h) throw new Error('psnr: sizes differ');
  let se = 0;
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    if (skip) {
      const px = (i / 4) % x.w;
      const py = Math.floor(i / 4 / x.w);
      if ((px - skip.x) ** 2 + (py - skip.y) ** 2 <= skip.r * skip.r) continue;
    }
    for (let c = 0; c < 3; c++) {
      const d = x.data[i + c] - y.data[i + c];
      se += d * d;
      n++;
    }
  }
  const mse = se / n;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

/** WCAG relative luminance of an sRGB colour in 0..1. */
export function luminance([r, g, b]: number[]): number {
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: number[], b: number[]): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}
