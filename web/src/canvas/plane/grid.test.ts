import { describe, expect, it } from 'vitest';
import type { Rect } from '../types';
import { GRID_GAP, gridPlacements } from './grid';

/** C-60's engine part: the Grid view's even grid in screen space. */
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('grid view layout', () => {
  const area = { x: 24, y: 24, w: 1392, h: 708 };

  it('places every window inside the area, scaled down never up, with no overlap', () => {
    for (const n of [1, 2, 5, 9, 30, 120]) {
      const wins = Array.from({ length: n }, (_, i) => ({ id: `w${i}`, rect: { x: (i * 397) % 3000, y: (i * 211) % 2000, w: 300 + ((i * 53) % 900), h: 200 + ((i * 31) % 700) } }));
      const p = gridPlacements(wins, area);
      expect(p.size).toBe(n);
      const drawn = wins.map((w) => {
        const q = p.get(w.id)!;
        expect(q.scale).toBeGreaterThan(0);
        expect(q.scale).toBeLessThanOrEqual(1);
        return { x: q.x, y: q.y, w: w.rect.w * q.scale, h: w.rect.h * q.scale };
      });
      for (const d of drawn) {
        expect(d.x).toBeGreaterThanOrEqual(area.x - 1);
        expect(d.y).toBeGreaterThanOrEqual(area.y - 1);
        expect(d.x + d.w).toBeLessThanOrEqual(area.x + area.w + 1);
        expect(d.y + d.h).toBeLessThanOrEqual(area.y + area.h + 1);
      }
      for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) expect(overlaps(drawn[i]!, drawn[j]!), `${n}: ${i} and ${j}`).toBe(false);
    }
  });

  it('reading order fills the grid row by row', () => {
    const wins = [
      { id: 'c', rect: { x: 0, y: 900, w: 400, h: 300 } },
      { id: 'b', rect: { x: 900, y: 0, w: 400, h: 300 } },
      { id: 'a', rect: { x: -50, y: 0, w: 400, h: 300 } },
      { id: 'd', rect: { x: 50, y: 900, w: 400, h: 300 } },
    ];
    const p = gridPlacements(wins, area);
    const order = [...p].sort(([, a], [, b]) => a.y - b.y || a.x - b.x).map(([id]) => id);
    expect(order).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a small window stays at 100%, centred in its cell', () => {
    const p = gridPlacements([{ id: 'x', rect: { x: 0, y: 0, w: 400, h: 300 } }], area);
    expect(p.get('x')).toEqual({ x: Math.round(24 + (1392 - 400) / 2), y: Math.round(24 + (708 - 300) / 2), scale: 1 });
    expect(GRID_GAP).toBe(24);
  });

  it('is deterministic and empty for no windows', () => {
    const wins = Array.from({ length: 13 }, (_, i) => ({ id: `w${i}`, rect: { x: i * 10, y: 0, w: 640, h: 480 } }));
    expect(gridPlacements(wins, area)).toEqual(gridPlacements([...wins].reverse(), area));
    expect(gridPlacements([], area).size).toBe(0);
  });
});
