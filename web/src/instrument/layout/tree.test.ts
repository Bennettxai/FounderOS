// B-16 (spec/v3/workstreams/B-brain.md §5.2): the department tree's geometry.
import { describe, expect, it } from 'vitest';
import { buildModel, type Fixture } from '../model';
import type { InstrumentColours } from '../tokens';
import { layoutTree } from './tree';

const C = {
  ground: [0, 0, 0, 1],
  ink100: [1, 1, 1, 1],
  ink56: [1, 1, 1, 0.56],
  ink24: [1, 1, 1, 0.24],
  signal: [1, 0.6, 0, 1],
  alert: [1, 0, 0, 1],
  dept: Array.from({ length: 8 }, () => [0.4, 0.5, 0.7, 1]),
  css: {},
  deptCss: [],
  mono: 'monospace',
  display: 'sans-serif',
} as unknown as InstrumentColours;

function fx(skillsPer: number, agents = 6): Fixture {
  const departments = [{ id: 'd0', name: 'Sales', position: 0, colour_token: null, groups: Array.from({ length: agents }, (_, j) => `Role ${j}`) }];
  return {
    fixture: 't',
    now: '2026-12-01T00:00:00Z',
    meta: { nodes: 0, pages_total: 0, docs_cap: 1000 },
    departments,
    agents: Array.from({ length: agents }, (_, j) => ({ id: `a${j}`, name: `A${j}`, department_id: 'd0', lead: j === 0, state: 'idle' as const, seed: j, hired_at: '' })),
    skills: Array.from({ length: skillsPer }, (_, k) => ({
      id: `s${k}`,
      name: `Skill ${k}`,
      department_id: 'd0',
      agent_id: `a${k % agents}`,
      group: `Role ${k % agents}`,
      state: 'idle' as const,
      runs: 0,
      last_run_at: '',
    })),
    documents: [],
  };
}

describe('layoutTree (§5.2)', () => {
  for (const [W, H] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    for (const n of [8, 11, 24]) {
      it(`${n} skills at ${W}x${H}: root bottom centre, sibling gap >= 48 px, every hop within 45 degrees`, () => {
        const T = layoutTree(buildModel(fx(n), C), 0, W, H);
        // Root 0.10 stageH above the bottom edge, centred.
        expect(T.root.x).toBe(0);
        expect(T.root.y).toBeCloseTo(H / 2 - 0.1 * H, 6);
        const sk = [...T.skills].sort((a, b) => a.angle - b.angle);
        for (let i = 1; i < sk.length; i++) expect(Math.hypot(sk[i].x - sk[i - 1].x, sk[i].y - sk[i - 1].y)).toBeGreaterThanOrEqual(48);
        // A hop's direction stays within 45 degrees of straight out from the root.
        const hop = (a: { x: number; y: number }, b: { x: number; y: number }) => {
          const outward = Math.atan2(b.x - T.root.x, -(b.y - T.root.y));
          const dir = Math.atan2(b.x - a.x, -(b.y - a.y));
          return Math.abs(((dir - outward + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
        };
        for (const g of T.groups) expect(hop(T.agents[g.parent], g), `group ${g.name}`).toBeLessThanOrEqual(45);
        for (const s of T.skills) expect(hop(T.groups[s.group], s), `skill ${s.skill.id}`).toBeLessThanOrEqual(45);
      });
    }
  }

  it('is deterministic by id', () => {
    const m = buildModel(fx(24), C);
    expect(JSON.stringify(layoutTree(m, 0, 1440, 900))).toBe(JSON.stringify(layoutTree(m, 0, 1440, 900)));
  });
});
