/**
 * The compositor probe (W03-15, W03-02, research 05 Appendix A): a Chromium
 * trace around a pass, read for frames presented, dropped and presented with
 * missing content (`PipelineReporter`), the display compositor's damage per
 * drawn frame and render passes per frame (`DirectRenderer`).
 *
 * Counts gate; milliseconds are reported. Headless Chromium composites in
 * software, so read ratios, not absolute times, as GPU truth (W03 §5.3).
 */
import type { Browser, Page } from '@playwright/test';
import type { Rect } from './agent';

const CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'loading', 'cc', 'viz', 'benchmark'];

export type Damage = { x: number; y: number; width: number; height: number };

export type TraceSummary = {
  /** Frames the pipeline produced or tried to (states other than "no update desired"). */
  frames: number;
  presented: number;
  dropped: number;
  /** Presented with missing content: checkerboarding. */
  checkerboard: number;
  /**
   * Each checkerboarded frame's flags from Chromium's frame reporter, `t` in ms from the first presented frame.
   * The browser harness and perf-gl gate on `checkerboard`; the packaged CR31 comparison judges these (CR35).
   */
  checkerboarded: CheckerFrame[];
  /** Frames the display compositor drew, with their root damage (CSS px, DAMAGE_SCALE). */
  drawn: number;
  damage: Damage[];
  /** Render passes per drawn frame. */
  passesPerFrame: number;
  /** Mean compositor draw time per drawn frame (ms), reported only. */
  drawMs: number;
  /** Raster time over the pass (ms), reported only. */
  rasterMs: number;
  /** Median rAF interval in the page (ms), when sampled. */
  rafMedian?: number;
};

export type CheckerFrame = { t: number; needsRecord: boolean; needsRaster: boolean; affectsSmoothness: boolean };

type Ev = { name: string; ph: string; ts: number; dur?: number; args?: Record<string, unknown>; cat?: string };

/** Trace `pass` and summarise. One trace per browser at a time (the frames project runs one worker). */
export async function traced(browser: Browser, page: Page, pass: () => Promise<void>): Promise<TraceSummary> {
  await browser.startTracing(page, { categories: CATEGORIES });
  try {
    await pass();
  } catch (e) {
    await browser.stopTracing().catch(() => undefined);
    throw e;
  }
  const buf = await browser.stopTracing();
  const { traceEvents } = JSON.parse(buf.toString()) as { traceEvents: Ev[] };
  return summarise(traceEvents);
}

function parseRect(v: unknown): Damage | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/(-?\d+),(-?\d+)\s+(\d+)x(\d+)/);
  return m ? { x: Number(m[1]), y: Number(m[2]), width: Number(m[3]), height: Number(m[4]) } : null;
}

export function summarise(events: Ev[]): TraceSummary {
  type FR = { state?: string; has_missing_content?: boolean; checkerboarded_needs_raster?: boolean; checkerboarded_needs_record?: boolean; affects_smoothness?: boolean };
  const timed = events
    .filter((e) => e.name === 'PipelineReporter' && e.ph === 'b')
    .map((e) => ({ ts: e.ts, r: (e.args?.['chrome_frame_reporter'] ?? e.args?.['frame_reporter']) as FR | undefined }))
    .filter((x): x is { ts: number; r: FR } => !!x.r && x.r.state !== 'STATE_NO_UPDATE_DESIRED');
  const reports = timed.map((x) => x.r);
  const presentedFrames = timed.filter((x) => x.r.state?.startsWith('STATE_PRESENTED'));
  const presented = presentedFrames.length;
  const dropped = reports.filter((r) => r.state === 'STATE_DROPPED').length;
  const t0 = presentedFrames[0]?.ts ?? 0;
  const checkerboarded: CheckerFrame[] = presentedFrames
    .filter((x) => x.r.has_missing_content || x.r.checkerboarded_needs_raster || x.r.checkerboarded_needs_record)
    .map((x) => ({ t: Math.round((x.ts - t0) / 100) / 10, needsRecord: !!x.r.checkerboarded_needs_record, needsRaster: !!x.r.checkerboarded_needs_raster, affectsSmoothness: !!x.r.affects_smoothness }));
  const checkerboard = checkerboarded.length;
  const draws = events.filter((e) => e.name === 'DirectRenderer::DrawFrame ProcessForOverlays');
  const damage = draws.map((e) => parseRect(e.args?.['root_damage_rect'])).filter((d): d is Damage => !!d);
  const passes = events.filter((e) => e.name === 'DirectRenderer::DrawRenderPass' && (e.ph === 'X' || e.ph === 'B')).length;
  const drawFrames = events.filter((e) => e.name === 'DirectRenderer::DrawFrame' && e.ph === 'X');
  const drawMs = drawFrames.length ? drawFrames.reduce((s, e) => s + (e.dur ?? 0), 0) / drawFrames.length / 1000 : 0;
  const rasterMs = events.filter((e) => (e.name === 'RasterTask' || e.name === 'TileManager::RunRasterTask') && e.ph === 'X').reduce((s, e) => s + (e.dur ?? 0), 0) / 1000;
  const drawn = Math.max(draws.length, drawFrames.length);
  return {
    frames: reports.length,
    presented,
    dropped,
    checkerboard,
    checkerboarded,
    drawn,
    damage,
    passesPerFrame: drawn ? Math.round((passes / drawn) * 10) / 10 : 0,
    drawMs: Math.round(drawMs * 10) / 10,
    rasterMs: Math.round(rasterMs),
  };
}

