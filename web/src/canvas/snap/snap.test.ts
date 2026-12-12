import { describe, expect, it } from 'vitest';
import type { Rect } from '../types';
import { SpatialHash } from './hash';
import { type GuideKind, SNAP_PX, type SnapContext, snapMove, snapResize } from './snap';

/**
 * C-16 (C §3.3): the snap table. Candidates are other windows' edges and
 * centres, the viewport edges and the grid; the threshold is 8 screen px
 * (8 / zoom world units); priority per axis is window edges, then centres,
 * then the viewport, then equal gaps (snap-gaps.test.ts), then the grid;
 * inside a tier the nearest wins and equal distances go to the lower id.
 * Resize snaps only the edges being dragged.
 */
type Row = { name: string; moving: Rect; others: { id: string; rect: Rect }[]; ctx?: Partial<SnapContext>; x: number; y: number; kx: GuideKind | null; ky: GuideKind | null };

const A = { id: 'a', rect: { x: 0, y: 0, w: 500, h: 300 } };

const rows: Row[] = [
  { name: 'nothing near: no snap', moving: { x: 700, y: 700, w: 200, h: 100 }, others: [A], x: 700, y: 700, kx: null, ky: null },
  { name: 'left edge to a right edge', moving: { x: 503, y: 400, w: 200, h: 100 }, others: [A], x: 500, y: 400, kx: 'edge', ky: null },
  { name: 'right edge to a left edge', moving: { x: -195, y: 400, w: 200, h: 100 }, others: [A], x: -200, y: 400, kx: 'edge', ky: null },
  { name: 'top edge to a bottom edge', moving: { x: 900, y: 306, w: 200, h: 100 }, others: [A], x: 900, y: 300, kx: null, ky: 'edge' },
  { name: 'top edges line up', moving: { x: 600, y: -7, w: 200, h: 100 }, others: [A], x: 600, y: 0, kx: null, ky: 'edge' },
  { name: 'centre to centre', moving: { x: 155, y: 600, w: 200, h: 100 }, others: [A], x: 150, y: 600, kx: 'centre', ky: null },
  {
    name: 'an edge beats a nearer centre',
    moving: { x: 406, y: 500, w: 10, h: 50 },
    others: [
      { id: 'a', rect: { x: 0, y: 0, w: 400, h: 300 } },
      { id: 'b', rect: { x: 300, y: 1000, w: 220, h: 100 } },
    ],
    x: 400,
    y: 500,
    kx: 'edge',
    ky: null,
  },
  {
    name: 'inside a tier the nearest wins',
    moving: { x: 506, y: 400, w: 100, h: 100 },
    others: [A, { id: 'c', rect: { x: 503, y: -600, w: 80, h: 100 } }],
    x: 503,
    y: 400,
    kx: 'edge',
    ky: null,
  },
  {
    name: 'equal distances go to the lower id',
    moving: { x: 406, y: 500, w: 100, h: 50 },
    others: [
      { id: 'b', rect: { x: 0, y: 0, w: 400, h: 300 } },
      { id: 'a', rect: { x: 412, y: -500, w: 100, h: 50 } },
    ],
    x: 412,
    y: 500,
    kx: 'edge',
    ky: null,
  },
  {
    name: 'equal distances go to the lower id (the other way round)',
    moving: { x: 406, y: 500, w: 100, h: 50 },
    others: [
      { id: 'a', rect: { x: 0, y: 0, w: 400, h: 300 } },
      { id: 'b', rect: { x: 412, y: -500, w: 100, h: 50 } },
    ],
    x: 400,
    y: 500,
    kx: 'edge',
    ky: null,
  },
  { name: 'the grid', moving: { x: 37, y: 61, w: 200, h: 100 }, others: [], ctx: { grid: 16 }, x: 32, y: 64, kx: 'grid', ky: 'grid' },
  { name: 'a window edge beats the grid', moving: { x: 1003, y: 1000, w: 100, h: 100 }, others: [{ id: 'g', rect: { x: 700, y: 1500, w: 300, h: 100 } }], ctx: { grid: 16 }, x: 1000, y: 1008, kx: 'edge', ky: 'grid' },
  { name: 'the viewport edges', moving: { x: 5, y: 790, w: 100, h: 104 }, others: [], ctx: { viewport: { x: 0, y: 0, w: 1440, h: 900 } }, x: 0, y: 796, kx: 'viewport', ky: 'viewport' },
  { name: 'the viewport beats a nearer grid line', moving: { x: 4, y: 400, w: 100, h: 100 }, others: [], ctx: { viewport: { x: -3, y: -500, w: 1440, h: 900 }, grid: 16 }, x: -3, y: 400, kx: 'viewport', ky: 'grid' },
  { name: 'a window edge beats the viewport', moving: { x: 1, y: 400, w: 100, h: 100 }, others: [{ id: 'v', rect: { x: -200, y: 1000, w: 196, h: 50 } }], ctx: { viewport: { x: 0, y: -500, w: 1440, h: 900 } }, x: -4, y: 400, kx: 'edge', ky: null },
  { name: 'just outside the threshold: no snap', moving: { x: 509, y: 400, w: 200, h: 100 }, others: [A], x: 509, y: 400, kx: null, ky: null },
  { name: 'at zoom 0.5 the threshold is 16 world units', moving: { x: 514, y: 400, w: 200, h: 100 }, others: [A], ctx: { zoom: 0.5 }, x: 500, y: 400, kx: 'edge', ky: null },
  { name: 'at zoom 2 the threshold is 4 world units', moving: { x: 506, y: 400, w: 200, h: 100 }, others: [A], ctx: { zoom: 2 }, x: 506, y: 400, kx: null, ky: null },
];

