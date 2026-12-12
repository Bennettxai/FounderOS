/**
 * The idle verdict (W03-20) with the named stage (CR12) and its frosted
 * chrome (CR24). A route that names an animated stage may draw idle frames
 * inside it. Chrome that frosts what lies under it (the top bar, the dock,
 * sticky chrome bars and, until L-W03-1 lands, the sidebar) is re-blurred
 * whenever damage falls within its blur's reach (3 sigma), even though its
 * pixels don't change: Chrome grows the damage under a backdrop filter by
 * that reach. So the stage's allowance is the stage box plus each frosted
 * chrome box whose reach overlaps it, and only on a route with a named stage.
 * Damage outside that union still fails, and so does any frame where that
 * chrome's own pixels change (checked by `chromeChanged`).
 */
import type { Page } from '@playwright/test';
import type { Rect } from './agent';
import { DAMAGE_SCALE, damageWithin, fullViewport, type Damage, type TraceSummary } from './trace';

/** Shell chrome whose frost re-blurs over a stage beside it (CR24). */
export const FROSTED_CHROME = ['[data-slot=app-topbar]', '[data-slot=dock]', '[data-slot=sidebar-inner]', "[data-glass='chrome']"];

/** Whether a damage rect is covered by the union of CSS-px boxes, each grown by `margin`. */
export function damageCovered(d: Damage, boxes: Rect[], scale = DAMAGE_SCALE, margin = 2): boolean {
  if (!boxes.length || d.width <= 0 || d.height <= 0) return false;
  const bs = boxes.map((b) => ({
    x0: Math.floor((b.x - margin) * scale),
    y0: Math.floor((b.y - margin) * scale),
    x1: Math.ceil((b.x + b.width + margin) * scale),
    y1: Math.ceil((b.y + b.height + margin) * scale),
  }));
  const X = new Set([d.x, d.x + d.width]);
  const Y = new Set([d.y, d.y + d.height]);
  for (const b of bs) {
    for (const x of [b.x0, b.x1]) if (x > d.x && x < d.x + d.width) X.add(x);
    for (const y of [b.y0, b.y1]) if (y > d.y && y < d.y + d.height) Y.add(y);
  }
  const xs = [...X].sort((a, b) => a - b);
  const ys = [...Y].sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const cx = (xs[i]! + xs[i + 1]!) / 2;
      const cy = (ys[j]! + ys[j + 1]!) / 2;
      if (!bs.some((b) => cx >= b.x0 && cx <= b.x1 && cy >= b.y0 && cy <= b.y1)) return false;
    }
  }
  return true;
}

export type IdleVerdict = { fail: boolean; drawn: number; full: number; all: number; chrome: number };

/**
 * Frames drawn outside avatars and the stage's allowance, and whole-viewport
 * damage that allowance doesn't cover. `chrome` is only ever non-empty with a
 * named stage (see `chromeOverStage`).
 */
export function idleVerdict(s: TraceSummary, ignored: Rect[], stage: Rect | null, idleBudget: number, vp: { width: number; height: number }, chrome: Rect[] = []): IdleVerdict {
  const allowance = stage ? [stage, ...chrome] : [];
  const counted: Damage[] = [];
  let full = 0;
  for (const d of s.damage) {
    if (stage && damageWithin(d, stage)) continue;
    if (allowance.length > 1 && damageCovered(d, allowance)) continue;
    if (fullViewport(d, vp)) {
      full++;
      counted.push(d);
      continue;
    }
    if (d.width === 0 || d.height === 0) continue;
    if (ignored.some((r) => damageWithin(d, r))) continue;
    counted.push(d);
  }
  const drawn = Math.max(counted.length, s.damage.length ? 0 : s.drawn);
  return { fail: drawn > idleBudget || full > 0, drawn, full, all: s.drawn, chrome: chrome.length };
}

/** The frosted chrome boxes whose blur reach (3 sigma of `blur()`) overlaps the stage box (CR24). */
export async function chromeOverStage(page: Page, stage: Rect): Promise<(Rect & { sel: string; reach: number })[]> {
  return page.evaluate(
    ({ sels, box }) => {
      const out: { x: number; y: number; width: number; height: number; sel: string; reach: number }[] = [];
      const seen = new Set<Element>();
      for (const sel of sels) {
        for (const el of document.querySelectorAll(sel)) {
          if (seen.has(el)) continue;
          seen.add(el);
          const cs = getComputedStyle(el);
          const f = cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none';
          const m = /blur\(([\d.]+)px\)/.exec(f);
          if (!m || cs.visibility !== 'visible' || Number(cs.opacity) === 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          const reach = 3 * Number(m[1]);
          const hit = r.left - reach < box.x + box.width && r.right + reach > box.x && r.top - reach < box.y + box.height && r.bottom + reach > box.y;
          if (hit) out.push({ x: r.left, y: r.top, width: r.width, height: r.height, sel, reach });
        }
      }
      return out;
    },
    { sels: FROSTED_CHROME, box: stage },
  );
}

/**
 * The chrome boxes whose own pixels changed over `ms` (CR24: a re-blur may
 * cost a pass, never a visible change). Avatars are masked (CR12).
 */
export async function chromeChanged(page: Page, boxes: (Rect & { sel: string })[], mask: string, ms = 1200, shots = 4): Promise<string[]> {
  const changed: string[] = [];
  const masks = [page.locator(mask)];
  const snap = async (b: Rect) => page.screenshot({ clip: { x: b.x, y: b.y, width: b.width, height: b.height }, mask: masks, animations: 'allow', caret: 'initial' });
  const first = await Promise.all(boxes.map((b) => snap(b)));
  for (let k = 1; k < shots; k++) {
    await page.waitForTimeout(ms / (shots - 1));
    for (let i = 0; i < boxes.length; i++) {
      if (changed.includes(boxes[i]!.sel)) continue;
      if (!(await snap(boxes[i]!)).equals(first[i]!)) changed.push(boxes[i]!.sel);
    }
  }
  return changed;
}
