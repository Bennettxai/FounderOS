import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { CORE_PAGES_MAX, FOLDER_RING, PAGE_LIMIT, brainCore } from './brain-core';

/** W06-15: the dive lays out 1,000 pages in 8 ms in Node, never past 0.95R, deterministic by id. */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const p1000 = JSON.parse(readFileSync(resolve(FIX, 'brain-1000.json'), 'utf8')) as GraphPayload;
const size = { w: 1440, h: 900 };

describe('the core dive', () => {
  const l = brainCore(p1000, size);

  it('lays out every page of brain-1000 (988) under the 1,000 cap, folders on the 0.55R ring', () => {
    expect(l.pages).toHaveLength(988);
    expect(l.pages.length).toBeLessThanOrEqual(CORE_PAGES_MAX);
    for (const f of l.folders) expect(Math.hypot(f.x - l.centre.x, f.y - l.centre.y)).toBeCloseTo(FOLDER_RING * l.R, 6);
    expect(l.edges).toHaveLength(1500);
  });

  it('keeps every page within 0.95R', () => {
    for (const pg of l.pages) expect(Math.hypot(pg.x - l.centre.x, pg.y - l.centre.y) + pg.r).toBeLessThanOrEqual(PAGE_LIMIT * l.R + 1e-9);
  });

  it('puts the highest degree innermost in each cluster', () => {
    for (const f of l.folders) {
      const mine = l.pages.filter((pg) => pg.folder === f.id);
      const d = (pg: (typeof mine)[number]) => Math.hypot(pg.x - f.x, pg.y - f.y);
      const top = mine.reduce((a, b) => (b.degree > a.degree ? b : a), mine[0]);
      expect(d(top)).toBeLessThanOrEqual(Math.min(...mine.map(d)) + 1e-9);
    }
  });

  it('is deterministic by id, whatever the input order', () => {
    const rev = brainCore({ nodes: [...p1000.nodes].reverse(), edges: [...p1000.edges].reverse() }, size);
    const pos = (x: typeof l) => Object.fromEntries(x.pages.map((pg) => [pg.id, `${pg.x.toFixed(3)},${pg.y.toFixed(3)}`]));
    expect(pos(rev)).toEqual(pos(l));
  });

  it('caps at 1,000 pages by degree', () => {
    const nodes = [...p1000.nodes];
    for (let i = 0; i < 300; i++) nodes.push({ id: `kp:extra-${i}`, kind: 'knowledge_page', label: 'x', parent_id: 'kf:inbox', status: 'live', data: { degree: 0 } });
    const big = brainCore({ nodes, edges: p1000.edges }, size);
    expect(big.pages).toHaveLength(CORE_PAGES_MAX);
    expect(big.pagesTotal).toBe(1288);
  });

  it('lays out 1,000 pages in 8 ms in Node (median of 20)', () => {
    const ts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      brainCore(p1000, size);
      ts.push(performance.now() - t0);
    }
    expect(ts.sort((a, b) => a - b)[10]).toBeLessThanOrEqual(8);
  });
});
