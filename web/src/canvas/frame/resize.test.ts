import { describe, expect, it } from 'vitest';
import { CORNER_PX, EDGE_PX, HANDLES, type Handle, edgesOf, resizeRect } from './resize';

/**
 * C-12 (C §3.2): eight handles, each against K2's min and max, a
 * renderer's aspect and Shift's kept aspect. A left or top handle moves the
 * origin, so the opposite edge stays put.
 */
const start = { x: 100, y: 200, w: 800, h: 450 };
const lim = { min: { w: 400, h: 300 }, max: { w: 1200, h: 900 } };

/** The drag that grows (sign 1) or shrinks (-1) a handle's dimensions by d. */
function drag(h: Handle, d: number): [number, number] {
  const e = edgesOf(h);
  return [e.right ? d : e.left ? -d : 0, e.bottom ? d : e.top ? -d : 0];
}

/** The edges a handle doesn't drag stay exactly where they were. */
function expectAnchored(h: Handle, r: { x: number; y: number; w: number; h: number }) {
  const e = edgesOf(h);
  if (!e.left) expect(r.x, `${h} keeps the left edge`).toBeCloseTo(start.x, 9);
  if (!e.top) expect(r.y, `${h} keeps the top edge`).toBeCloseTo(start.y, 9);
  if (e.left) expect(r.x + r.w, `${h} keeps the right edge`).toBeCloseTo(start.x + start.w, 9);
  if (e.top) expect(r.y + r.h, `${h} keeps the bottom edge`).toBeCloseTo(start.y + start.h, 9);
}

describe('resize', () => {
  it('has eight handles: edges 6 px, corners 12 px', () => {
    expect([...HANDLES].sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(EDGE_PX).toBe(6);
    expect(CORNER_PX).toBe(12);
  });

  for (const h of HANDLES) {
    describe(`handle ${h}`, () => {
      const e = edgesOf(h);
      it('moves only its own edges', () => {
        const [dx, dy] = drag(h, 50);
        const r = resizeRect(start, h, dx, dy, lim);
        expect(r.w).toBe(e.left || e.right ? 850 : 800);
        expect(r.h).toBe(e.top || e.bottom ? 500 : 450);
        expectAnchored(h, r);
        // A drag across the other axis does nothing to an edge handle.
        if (h.length === 1) {
          const across = resizeRect(start, h, e.left || e.right ? 0 : 77, e.top || e.bottom ? 0 : 77, lim);
          expect(across).toEqual(start);
        }
      });

      it('stops at the kind minimum, origin moved on left and top', () => {
        const [dx, dy] = drag(h, -5000);
        const r = resizeRect(start, h, dx, dy, lim);
        expect(r.w).toBe(e.left || e.right ? lim.min.w : 800);
        expect(r.h).toBe(e.top || e.bottom ? lim.min.h : 450);
        expectAnchored(h, r);
      });

      it('stops at the kind maximum', () => {
        const [dx, dy] = drag(h, 5000);
        const r = resizeRect(start, h, dx, dy, lim);
        expect(r.w).toBe(e.left || e.right ? lim.max.w : 800);
        expect(r.h).toBe(e.top || e.bottom ? lim.max.h : 450);
        expectAnchored(h, r);
      });

      it("keeps a renderer's aspect (16:9), inside min and max", () => {
        const a = { ...lim, aspect: 16 / 9 };
        for (const d of [-5000, -100, 0, 37, 5000]) {
          const [dx, dy] = drag(h, d);
          const r = resizeRect(start, h, dx, dy, a);
          expect(r.w / r.h).toBeCloseTo(16 / 9, 9);
          expect(r.w).toBeGreaterThanOrEqual(lim.min.w - 1e-9);
          expect(r.h).toBeGreaterThanOrEqual(lim.min.h - 1e-9);
          expect(r.w).toBeLessThanOrEqual(lim.max.w + 1e-9);
          expect(r.h).toBeLessThanOrEqual(lim.max.h + 1e-9);
          if (e.left) expect(r.x + r.w).toBeCloseTo(start.x + start.w, 9);
          else expect(r.x).toBe(start.x);
          if (e.top) expect(r.y + r.h).toBeCloseTo(start.y + start.h, 9);
          else expect(r.y).toBe(start.y);
        }
        // The aspect's own bounds: the smallest 16:9 inside min is 533.3 x 300; the largest inside max is 1200 x 675.
        const [sx, sy] = drag(h, -5000);
        expect(resizeRect(start, h, sx, sy, a).h).toBeCloseTo(300, 9);
        const [bx, by] = drag(h, 5000);
        expect(resizeRect(start, h, bx, by, a).w).toBeCloseTo(1200, 9);
      });

      it('Shift keeps the start aspect', () => {
        const [dx, dy] = drag(h, 120);
        const r = resizeRect(start, h, dx, dy, lim, true);
        expect(r.w / r.h).toBeCloseTo(start.w / start.h, 9);
        expect(r.w).toBeGreaterThan(start.w);
      });
    });
  }

  it('a corner with an aspect follows the larger relative change', () => {
    const a = { ...lim, aspect: 2 };
    const s = { x: 0, y: 0, w: 800, h: 400 };
    // Width grows 10%, height 50%: height leads.
    expect(resizeRect(s, 'se', 80, 200, a)).toEqual({ x: 0, y: 0, w: 1200, h: 600 });
    // Width grows 25%, height 5%: width leads.
    expect(resizeRect(s, 'se', 200, 20, a)).toEqual({ x: 0, y: 0, w: 1000, h: 500 });
  });
});
