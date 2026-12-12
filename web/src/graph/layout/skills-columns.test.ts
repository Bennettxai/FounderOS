import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { skillsHierarchy } from './skills-group';
import { skillsColumns } from './skills-columns';
import { pickLayout } from './skills-radial';

const fixture = (n: number): GraphPayload => JSON.parse(readFileSync(join(__dirname, `../../../tests/fixtures/skills/skills-tree-${n}.json`), 'utf8')).payload;
const CARD = { w: 1144, h: 540 };

describe('skills-columns (W07-02)', () => {
  const p = fixture(400);
  const h = skillsHierarchy(p, 'domain');

  it('400 skills, one domain holding 300: every dot inside the card, leaf pitch at least 10 px', () => {
    expect(h.seats[0].count).toBe(300);
    for (const size of [CARD, { w: 390, h: 360 }, { w: 1280 - 296, h: 540 }]) {
      const l = skillsColumns(h, size);
      const leaves = l.nodes.filter((x) => x.kind === 'leaf');
      expect(leaves.length).toBe(400);
      for (const x of l.nodes) {
        if (x.hidden) continue;
        expect(x.x - x.r).toBeGreaterThanOrEqual(0);
        expect(x.x + x.r).toBeLessThanOrEqual(size.w);
        expect(x.y - x.r).toBeGreaterThanOrEqual(0);
        expect(x.y + x.r).toBeLessThanOrEqual(size.h);
      }
      // Pitch: neighbours in one row or column are at least 10 px apart, and never closer than 2r + 3.
      const shown = leaves.filter((x) => !x.hidden);
      let min = Infinity;
      for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) min = Math.min(min, Math.hypot(shown[i].x - shown[j].x, shown[i].y - shown[j].y));
      expect(min).toBeGreaterThanOrEqual(10 - 0.02);
      expect(min).toBeGreaterThanOrEqual(2 * Math.max(...shown.map((x) => x.r)) + 3 - 0.02);
      // What a column can't show is counted in its "+N more".
      const hidden = leaves.filter((x) => x.hidden).length;
      expect(l.more.reduce((t, m) => t + m.n, 0)).toBe(hidden);
    }
  });

  it('deterministic', () => {
    const a = skillsColumns(h, CARD);
    const b = skillsColumns(skillsHierarchy({ ...p, nodes: [...p.nodes].reverse(), edges: [...p.edges].reverse() }, 'domain'), CARD);
    expect(b.nodes.map((x) => [x.id, x.x, x.y])).toEqual(a.nodes.map((x) => [x.id, x.x, x.y]));
  });

  it('more than 10 domains form two bands', () => {
    const many = { ...h, seats: [...h.seats, ...h.seats.slice(1, 4).map((s) => ({ ...s, id: `${s.id}-b`, name: `${s.name} B` }))] };
    const l = skillsColumns(many, CARD);
    const ys = new Set(l.columns.map((c) => c.y));
    expect(ys.size).toBe(2);
    for (const c of l.columns) expect(c.h).toBeCloseTo(246, 0);
  });

  it('lays out 400 skills in at most 3 ms in Node (median of 20)', () => {
    skillsColumns(h, CARD);
    const t: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      skillsColumns(h, CARD);
      t.push(performance.now() - t0);
    }
    t.sort((a, b) => a - b);
    expect(t[10]).toBeLessThanOrEqual(3);
  });

  it('auto: 200 skills gives radial and 201 columns; a pinned choice wins; phones are columns', () => {
    expect(pickLayout('auto', 200, 1144)).toBe('radial');
    expect(pickLayout('auto', 201, 1144)).toBe('columns');
    expect(pickLayout('radial', 400, 1144)).toBe('radial');
    expect(pickLayout('columns', 10, 1144)).toBe('columns');
    expect(pickLayout('radial', 10, 390)).toBe('columns');
  });
});
