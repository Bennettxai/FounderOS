// B-15 (spec/v3/workstreams/B-brain.md §5.1): the dial's geometry, pure.
import { describe, expect, it } from 'vitest';
import { buildModel, type Fixture } from '../model';
import type { InstrumentColours } from '../tokens';
import { dialRadius, layoutDial, PHONE_W } from './dial';

const C = {
  ground: [0, 0, 0, 1],
  ink100: [1, 1, 1, 1],
  ink56: [1, 1, 1, 0.56],
  ink24: [1, 1, 1, 0.24],
  signal: [1, 0.6, 0, 1],
  alert: [1, 0, 0, 1],
  dept: Array.from({ length: 8 }, (_, i) => [0.3 + i * 0.08, 0.5, 0.7, 1]),
  css: {},
  deptCss: [],
  mono: 'monospace',
  display: 'sans-serif',
} as unknown as InstrumentColours;

function fixture(n: number, agentsPer = 6): Fixture {
  const departments = Array.from({ length: n }, (_, i) => ({ id: `d${i}`, name: `Dept ${i}`, position: i, colour_token: null }));
  const agents = departments.flatMap((d, i) =>
    Array.from({ length: agentsPer }, (_, j) => ({ id: `a${i}-${j}`, name: `Agent ${j}`, department_id: d.id, lead: j === 0, state: 'idle' as const, seed: i * 31 + j, hired_at: '' })),
  );
  const skills = departments.flatMap((d, i) =>
    Array.from({ length: 10 }, (_, j) => ({ id: `s${i}-${j}`, name: `Skill ${j}`, department_id: d.id, agent_id: `a${i}-0`, group: 'G', state: 'idle' as const, runs: 0, last_run_at: '' })),
  );
  return { fixture: 't', now: '2026-12-01T00:00:00Z', meta: { nodes: 0, pages_total: 0, docs_cap: 1000 }, departments, agents, skills, documents: [] };
}

const SIZES: [number, number][] = [
  [1440, 900],
  [1280, 800],
  [390, 844],
];

describe('layoutDial (§5.1)', () => {
  for (const N of [1, 2, 8, 12, 16]) {
    for (const [W, H] of SIZES) {
      it(`N=${N} at ${W}x${H}: equal sectors, the first centred on 180, no overlaps`, () => {
        const m = buildModel(fixture(N), C);
        const L = layoutDial(m, W, H);
        const width = 360 / N;
        L.sectors.forEach((s, i) => {
          expect(Math.abs(s.b1 - s.b0 - width)).toBeLessThan(0.001 * (180 / Math.PI));
          expect(s.bearing).toBeCloseTo(180 + i * width, 6);
        });
        // Creatures never overlap: centres at least their radii plus 3 px apart.
        for (let a = 0; a < L.creatures.length; a++)
          for (let b = a + 1; b < L.creatures.length; b++) {
            const p = L.creatures[a];
            const q = L.creatures[b];
            expect(Math.hypot(p.x - q.x, p.y - q.y), `${p.agent.id} / ${q.agent.id}`).toBeGreaterThanOrEqual(p.r + q.r + 3 - 1e-6);
          }
      });
    }
  }

  it('R is 0.42 min(W, H) at 1440 x 900, and 0.40 W on phones', () => {
    expect(dialRadius(1440, 900)).toBeCloseTo(378, 6);
    expect(dialRadius(390, 844)).toBeLessThanOrEqual(0.4 * 390 + 1e-9);
    expect(390).toBeLessThan(PHONE_W);
  });

  it('labels stay on a 560 px stage with 8 px to spare (top and bottom name and line)', () => {
    for (const W of [900, 1280, 1440]) {
      const R = dialRadius(W, 560);
      // The bottom label's line sits 1.05R + 12 + 23 px below centre, with 3 px of descender.
      expect(1.05 * R + 12 + 26).toBeLessThanOrEqual(560 / 2 - 8 + 1e-9);
    }
  });

  it('a rotation turns every bearing and nothing else', () => {
    const m = buildModel(fixture(8), C);
    const a = layoutDial(m, 1440, 900, 0);
    const b = layoutDial(m, 1440, 900, 45);
    expect(b.sectors.map((s) => s.bearing - 45)).toEqual(a.sectors.map((s) => s.bearing));
    expect(b.R).toBe(a.R);
  });
});
