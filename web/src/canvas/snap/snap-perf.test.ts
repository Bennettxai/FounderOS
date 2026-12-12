// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SpatialHash } from './hash';
import { snapMove } from './snap';

/**
 * C-16 (C §3.3): speed. Candidates come from a uniform spatial hash (512
 * world units a cell), capped at the 50 nearest, so one call costs at most
 * 0.05 ms at 200 windows: 1,000 calls in 50 ms or less.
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

describe('snap speed', () => {
  it('1,000 calls at 200 windows take 50 ms or less', () => {
    const rand = rng(7);
    // 200 windows on a 20 x 10 grid of 400 x 300 cells with 24 gaps, jittered: rows, columns and gaps everywhere.
    const items = Array.from({ length: 200 }, (_, i) => ({
      id: `w${String(i).padStart(3, '0')}`,
      rect: { x: (i % 20) * 424 + Math.round(rand() * 6), y: Math.floor(i / 20) * 324 + Math.round(rand() * 6), w: 400, h: 300 },
    }));
    const hash = new SpatialHash(items);
    const moves = Array.from({ length: 1000 }, () => ({ x: rand() * 8000, y: rand() * 3000, w: 400, h: 300 }));
    const ctx = { others: hash, zoom: 1, viewport: { x: 0, y: 0, w: 1440, h: 900 }, grid: 16 };
    // Warm up the JIT, then take the best of five passes. The cost is the calls' own time: CPU time, so a gate
    // machine shared with other runs (CR27) doesn't count its neighbours' work against the engine. Wall time is
    // recorded beside it.
    for (const m of moves.slice(0, 200)) snapMove(m, ctx);
    let cpu = Infinity;
    let wall = Infinity;
    let snapped = 0;
    for (let pass = 0; pass < 5; pass++) {
      snapped = 0;
      const c0 = process.cpuUsage();
      const t0 = performance.now();
      for (const m of moves) if (snapMove(m, ctx).x) snapped++;
      wall = Math.min(wall, performance.now() - t0);
      const c = process.cpuUsage(c0);
      cpu = Math.min(cpu, (c.user + c.system) / 1000);
    }
    console.log(`snap: 1,000 calls at 200 windows, best of 5: ${cpu.toFixed(1)} ms CPU, ${wall.toFixed(1)} ms wall`);
    expect(snapped).toBeGreaterThan(0);
    expect(cpu).toBeLessThanOrEqual(50);
  });
});