/**
 * The scale of the display compositor's root damage rect relative to CSS px.
 * Measured: a 6 x 6 CSS px dot at (276, 171) on a device-scale-2 page reports
 * root damage "276,171 6x6", so the rect is in DIPs (CSS px at zoom 1).
 */
export const DAMAGE_SCALE = 1;

/** Whether a damage rect covers the whole viewport. */
export function fullViewport(d: Damage, vp: { width: number; height: number }, scale = DAMAGE_SCALE): boolean {
  return d.x <= 0 && d.y <= 0 && d.width >= vp.width * scale - 1 && d.height >= vp.height * scale - 1;
}

/** Whether a damage rect lies inside a CSS-px box plus `margin`. */
export function damageWithin(d: Damage, box: Rect, scale = DAMAGE_SCALE, margin = 2): boolean {
  const x0 = Math.floor((box.x - margin) * scale);
  const y0 = Math.floor((box.y - margin) * scale);
  const x1 = Math.ceil((box.x + box.width + margin) * scale);
  const y1 = Math.ceil((box.y + box.height + margin) * scale);
  return d.x >= x0 && d.y >= y0 && d.x + d.width <= x1 && d.y + d.height <= y1;
}

/**
 * Boxes whose damage the idle check ignores: a marked element plus 2 px.
 * Called with exactly one selector in the harness, AVATAR (CR12, W03-20;
 * tests/unit/exclusions.test.ts holds it to that).
 */
export async function ignoreDamageIn(page: Page, selector: string): Promise<Rect[]> {
  return page.evaluate((s) => window.__vis.rects(s), selector);
}

/** The median of rAF intervals sampled over `ms` (W03 §5.3's "rAF median"). */
export async function rafMedian(page: Page, ms: number): Promise<number> {
  return page.evaluate(async (dur) => {
    const ts: number[] = [];
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const tick = (t: number) => {
        ts.push(t);
        if (t - t0 < dur) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    const d = ts.slice(1).map((t, i) => t - ts[i]!);
    d.sort((a, b) => a - b);
    return d.length ? Math.round(d[Math.floor(d.length / 2)]! * 10) / 10 : 0;
  }, ms);
}

/** Scroll the page top to bottom and back in `step` px wheel steps `gapMs` apart (W03-15's pass). */
export async function scrollPass(page: Page, step = 120, gapMs = 16): Promise<number> {
  const vp = page.viewportSize() ?? { width: 1400, height: 900 };
  await page.mouse.move(Math.round(vp.width * 0.6), Math.round(vp.height * 0.6));
  const height = await page.evaluate(() => {
    const d = document.scrollingElement ?? document.documentElement;
    return d.scrollHeight - d.clientHeight;
  });
  const steps = Math.max(1, Math.ceil(height / step));
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, step);
    await page.waitForTimeout(gapMs);
  }
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, -step);
    await page.waitForTimeout(gapMs);
  }
  await page.waitForTimeout(300);
  return steps * 2;
}
