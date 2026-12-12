// B-26 (spec/v3/workstreams/B-brain.md §7.1): one curve. instrument/ and creatures/ reference no easing
// token but --ease-instrument, and every cubic-bezier is (.2,.7,.2,1).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { easeInstrument } from './ease';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOTS = [HERE, path.resolve(HERE, '../creatures')];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx|css)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

describe('one curve', () => {
  const all = ROOTS.flatMap(files);
  it('no other easing token', () => {
    for (const f of all) {
      const code = readFileSync(f, 'utf8');
      const tokens = [...code.matchAll(/--ease-[a-z-]+/g)].map((m) => m[0]).filter((t) => t !== '--ease-instrument');
      expect(tokens, f).toEqual([]);
    }
  });
  it('every cubic-bezier is the one curve; no springs', () => {
    for (const f of all) {
      const code = readFileSync(f, 'utf8');
      for (const m of code.matchAll(/cubic-bezier\(([^)]*)\)/g)) expect(m[1].replace(/\s/g, '').replace(/0\./g, '.'), f).toBe('.2,.7,.2,1');
      expect(/\bspring\b|\bbounce\b|overshoot\(/i.test(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), f).toBe(false);
    }
  });
  it('the curve never overshoots', () => {
    let last = 0;
    for (let x = 0; x <= 1.0001; x += 0.001) {
      const y = easeInstrument(x);
      expect(y).toBeGreaterThanOrEqual(last - 1e-9);
      expect(y).toBeLessThanOrEqual(1);
      last = y;
    }
  });
});
