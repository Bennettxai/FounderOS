import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { leavesOf, skillsHierarchy } from './skills-group';
import { focusTreePose, leafRadius, PAD, skillsRadial } from './skills-radial';

const fixture = (n: number): GraphPayload => JSON.parse(readFileSync(join(__dirname, `../../../tests/fixtures/skills/skills-tree-${n}.json`), 'utf8')).payload;
const CARD = { w: 1144, h: 540 };
const SIZES = [CARD, { w: 1056, h: 540 }, { w: 896, h: 540 }];

function shuffled<T>(a: T[], seed: number): T[] {
  const out = [...a];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe('skills-radial (W07-01)', () => {
  for (const n of [79, 200, 400]) {
    const p = fixture(n);
    const h = skillsHierarchy(p, 'domain');
    const l = skillsRadial(h, CARD);

    it(`${n}: every skill appears exactly once`, () => {
      const leaves = l.nodes.filter((x) => x.kind === 'leaf');
      expect(leaves.length).toBe(n);
      expect(new Set(leaves.map((x) => x.id)).size).toBe(n);
      const slugs = new Set(p.nodes.filter((x) => x.kind === 'skill').map((x) => String(x.data.slug)));
      expect(new Set(leavesOf(h).map((x) => x.slug))).toEqual(slugs);
      // 1 + D + G + S instances.
      const G = h.seats.reduce((t, s) => t + s.groups.length, 0);
      expect(l.nodes.length).toBe(1 + h.seats.length + G + n);
    });

    it(`${n}: domains by count then name, the first at -PI/2`, () => {
      const counts = h.seats.map((s) => s.count);
      for (let i = 1; i < counts.length; i++) {
        expect(counts[i - 1] > counts[i] || (counts[i - 1] === counts[i] && h.seats[i - 1].name.localeCompare(h.seats[i].name, 'en') < 0)).toBe(true);
      }
      const first = l.nodes[l.index.get(h.seats[0].id)!];
      expect(first.out).toBeCloseTo(-Math.PI / 2, 9);
      const core = l.nodes[0];
      // Straight above the core (the fit is uniform, so the angle survives).
      expect(Math.abs(first.x - core.x)).toBeLessThan(0.02);
      expect(first.y).toBeLessThan(core.y);
    });

    it(`${n}: group fans within min(2.2, 0.46 G)`, () => {
      h.seats.forEach((s, i) => {
        const seat = l.nodes[l.index.get(s.id)!];
        const outs = s.groups.map((g) => l.nodes[l.index.get(g.id)!].out - seat.out);
        const spread = outs.length ? Math.max(...outs) - Math.min(...outs) : 0;
        expect(spread).toBeLessThanOrEqual(Math.min(2.2, 0.46 * s.groups.length) + 1e-9);
        void i;
      });
    });

    it(`${n}: deterministic for shuffled input (2 decimals)`, () => {
      const p2 = { ...p, nodes: shuffled(p.nodes, n), edges: shuffled(p.edges, n + 1) };
      const l2 = skillsRadial(skillsHierarchy(p2, 'domain'), CARD);
      expect(l2.nodes.map((x) => [x.id, x.x.toFixed(2), x.y.toFixed(2)])).toEqual(l.nodes.map((x) => [x.id, x.x.toFixed(2), x.y.toFixed(2)]));
    });

    for (const size of SIZES) {
      it(`${n} at ${size.w}x${size.h}: no leaf overlap (>= 2r + 3 px) and the tree inside the card with 24 px padding`, () => {
        const lay = skillsRadial(h, size);
        const leaves = lay.nodes.filter((x) => x.kind === 'leaf');
        const r = leafRadius(lay.k);
        expect(r).toBeGreaterThanOrEqual(2.5);
        let min = Infinity;
        for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) min = Math.min(min, Math.hypot(leaves[i].x - leaves[j].x, leaves[i].y - leaves[j].y));
        expect(min).toBeGreaterThanOrEqual(2 * r + 3 - 0.02);
        for (const x of lay.nodes) {
          expect(x.x - x.r).toBeGreaterThanOrEqual(PAD - 0.02);
          expect(x.x + x.r).toBeLessThanOrEqual(size.w - PAD + 0.02);
          expect(x.y - x.r).toBeGreaterThanOrEqual(PAD - 0.02);
          expect(x.y + x.r).toBeLessThanOrEqual(size.h - PAD + 0.02);
        }
      });
    }
  }

  it('400 skills lay out in at most 4 ms in Node (median of 20)', () => {
    const h = skillsHierarchy(fixture(400), 'domain');
    skillsRadial(h, CARD);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      skillsRadial(h, CARD);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[10]).toBeLessThanOrEqual(4);
  });

  it('focus refits the domain and folds the rest toward the core; isolate blooms the group inside the card', () => {
    const l = skillsRadial(skillsHierarchy(fixture(79), 'domain'), CARD);
    const f = focusTreePose(l, 0);
    const iso = focusTreePose(l, 0, 0);
    for (const p of [f, iso]) {
      for (let i = 0; i < l.nodes.length; i++) {
        if (p.a[i] <= 0) continue;
        expect(p.x[i]).toBeGreaterThanOrEqual(PAD - 0.5);
        expect(p.x[i]).toBeLessThanOrEqual(CARD.w - PAD + 0.5);
        expect(p.y[i]).toBeGreaterThanOrEqual(PAD - 0.5);
        expect(p.y[i]).toBeLessThanOrEqual(CARD.h - PAD + 0.5);
      }
    }
    l.nodes.forEach((x, i) => {
      if (x.seat > 0) {
        expect(f.s[i]).toBeCloseTo(0.35);
        expect(f.a[i]).toBeCloseTo(0.25);
      }
    });
  });
});
