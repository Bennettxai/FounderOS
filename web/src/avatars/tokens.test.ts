import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * W05-02: the avatars draw with kit tokens only. Scans web/src/avatars/**
 * (tests excluded): no hex, rgb or hsl literals, no images, no fonts.
 */
const dir = resolve(__dirname, '.');
function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(dir).filter((f) => /\.(tsx?|css|json)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('vectors.json'));

describe('avatar tokens', () => {
  it('scans the whole folder', () => {
    expect(files.some((f) => f.endsWith('avatars.css'))).toBe(true);
    expect(files.some((f) => f.endsWith('rig.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('characters.tsx'))).toBe(true);
  });

  it.each(files.map((f) => [f.slice(dir.length)] as const))('%s has no colour literals, images or fonts', (rel) => {
    const src = readFileSync(join(dir, rel), 'utf8');
    expect(src.match(/(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g), 'hex').toBeNull();
    expect(src.match(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g), 'colour function').toBeNull();
    expect(src.match(/<image\b|<img\b|\.(?:png|jpe?g|gif|webp|avif)\b/gi), 'image').toBeNull();
    expect(src.match(/\burl\(/g), 'image').toBeNull();
    expect(src.match(/@font-face|font-family|<text\b|fontFamily/g), 'font').toBeNull();
    // Named colours as paint values are literals too.
    expect(src.match(/(?:fill|stroke|color|background)\s*[:=]\s*["']?(?:white|black|red|green|blue|gray|grey|transparent)\b/gi), 'named colour').toBeNull();
  });

  it('paints only with kit tokens', () => {
    const css = readFileSync(join(dir, 'avatars.css'), 'utf8');
    for (const m of css.matchAll(/(?:fill|stroke|filter|--av-[\w-]+)\s*:\s*([^;]+);/g)) {
      const value = m[1]!.trim();
      if (/^(?:none|grayscale\(1\)|0|\d+(\.\d+)?)$/.test(value)) continue;
      for (const v of value.matchAll(/var\((--[\w-]+)/g)) expect(v[1], value).toMatch(/^--(?:g-|gl-|av-)/);
      expect(value, value).toMatch(/var\(--/);
    }
  });
});
