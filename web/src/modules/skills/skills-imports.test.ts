import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** W07-19: 2.0's tree is gone. Nothing under modules/skills imports the old simulation or the old ring layout. */
describe('skills imports (W07-19)', () => {
  const root = __dirname;
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f) && !f.endsWith('.test.ts')) files.push(p);
    }
  };
  walk(root);

  it('finds the module', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('no import of graph/engine/sim or graph/layout/skills', () => {
    const bad: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const spec = m[1] ?? m[2];
        if (/graph\/engine\/sim$/.test(spec) || /graph\/layout\/skills$/.test(spec)) bad.push(`${f.slice(root.length + 1)}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('2.0 files are deleted: the SVG canvas and the ring layout', () => {
    expect(() => statSync(join(root, 'tree/canvas.tsx'))).toThrow();
    expect(() => statSync(join(root, '../../graph/layout/skills.ts'))).toThrow();
  });
});
