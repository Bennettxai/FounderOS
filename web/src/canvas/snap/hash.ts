import type { Rect } from '../types';

/**
 * A uniform spatial hash over world rects (C §3.3): cells of 512 world
 * units. Built once per gesture over the windows that don't move, then
 * queried each frame for the candidates near the moving rect.
 */
export const CELL = 512;

export type Item = { id: string; rect: Rect };

/** A cell's key as one number (cells are within ±65,536 of the origin: the world is ±1,000,000 units). */
const key = (gx: number, gy: number): number => gx * 131_072 + gy;

export class SpatialHash {
  private cells = new Map<number, Item[]>();
  readonly items: readonly Item[];
  constructor(items: readonly Item[], private cell = CELL) {
    this.items = items;
    for (const it of items) {
      const [x0, y0, x1, y1] = this.span(it.rect);
      for (let gx = x0; gx <= x1; gx++)
        for (let gy = y0; gy <= y1; gy++) {
          const k = key(gx, gy);
          const list = this.cells.get(k);
          if (list) list.push(it);
          else this.cells.set(k, [it]);
        }
    }
  }

  private span(r: Rect): [number, number, number, number] {
    const c = this.cell;
    return [Math.floor(r.x / c), Math.floor(r.y / c), Math.floor((r.x + r.w) / c), Math.floor((r.y + r.h) / c)];
  }

  /**
   * The items whose rect is within `reach` world units of `r`, nearest
   * first (by centre distance, ties by id), at most `cap`. When the cells
   * around `r` hold fewer than `cap`, the search widens ring by ring up to
   * `maxRings`, so a row of windows further away still offers its gap.
   */
  near(r: Rect, reach: number, cap = 50, maxRings = 3): Item[] {
    const seen = new Set<Item>();
    const [x0, y0, x1, y1] = this.span({ x: r.x - reach, y: r.y - reach, w: r.w + 2 * reach, h: r.h + 2 * reach });
    for (let ring = 0; ring <= maxRings; ring++) {
      for (let gx = x0 - ring; gx <= x1 + ring; gx++)
        for (let gy = y0 - ring; gy <= y1 + ring; gy++) {
          if (ring > 0 && gx > x0 - ring && gx < x1 + ring && gy > y0 - ring && gy < y1 + ring) continue;
          {
            const list = this.cells.get(key(gx, gy));
            if (list) for (const it of list) seen.add(it);
          }
        }
      if (seen.size >= cap) break;
    }
    // Under the cap, every item is a candidate and snapping's tie-breaks don't depend on order: no sort.
    if (seen.size <= cap) return [...seen];
    const mx = r.x + r.w / 2;
    const my = r.y + r.h / 2;
    const ds: { it: Item; d: number }[] = [];
    for (const it of seen) {
      const dx = it.rect.x + it.rect.w / 2 - mx;
      const dy = it.rect.y + it.rect.h / 2 - my;
      ds.push({ it, d: dx * dx + dy * dy });
    }
    ds.sort((a, b) => a.d - b.d || (a.it.id < b.it.id ? -1 : a.it.id > b.it.id ? 1 : 0));
    const out: Item[] = [];
    for (let i = 0; i < ds.length && i < cap; i++) out.push(ds[i]!.it);
    return out;
  }
}
