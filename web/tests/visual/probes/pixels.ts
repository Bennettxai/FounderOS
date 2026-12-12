/**
 * The pixel probe (W03-14, research 05 Appendix A). A CDP screencast at CSS
 * resolution while animations run at 0.25 speed, so no state is shorter than
 * a frame. Per pixel: total luminance variation minus net change. A fade or a
 * slide scores about 0; something that leaves and comes back (a flash, a
 * frost pop, a blinking ring) scores high.
 *
 * Considered pixels exclude the popup plus 56 px and the trigger plus 8 px
 * (by geometry), pixels that moved on their own during a 1.2 s idle
 * recording (by measurement), and avatars (`maskSelector(AVATAR)`, W03-20).
 */
import type { CDPSession, Page } from '@playwright/test';
// pngjs as Playwright ships it (an exported subpath of playwright-core, the same version as @playwright/test).
import { PNG } from 'playwright-core/lib/utilsBundle';
import type { Rect } from './agent';

/** Luminance levels: a pixel flags when it leaves and comes back by more than 2 x T. */
export const T = 24;
/** The share of considered pixels that fails a trigger (W03-14). */
export const PIXEL_FAIL = 0.002;

export type Frame = { lum: Uint8Array; width: number; height: number; t: number; deviceWidth: number; deviceHeight: number };

type RawFrame = { data: string; t: number; deviceWidth: number; deviceHeight: number };

export type Screencast = { stop: () => Promise<Frame[]>; count: () => number; cdp: CDPSession };

/** Start a screencast; animations run at `rate` until stop(). */
export async function startScreencast(page: Page, opts: { rate?: number; format?: 'png' | 'jpeg' } = {}): Promise<Screencast> {
  const cdp = await page.context().newCDPSession(page);
  const raw: RawFrame[] = [];
  cdp.on('Page.screencastFrame', (f) => {
    raw.push({ data: f.data, t: f.metadata.timestamp ?? Date.now() / 1000, deviceWidth: f.metadata.deviceWidth, deviceHeight: f.metadata.deviceHeight });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: opts.rate ?? 0.25 });
  const vp = page.viewportSize() ?? { width: 1400, height: 900 };
  await cdp.send('Page.startScreencast', { format: opts.format ?? 'png', maxWidth: vp.width, maxHeight: vp.height, everyNthFrame: 1 });
  return {
    cdp,
    count: () => raw.length,
    stop: async () => {
      await cdp.send('Page.stopScreencast').catch(() => undefined);
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 }).catch(() => undefined);
      await cdp.detach().catch(() => undefined);
      return raw.map(decode);
    },
  };
}

function decode(f: RawFrame): Frame {
  const png = PNG.sync.read(Buffer.from(f.data, 'base64'));
  const n = png.width * png.height;
  const lum = new Uint8Array(n);
  const d = png.data;
  for (let p = 0, i = 0; p < n; p++, i += 4) lum[p] = Math.round(0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!);
  return { lum, width: png.width, height: png.height, t: f.t, deviceWidth: f.deviceWidth, deviceHeight: f.deviceHeight };
}

/** Pixels that move on their own: any change above T between consecutive frames of an idle recording. */
export async function idleMask(page: Page, ms = 1200, rate = 0.25): Promise<Uint8Array | null> {
  const sc = await startScreencast(page, { rate });
  await page.waitForTimeout(ms);
  const frames = await sc.stop();
  if (!frames.length) return null;
  const f0 = frames[0]!;
  const mask = new Uint8Array(f0.lum.length);
  for (let k = 1; k < frames.length; k++) {
    const a = frames[k - 1]!.lum;
    const b = frames[k]!.lum;
    if (a.length !== mask.length || b.length !== mask.length) continue;
    for (let p = 0; p < mask.length; p++) if (Math.abs(a[p]! - b[p]!) > T) mask[p] = 1;
  }
  return mask;
}

export type Score = { considered: number; flagged: number; score: number; frames: number; flaggedMask?: Uint8Array };

/** The leave-and-return score over `frames`, outside the excluded rects and the idle mask, inside `region` if given. */
export function flickerScore(frames: Frame[], opts: { exclude?: Rect[]; mask?: Uint8Array | null; region?: Rect; keepMask?: boolean } = {}): Score {
  const usable = frames.filter((f) => f.width === frames[0]?.width && f.height === frames[0]?.height);
  if (usable.length < 2) return { considered: 0, flagged: 0, score: 0, frames: usable.length };
  const { width: w, height: h } = usable[0]!;
  const scale = w / (usable[0]!.deviceWidth || w);
  const n = w * h;
  const tv = new Float32Array(n);
  const first = usable[0]!.lum;
  let prev = first;
  for (let k = 1; k < usable.length; k++) {
    const cur = usable[k]!.lum;
    for (let p = 0; p < n; p++) tv[p] += Math.abs(cur[p]! - prev[p]!);
    prev = cur;
  }
  const last = prev;
  const excl = (opts.exclude ?? []).map((r) => ({ x0: Math.floor(r.x * scale), y0: Math.floor(r.y * scale), x1: Math.ceil((r.x + r.width) * scale), y1: Math.ceil((r.y + r.height) * scale) }));
  const reg = opts.region ? { x0: opts.region.x * scale, y0: opts.region.y * scale, x1: (opts.region.x + opts.region.width) * scale, y1: (opts.region.y + opts.region.height) * scale } : null;
  let considered = 0;
  let flagged = 0;
  const flaggedMask = opts.keepMask ? new Uint8Array(n) : undefined;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (reg && (x < reg.x0 || x >= reg.x1 || y < reg.y0 || y >= reg.y1)) continue;
      if (opts.mask && opts.mask.length === n && opts.mask[p]) continue;
      let out = false;
      for (const r of excl) {
        if (x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1) {
          out = true;
          break;
        }
      }
      if (out) continue;
      considered++;
      if (tv[p]! - Math.abs(last[p]! - first[p]!) > 2 * T) {
        flagged++;
        if (flaggedMask) flaggedMask[p] = 1;
      }
    }
  }
  return { considered, flagged, score: considered ? flagged / considered : 0, frames: usable.length, flaggedMask };
}

/** A rect grown by `m` CSS px on every side. */
export function grow(r: Rect, m: number): Rect {
  return { x: r.x - m, y: r.y - m, width: r.width + 2 * m, height: r.height + 2 * m };
}

/**
 * Rects the pixel probe leaves out for a marked element: its box plus
 * `margin`. Called with exactly one selector in the harness, AVATAR (CR12,
 * W03-20; tests/unit/exclusions.test.ts holds it to that).
 */
export async function maskSelector(page: Page, selector: string, margin: number): Promise<Rect[]> {
  const rects = await page.evaluate((s) => window.__vis.rects(s), selector);
  return rects.map((r) => grow(r, margin));
}

/** A PNG of the flagged pixels, for a failure's evidence. */
export function flaggedPng(mask: Uint8Array, width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let p = 0; p < width * height; p++) {
    const on = mask[p] ? 255 : 0;
    png.data[p * 4] = on;
    png.data[p * 4 + 1] = 0;
    png.data[p * 4 + 2] = 0;
    png.data[p * 4 + 3] = on ? 255 : 0;
  }
  return PNG.sync.write(png);
}
