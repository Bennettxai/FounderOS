import { describe, expect, it } from 'vitest';
import { arrange } from '../commands';
import { CanvasEngine } from '../engine';
import { MemoryTransport } from '../sync/memory';
import { KINDS } from '../testing/kinds';
import type { CanvasWindow, Rect } from '../types';
import { CASCADE_STEP, GAP, type ArrangeWindow, arrangeAll, cascade, tile } from './arrange';
import { inflate, overlaps } from './geometry';

/**
 * C-17 (C §3.4): smart arrange as a property. Random spaces of 1 to 200
 * windows: no two results overlap, with the 24 gap between them and
 * around every obstacle; locked windows never move; the same input (in
 * any order) always gives the same output.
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
const LIVE_KINDS = KINDS.filter((k) => k.available !== 'reserved');

function randomSpace(rand: () => number, n: number): ArrangeWindow[] {
  return Array.from({ length: n }, (_, i) => {
    const k = LIVE_KINDS[Math.floor(rand() * LIVE_KINDS.length)]!;
    const w = Math.round(k.min.w + rand() * Math.min(1200, k.max.w - k.min.w));
    const h = Math.round(k.min.h + rand() * Math.min(900, k.max.h - k.min.h));
    return { id: `w${String(i).padStart(3, '0')}`, kind: k.kind, rect: { x: Math.round((rand() - 0.5) * 20_000), y: Math.round((rand() - 0.5) * 20_000), w, h }, z: `V${i}`, min: k.min, max: k.max, purpose: k.purpose };
  });
}

/** Separated by at least `gap` on one axis (touching at exactly `gap` is fine). */
const apart = (a: Rect, b: Rect, gap: number) => !overlaps(inflate(a, gap / 2), inflate(b, gap / 2));

function checkNoOverlap(out: Map<string, Rect>, obstacles: Rect[]) {
  const rs = [...out.entries()];
  for (let i = 0; i < rs.length; i++) {
    for (let j = i + 1; j < rs.length; j++) if (!apart(rs[i]![1], rs[j]![1], GAP)) throw new Error(`${rs[i]![0]} and ${rs[j]![0]} overlap or sit closer than ${GAP}`);
    for (const o of obstacles) if (!apart(rs[i]![1], o, GAP)) throw new Error(`${rs[i]![0]} overlaps an obstacle`);
  }
}

const shuffle = <T,>(rand: () => number, xs: T[]): T[] => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

const target = { x: -600, y: -300, w: 1392, h: 756 };

describe('arrange, as a property', () => {
  const rand = rng(20261211);
  const sizes = [1, 2, 3, 7, 12, 30, 61, 117, 200];
  for (const n of sizes) {
    it(`${n} window${n === 1 ? '' : 's'}: arrange all and tile never overlap, keep the gap, clear obstacles, and are deterministic`, () => {
      const ws = randomSpace(rand, n);
      const obstacles: Rect[] = Array.from({ length: Math.floor(rand() * 6) }, () => ({ x: Math.round((rand() - 0.3) * 3000), y: Math.round((rand() - 0.3) * 2000), w: 300 + Math.round(rand() * 500), h: 200 + Math.round(rand() * 400) }));
      for (const fn of [arrangeAll, tile]) {
        const out = fn(ws, target, obstacles);
        expect([...out.keys()].sort()).toEqual(ws.map((w) => w.id).sort());
        checkNoOverlap(out, obstacles);
        for (const w of ws) {
          const r = out.get(w.id)!;
          expect(Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.w) && Number.isInteger(r.h)).toBe(true);
          expect(r.w).toBeGreaterThanOrEqual(w.min.w);
          expect(r.h).toBeGreaterThanOrEqual(w.min.h);
          expect(r.w).toBeLessThanOrEqual(w.max.w);
          expect(r.h).toBeLessThanOrEqual(w.max.h);
          // Arrange all keeps each window's size.
          if (fn === arrangeAll) expect([r.w, r.h]).toEqual([w.rect.w, w.rect.h]);
        }
        // Deterministic, whatever order the windows come in.
        expect(fn(shuffle(rand, ws), target, obstacles)).toEqual(out);
        expect(fn(ws, target, obstacles)).toEqual(out);
      }
    });
  }

  it('cascade: 32-unit steps from the target top left in z order, clear of obstacles, deterministic', () => {
    const ws = randomSpace(rand, 40);
    const out = cascade(ws, target, []);
    const byZ = [...ws].sort((a, b) => (a.z < b.z ? -1 : 1));
    byZ.forEach((w, i) => expect(out.get(w.id)).toEqual({ x: target.x + i * CASCADE_STEP, y: target.y + i * CASCADE_STEP, w: w.rect.w, h: w.rect.h }));
    expect(cascade(shuffle(rand, ws), target, [])).toEqual(out);
    const obstacle = { x: target.x, y: target.y, w: 600, h: 600 };
    const moved = cascade(ws, target, [obstacle]);
    for (const r of moved.values()) expect(apart(r, obstacle, GAP)).toBe(true);
  });

  it('through the engine: locked, minimized and closed windows stay put; one batch; one undo restores every rect', async () => {
    const r2 = rng(5);
    const transport = new MemoryTransport({ kinds: KINDS });
    const engine = new CanvasEngine({ spaceId: 's', transport, kinds: KINDS });
    engine.camera.setViewport(1440, 900);
    const made: CanvasWindow[] = [];
    for (let i = 0; i < 60; i++) {
      const k = LIVE_KINDS[i % LIVE_KINDS.length]!;
      made.push(await engine.openWindow({ kind: k.kind, ref: null, title: `w${i}` }, { x: Math.round((r2() - 0.5) * 8000), y: Math.round((r2() - 0.5) * 8000) }));
    }
    const locked = made.filter((_, i) => i % 7 === 0).map((w) => w.id);
    const minimized = made[1]!.id;
    const closed = made[2]!.id;
    await engine.setLocked(locked, true);
    await engine.setWindowState([minimized], 'minimized', 'Minimize');
    await engine.setWindowState([closed], 'docked', 'Close');
    const before = new Map(engine.windows().map((w) => [w.id, { ...w.rect }]));
    const sent = transport.sent.length;
    await arrange(engine, 'all');
    expect(transport.sent.length - sent).toBe(1);
    for (const id of [...locked, minimized, closed]) expect(engine.getWindow(id)!.rect).toEqual(before.get(id));
    const placed = new Map(engine.windows().filter((w) => w.state === 'normal').map((w) => [w.id, w.rect]));
    const lockedRects = locked.map((id) => engine.getWindow(id)!.rect);
    const moved = new Map([...placed].filter(([id]) => !locked.includes(id)));
    checkNoOverlap(moved, lockedRects);
    engine.undo();
    for (const w of engine.windows()) expect(w.rect).toEqual(before.get(w.id));
    engine.dispose();
  });
});