describe('snap table', () => {
  for (const r of rows)
    it(r.name, () => {
      const out = snapMove(r.moving, { others: r.others, zoom: 1, ...r.ctx });
      expect({ x: out.rect.x, y: out.rect.y, kx: out.x, ky: out.y }).toEqual({ x: r.x, y: r.y, kx: r.kx, ky: r.ky });
      expect(out.rect.w).toBe(r.moving.w);
      expect(out.rect.h).toBe(r.moving.h);
      // A guide for every snapped axis except the grid.
      const kinds = out.guides.map((g) => g.kind).sort();
      const want = [r.kx, r.ky].filter((k): k is GuideKind => k !== null && k !== 'grid').sort();
      expect(kinds).toEqual(want);
    });

  it('a hash and a list give the same answer', () => {
    const others = [A, { id: 'b', rect: { x: 520, y: 0, w: 300, h: 300 } }, { id: 'c', rect: { x: 0, y: 324, w: 820, h: 200 } }];
    for (const m of [
      { x: 830, y: 5, w: 100, h: 100 },
      { x: 3, y: 530, w: 400, h: 100 },
      { x: 250, y: 150, w: 10, h: 10 },
    ])
      expect(snapMove(m, { others: new SpatialHash(others), zoom: 1, grid: 16 })).toEqual(snapMove(m, { others, zoom: 1, grid: 16 }));
  });

  it('threshold is 8 screen px', () => {
    expect(SNAP_PX).toBe(8);
  });
});

describe('resize snapping', () => {
  it('snaps only the edges being dragged', () => {
    // Right edge dragged to 497: snaps to A's right edge; the left edge stays even though it sits 3 from A's left.
    const r = { x: 3, y: 400, w: 494, h: 100 };
    const out = snapResize(r, { right: true }, { others: [A], zoom: 1 });
    expect(out.rect).toEqual({ x: 3, y: 400, w: 497, h: 100 });
    expect(out.x).toBe('edge');
    expect(out.y).toBeNull();
  });

  it('a left edge snap moves the origin and keeps the right edge', () => {
    const r = { x: 505, y: 400, w: 300, h: 100 };
    const out = snapResize(r, { left: true }, { others: [A], zoom: 1 });
    expect(out.rect).toEqual({ x: 500, y: 400, w: 305, h: 100 });
  });

  it('a corner snaps both of its edges, to windows, the viewport or the grid', () => {
    const r = { x: 600, y: 600, w: 395, h: 301 };
    const out = snapResize(r, { right: true, bottom: true }, { others: [], zoom: 1, grid: 16, viewport: { x: 0, y: 0, w: 1000, h: 2000 } });
    // Right: the viewport's right edge (1000) beats the grid line at 992. Bottom: the grid, 896.
    expect(out.rect).toEqual({ x: 600, y: 600, w: 400, h: 296 });
    expect([out.x, out.y]).toEqual(['viewport', 'grid']);
  });

  it('centres are not resize candidates', () => {
    // A's centre is 250; a right edge at 252 does not snap to it.
    const out = snapResize({ x: 100, y: 400, w: 152, h: 100 }, { right: true }, { others: [A], zoom: 1 });
    expect(out.rect.w).toBe(152);
  });
});
