// B-23 (spec/v3/workstreams/B-brain.md §4.1): no gradients, haze or glow. The Instrument's GLSL has no
// exp() falloff and no gradient helper; only the creature shader (creatures/glsl.ts) shades a sphere.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LINE_FS, LINE_VS, SHAPE_FS, SHAPE_VS } from './gl/shaders';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORBIDDEN = [
  /(?<!Math\.)\bexp2?\s*\(/,
  /\bgradient\b/i,
  /\bglow\b/i,
  /\bbloom\b/i,
  /\bhalo\b/i,
  /createLinearGradient|createRadialGradient|createConicGradient/,
  /\bshadowBlur\b/,
  /backdrop-filter\s*:/,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === 'proto' ? [] : files(p);
    return /\.(ts|tsx|css)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

describe('no glow', () => {
  it('the stroke and shape programs have no falloff or gradient', () => {
    for (const src of [LINE_VS, LINE_FS, SHAPE_VS, SHAPE_FS]) for (const re of FORBIDDEN.slice(0, 5)) expect(re.test(src.replace(/\/\/.*$/gm, ''))).toBe(false);
  });
  it('no Instrument source draws a gradient, a blur or a glow (comments aside)', () => {
    for (const f of files(HERE)) {
      const code = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const re of FORBIDDEN) expect(re.test(code), `${path.relative(HERE, f)}: ${re}`).toBe(false);
    }
  });
});
