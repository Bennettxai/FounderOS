import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '../fixtures/skills');
const load = (n: number) => JSON.parse(readFileSync(join(dir, `skills-tree-${n}.json`), 'utf8'));

describe('skills fixtures (W07-04)', () => {
  it('exact counts: 79 skills in the capture\'s 9 domains, 200, and 400 with one domain holding 300', () => {
    const f79 = load(79);
    const slugs = (f: { payload: { nodes: { kind: string; data: { slug?: string } }[] } }) => new Set(f.payload.nodes.filter((n) => n.kind === 'skill').map((n) => n.data.slug));
    expect(slugs(f79).size).toBe(79);
    expect(f79.payload.meta.domains.map((d: { name: string; count: number }) => [d.name, d.count])).toEqual([
      ['Content', 26],
      ['Engineering', 11],
      ['Operating system', 10],
      ['Client work', 7],
      ['Revenue', 7],
      ['General', 6],
      ['Finance', 5],
      ['Design', 4],
      ['Voice', 3],
    ]);
    expect(slugs(load(200)).size).toBe(200);
    const f400 = load(400);
    expect(slugs(f400).size).toBe(400);
    expect(f400.payload.meta.domains[0]).toMatchObject({ name: 'Content', count: 300 });
  });

  it('appeared_at spreads over 18 months', () => {
    for (const n of [79, 200, 400]) {
      const items = load(n).timeline.items as { appeared_at: string }[];
      const t = items.map((i) => Date.parse(i.appeared_at));
      const months = (Math.max(...t) - Math.min(...t)) / (30.4375 * 86400000);
      expect(months).toBeGreaterThan(15);
      expect(months).toBeLessThanOrEqual(18.01);
    }
  });

  it('byte-identical on a second run', () => {
    const before = [79, 200, 400].map((n) => readFileSync(join(dir, `skills-tree-${n}.json`), 'utf8'));
    execFileSync(process.execPath, [join(dir, 'make-skills-fixtures.mjs'), '--check']);
    execFileSync(process.execPath, [join(dir, 'make-skills-fixtures.mjs'), '--check']);
    const after = [79, 200, 400].map((n) => readFileSync(join(dir, `skills-tree-${n}.json`), 'utf8'));
    expect(after).toEqual(before);
  });
});
