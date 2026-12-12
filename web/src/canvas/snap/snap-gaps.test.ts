import { describe, expect, it } from 'vitest';
import { snapMove } from './snap';

/**
 * C-16 (C §3.3): equal gaps, the second pass. When the moving window lines
 * up in a row (or column) with two or more windows, it snaps to the gap
 * they already share, and both gaps show a measured guide; between two
 * neighbours it snaps to the middle. Gaps rank above the grid and below
 * window edges and centres.
 */
const row = [
  { id: 'a', rect: { x: 0, y: 0, w: 100, h: 100 } },
  { id: 'b', rect: { x: 140, y: 0, w: 100, h: 100 } },
];
const col = [
  { id: 'a', rect: { x: 0, y: 0, w: 100, h: 100 } },
  { id: 'b', rect: { x: 0, y: 160, w: 100, h: 100 } },
];
const gaps = (r: ReturnType<typeof snapMove>) => r.guides.filter((g) => g.kind === 'gap').map((g) => g.size);

describe('equal gaps', () => {
  it('after a row: the gap the row shares, measured twice', () => {
    const out = snapMove({ x: 283, y: 30, w: 100, h: 50 }, { others: row, zoom: 1 });
    expect(out.rect.x).toBe(280);
    expect(out.x).toBe('gap');
    expect(gaps(out)).toEqual([40, 40]);
  });

  it('before a row', () => {
    const out = snapMove({ x: -137, y: 30, w: 100, h: 50 }, { others: row, zoom: 1 });
    expect(out.rect.x).toBe(-140);
    expect(out.x).toBe('gap');
    expect(gaps(out)).toEqual([40, 40]);
  });

  it('between two neighbours: the middle, both gaps equal', () => {
    const others = [row[0]!, { id: 'c', rect: { x: 400, y: 0, w: 100, h: 100 } }];
    const out = snapMove({ x: 203, y: 30, w: 100, h: 40 }, { others, zoom: 1 });
    expect(out.rect.x).toBe(200);
    expect(gaps(out)).toEqual([100, 100]);
  });

  it('in a column', () => {
    const out = snapMove({ x: 30, y: 324, w: 50, h: 100 }, { others: col, zoom: 1 });
    expect(out.rect.y).toBe(320);
    expect(out.y).toBe('gap');
    expect(gaps(out)).toEqual([60, 60]);
  });

  it('one neighbour is not a row: no gap snap', () => {
    const out = snapMove({ x: 143, y: 30, w: 100, h: 50 }, { others: [row[0]!], zoom: 1 });
    expect(out.x).toBeNull();
    expect(out.rect.x).toBe(143);
  });

  it('a window that does not line up with the row is not part of it', () => {
    const out = snapMove({ x: 283, y: 300, w: 100, h: 50 }, { others: row, zoom: 1 });
    expect(out.x).toBeNull();
  });

  it('a gap beats the grid; a window edge beats a gap', () => {
    // Grid 16: 283 would go to 288 (+5); the gap at 280 (-3) wins anyway, by tier.
    expect(snapMove({ x: 285, y: 30, w: 100, h: 50 }, { others: row, zoom: 1, grid: 16 }).rect.x).toBe(280);
    // A third window whose left edge sits at 287: its edge (+2 on the right edge 385... no, on the left edge) wins over the gap.
    const others = [...row, { id: 'e', rect: { x: 287, y: 500, w: 50, h: 50 } }];
    const out = snapMove({ x: 284, y: 30, w: 100, h: 50 }, { others, zoom: 1 });
    expect(out.rect.x).toBe(287);
    expect(out.x).toBe('edge');
  });
});
