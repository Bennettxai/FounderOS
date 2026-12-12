// B-44 (spec/v3/workstreams/B-brain.md §6.7, Q-B-15): OKLCH families, seed
// variants, the 6 swatches, the Conductor's pearl, and a body that never
// depends on state.
import { describe, expect, it } from 'vitest';
import { AGENT_STATES } from './rig';
import { BODY, BUILTIN_TOKENS, bodyCss, bodyPoint, conductorColours, creatureColours, familyToken, HUE_FAMILIES, linearToOklch, lookKey, PEARL, SWATCHES, VARIANTS, type HueFamily, type Rgb } from './palette';
import { colour } from './test-tokens';

const anchor = (family: HueFamily, seed = 0): Rgb => {
  const c = colour(familyToken(family, seed));
  return [c[0], c[1], c[2]];
};
const DEPTS = HUE_FAMILIES.filter((f) => f.startsWith('dept-'));

describe('palette (B-44)', () => {
  it('families map to the Instrument family tokens, built-ins to the kit, never pink', () => {
    expect(DEPTS.map((f) => familyToken(f, 0))).toEqual(['--in-dept-1', '--in-dept-2', '--in-dept-3', '--in-dept-4', '--in-dept-5', '--in-dept-6', '--in-dept-7', '--in-dept-8']);
    expect(BUILTIN_TOKENS).not.toContain('--g-cat-9');
    for (let s = 0; s < 8; s++) expect(BUILTIN_TOKENS).toContain(familyToken('builtin', s));
  });

  it('every variant and swatch sits in the §6.7 box: L 0.74 to 0.82, C 0.10 to 0.15, hue +/-10', () => {
    expect(VARIANTS.length).toBe(8);
    expect(SWATCHES.length).toBe(6);
    for (const p of [...VARIANTS, ...SWATCHES]) {
      expect(p.L).toBeGreaterThanOrEqual(0.74);
      expect(p.L).toBeLessThanOrEqual(0.82);
      expect(p.C).toBeGreaterThanOrEqual(0.1);
      expect(p.C).toBeLessThanOrEqual(0.15);
      expect(Math.abs(p.dh)).toBeLessThanOrEqual(10);
    }
    expect(new Set(VARIANTS.map((p) => JSON.stringify(p))).size).toBe(8);
    expect(new Set(SWATCHES.map((p) => JSON.stringify(p))).size).toBe(6);
  });

  it('a swatch wins over the seed; no swatch picks the seed variant', () => {
    expect(bodyPoint(3, 2)).toBe(SWATCHES[2]);
    expect(bodyPoint(3, null)).toBe(VARIANTS[3]);
    expect(bodyPoint(11, undefined)).toBe(VARIANTS[3]);
    expect(bodyPoint(3, 9)).toBe(VARIANTS[3]);
    expect(lookKey('dept-2', 3, null)).toBe('--in-dept-2:v3');
    expect(lookKey('dept-2', 3, 4)).toBe('--in-dept-2:s4');
    expect(lookKey('conductor', 3, 4)).toBe('conductor');
  });

  it.each(DEPTS)('%s: the body keeps the family hue (+/-10) and never drops below L 0.60', (f) => {
    const a = linearToOklch(srgbLin(anchor(f)));
    for (let seed = 0; seed < 8; seed++) {
      for (const sw of [null, 0, 1, 2, 3, 4, 5]) {
        const c = creatureColours(f, anchor(f), seed, sw);
        expect(c.oklch.L).toBeGreaterThanOrEqual(BODY.minL);
        const d = Math.abs(((c.oklch.h - a.h + 540) % 360) - 180);
        expect(d).toBeLessThanOrEqual(10.0001);
        // The drawn colour stays light after gamut mapping.
        expect(linearToOklch(c.body).L).toBeGreaterThan(0.6);
      }
    }
  });

  it('siblings are not twins: the 8 variants of a family give 8 different bodies', () => {
    const bodies = new Set(Array.from({ length: 8 }, (_, s) => creatureColours('dept-3', anchor('dept-3'), s, null).body.map((v) => v.toFixed(4)).join()));
    expect(bodies.size).toBe(8);
  });

  it('the body has no state input: one body for all 8 states', () => {
    // creatureColours takes (family, anchor, seed, swatch) and nothing else.
    expect(creatureColours.length).toBe(4);
    const bodies = new Set(AGENT_STATES.map(() => JSON.stringify(creatureColours('dept-5', anchor('dept-5'), 17, null).body)));
    expect(bodies.size).toBe(1);
  });

  it('the Conductor is pearl: L 0.93, C 0.015, whatever its seed or swatch', () => {
    const ink = anchor('conductor');
    const c = creatureColours('conductor', ink, 9, 3);
    expect(c.oklch.L).toBe(PEARL.L);
    expect(c.oklch.C).toBe(PEARL.C);
    expect(c).toEqual(conductorColours(ink));
  });

  it('the CSS body is derived from the token, never a raw value', () => {
    expect(bodyCss('dept-4', 2, null)).toBe(`oklch(from var(--in-dept-4) ${VARIANTS[2].L.toFixed(3)} ${VARIANTS[2].C} calc(h + ${VARIANTS[2].dh}))`);
    expect(bodyCss('conductor', 0, null)).toMatch(/^oklch\(from var\(--in-ink-100\) 0\.930 0\.015 h\)$/);
  });
});

function srgbLin(c: Rgb): Rgb {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return [f(c[0]), f(c[1]), f(c[2])];
}
