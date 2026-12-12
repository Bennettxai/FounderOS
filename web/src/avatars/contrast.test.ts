import { describe, expect, it } from 'vitest';
import { PALETTES } from './catalog';
import { TOKENS } from './test-tokens';

/**
 * W05-07: features read at 3:1 or more against what they sit on, in both
 * modes, for every palette. Features are the kit's inverse ink; they sit on
 * the body (eyes, mouth) or on the light tone (Juno's eye discs, Tock's
 * dial, Kit's muzzle), and on Bolt and Nova the face is drawn in the light
 * tone on a feature-coloured visor. avatars.css mixes in sRGB, as here.
 */
type RGB = [number, number, number];
const hex = (h: string): RGB => {
  const m = /^#([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) throw new Error(`not a 6-digit hex token: ${h}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (a: RGB, b: RGB, wa: number): RGB => a.map((v, i) => v * wa + b[i]! * (1 - wa)) as RGB;
const lum = (c: RGB) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe('avatar feature contrast', () => {
  for (const mode of ['dark', 'light'] as const) {
    const t = TOKENS[mode];
    for (const p of PALETTES) {
      it(`${p.name} (${p.key}) in ${mode}`, () => {
        const body = hex(t[p.token]!);
        const feature = hex(t['--g-ink-inverse']!);
        const light = mix(body, hex(t['--g-ink']!), 0.62);
        expect(ratio(feature, body), 'feature on body').toBeGreaterThanOrEqual(3);
        expect(ratio(feature, light), 'feature on light, and light on a visor').toBeGreaterThanOrEqual(3);
      });
    }
  }
});
