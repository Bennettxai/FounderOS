import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { brainCore } from '../layout/brain-core';
import { CELL, HitGrid } from './hit-grid';

/**
 * W06-06: on 1,000 nodes every node hits at its centre, a point 2 px outside
 * its radius misses it, and 10,000 lookups take 5 ms.
 */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const core = brainCore(JSON.parse(readFileSync(resolve(FIX, 'brain-1000.json'), 'utf8')) as GraphPayload, { w: 1440, h: 900 });
const pts = [...core.folders, ...core.pages];
const n = pts.length;
const x = Float32Array.from(pts, (p) => p.x - core.centre.x);
const y = Float32Array.from(pts, (p) => p.y - core.centre.y);
const r = Float32Array.from(pts, (p) => p.r);
const grid = new HitGrid();
grid.build({ n, x, y, r, nRot: 0 });

describe('the hit grid', () => {
  it('uses 32 px cells', () => expect(CELL).toBe(32));

  it('hits all 1,000 nodes at their centres', () => {
    expect(n).toBe(1000);
    for (let i = 0; i < n; i++) expect(grid.find(x[i], y[i]), pts[i].id).toBe(i);
  });

  it('misses a node 2 px outside its radius, in four directions', () => {
    for (let i = 0; i < n; i++) {
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const d = r[i] + 2;
        expect(grid.find(x[i] + dx * d, y[i] + dy * d)).not.toBe(i);
      }
    }
  });

  it('answers 10,000 lookups in 5 ms', () => {
    const qx = new Float32Array(10_000);
    const qy = new Float32Array(10_000);
    let s = 7;
    for (let k = 0; k < 10_000; k++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      qx[k] = (s % 1440) - 720;
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      qy[k] = (s % 900) - 450;
    }
    let best = Infinity;
    for (let round = 0; round < 5; round++) {
      const t0 = performance.now();
      let hits = 0;
      for (let k = 0; k < 10_000; k++) if (grid.find(qx[k], qy[k]) >= 0) hits++;
      best = Math.min(best, performance.now() - t0);
      expect(hits).toBeGreaterThan(0);
    }
    expect(best).toBeLessThanOrEqual(5);
  });

  it('finds a turning node with the pointer turned back by the rotation', () => {
    const g = new HitGrid();
    g.build({ n: 1, x: Float32Array.of(50), y: Float32Array.of(0), r: Float32Array.of(3), nRot: 1 });
    expect(g.find(50, 0, 0)).toBe(0);
    // Turned a quarter clockwise (y down), the node sits at (0, 50).
    expect(g.find(0, 50, Math.PI / 2)).toBe(0);
    expect(g.find(50, 0, Math.PI / 2)).toBe(-1);
  });
});
