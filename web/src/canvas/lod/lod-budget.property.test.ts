import { describe, expect, it } from 'vitest';
import type { Level } from '../kinds/contract';
import { WINDOW_KINDS, type CanvasWindow, type LiveCost } from '../types';
import type { LiveBudgets } from './budgets';
import { assignLod } from './controller';
import { COMPILED_BUDGETS } from './load';

/**
 * C-30 (C §3.7): random cameras and windows, random history (levels from a
 * previous pass, the camera settled or not, a focus, a selection): no
 * budget is ever exceeded. Hot counts stay within each live_cost's budget,
 * mounted iframes (hot plus warm) within the mount cap, and a window that
 * isn't on the plane is always cold.
 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const COSTS: LiveCost[] = ['none', 'iframe', 'webgl', 'video', 'stream', 'native'];
const LEVELS: Level[] = ['hot', 'warm', 'cold', 'frozen'];

describe('LOD budgets, as a property', () => {
  it('never over any budget, over 2,000 random passes', () => {
    const rand = rng(424242);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    for (let pass = 0; pass < 2000; pass++) {
      const budgets: LiveBudgets = pass % 3 === 0 ? COMPILED_BUDGETS : { iframe: Math.floor(rand() * 6), iframe_mounted: Math.floor(rand() * 8), webgl: Math.floor(rand() * 8), video: Math.floor(rand() * 4), stream: Math.floor(rand() * 4), native: 1 };
      const n = 1 + Math.floor(rand() * 120);
      const cost = new Map<string, LiveCost>();
      const ws: CanvasWindow[] = Array.from({ length: n }, (_, i) => {
        const id = `w${String(i).padStart(3, '0')}`;
        cost.set(id, pick(COSTS));
        const state = rand() < 0.1 ? pick(['minimized', 'docked'] as const) : 'normal';
        return { id, space_id: 's', kind: pick(WINDOW_KINDS), ref: null, rect: { x: Math.round((rand() - 0.5) * 6000), y: Math.round((rand() - 0.5) * 4000), w: 100 + Math.round(rand() * 1200), h: 100 + Math.round(rand() * 900) }, z: 'V', state, group_id: null, title: '', locked: false, props: {}, version: 0, deleted_at: rand() < 0.03 ? 'x' : null };
      });
      const prev = new Map(ws.filter(() => rand() < 0.7).map((w) => [w.id, pick(LEVELS)]));
      const camera = { x: (rand() - 0.5) * 4000, y: (rand() - 0.5) * 3000, zoom: 0.1 + rand() * 1.9 };
      const focused = rand() < 0.5 ? pick(ws).id : null;
      const selected = new Set(ws.filter(() => rand() < 0.1).map((w) => w.id));
      const mru = new Map(ws.filter(() => rand() < 0.3).map((w) => [w.id, Math.floor(rand() * 100)]));
      const out = assignLod(ws, camera, { w: 1440, h: 900 }, focused, budgets, { prev, promote: rand() < 0.5, selected, mru, costOf: (w) => cost.get(w.id)! });

      expect(out.size).toBe(n);
      const hot: Record<string, number> = {};
      let mounted = 0;
      for (const w of ws) {
        const l = out.get(w.id)!;
        const c = cost.get(w.id)!;
        if (l === 'hot') hot[c] = (hot[c] ?? 0) + 1;
        if (c === 'iframe' && (l === 'hot' || l === 'warm')) mounted++;
        if (l === 'frozen') expect(c, 'only iframes freeze').toBe('iframe');
        if (w.state !== 'normal' || w.deleted_at) expect(l).toBe('cold');
      }
      for (const c of ['iframe', 'webgl', 'video', 'stream', 'native'] as const) expect(hot[c] ?? 0, `${c} hot in pass ${pass}`).toBeLessThanOrEqual(budgets[c]);
      expect(mounted, `iframes mounted in pass ${pass}`).toBeLessThanOrEqual(budgets.iframe_mounted);
    }
  });
});
