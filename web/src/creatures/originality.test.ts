// B-51 (spec/v3/workstreams/B-brain.md §6.8): the originality guardrails in
// code, over every family and seed in vectors.json and every swatch: no body
// below L 0.60, no open eyes outside needs_you, no accessories, eyes are
// strokes, never pink by default, and all three signature traits in every
// drawing (the window highlight, the stroke eyes, the ring).
import { describe, expect, it } from 'vitest';
import vectors from './vectors.json' with { type: 'json' };
import { CREATURE_FS } from './glsl';
import { BODY, creatureColours, familyToken, HUE_FAMILIES, linearToOklch, SWATCHES, type HueFamily, type Rgb } from './palette';
import { AGENT_STATES, EYE, RIG } from './rig';
import { creatureSvgMarkup } from './svg-markup';
import { ACCENTS, colour } from './test-tokens';

// Every seed in the vectors, plus 0..7 so every default variant is covered.
const seeds = [...new Set([...(vectors.cases as { expect: { seed: number } }[]).map((c) => c.expect.seed), 0, 1, 2, 3, 4, 5, 6, 7])];
const anchor = (f: HueFamily, seed: number, accent: (typeof ACCENTS)[number]): Rgb => {
  const c = colour(familyToken(f, seed), accent);
  return [c[0], c[1], c[2]];
};

describe('originality guardrails (B-51)', () => {
  it('no dark bodies: L never below 0.60, for every family, seed, swatch and accent', () => {
    expect(seeds.length).toBeGreaterThanOrEqual(12);
    for (const accent of ACCENTS)
      for (const f of HUE_FAMILIES)
        for (const seed of seeds)
          for (const sw of [null, ...SWATCHES.map((_, i) => i)]) {
            const c = creatureColours(f, anchor(f, seed, accent), seed, sw);
            expect(c.oklch.L).toBeGreaterThanOrEqual(BODY.minL);
            expect(linearToOklch(c.body).L).toBeGreaterThanOrEqual(0.6);
            // The lower ambient is only 0.06 darker: no two-tone hemisphere or visor.
            expect(c.oklch.L - linearToOklch(c.low).L).toBeLessThan(0.08);
          }
  });

  it('never pink by default: no default family body sits in the pink hues on the default accent', () => {
    for (const f of HUE_FAMILIES.filter((x) => x !== 'conductor'))
      for (const seed of seeds) {
        const h = creatureColours(f, anchor(f, seed, 'ice'), seed, null).oklch.h;
        expect(h > 330 || h < 5, `${f} seed ${seed} hue ${h.toFixed(1)}`).toBe(false);
      }
  });

  it('no open eyes outside needs_you', () => {
    for (const s of AGENT_STATES) expect(RIG[s].eyes.open > 0).toBe(s === 'needs_you');
  });

  it('eyes are strokes: wide, thin and light-weight, never bars or tall ovals', () => {
    expect(EYE.halfWidth).toBeGreaterThan(EYE.stroke * 2);
    expect(EYE.dot).toBeLessThan(EYE.halfWidth);
    expect(CREATURE_FS).toContain('float sd = d - stroke;');
    for (const s of AGENT_STATES) {
      const html = creatureSvgMarkup({ ref: { hue_family: 'dept-1', seed: 3, swatch: null }, state: s, size: 64 });
      const eyes = html.match(/<path d="M[^"]*" transform="translate[^"]*"[^>]*>/g) ?? [];
      if (s === 'needs_you') expect(eyes.length).toBe(0);
      else {
        expect(eyes.length).toBe(2);
        for (const e of eyes) expect(e).toMatch(/fill:none;stroke:var\(--in-ground\)/);
      }
    }
  });

  it('no accessories: a creature is a body, eyes, a highlight and a ring, nothing else', () => {
    for (const s of AGENT_STATES)
      for (const f of HUE_FAMILIES) {
        const html = creatureSvgMarkup({ ref: { hue_family: f, seed: 11, swatch: null }, state: s, size: 48 });
        const tags = [...html.matchAll(/<([a-zA-Z]+)[\s>]/g)].map((m) => m[1]);
        expect(new Set(tags)).toEqual(new Set(tags.filter((t) => ['svg', 'defs', 'radialGradient', 'stop', 'circle', 'rect', 'path', 'ellipse'].includes(t))));
        // One body, one highlight.
        expect(tags.filter((t) => t === 'rect').length).toBe(1);
        expect(html.match(/r="1"/g)?.length).toBe(1);
      }
  });

  it('all three signature traits in every state: the window highlight, the stroke eyes, the ring', () => {
    expect(CREATURE_FS).toContain('sdRoundBox');
    expect(CREATURE_FS).toContain('eyeSdf');
    expect(CREATURE_FS).toContain('vec4 ring(');
    for (const s of AGENT_STATES) {
      const html = creatureSvgMarkup({ ref: { hue_family: 'dept-6', seed: 2, swatch: 1 }, state: s, size: 64 });
      expect(html).toMatch(/<rect [^>]*rx="0\.07"/);
      expect(html).toMatch(/<ellipse|<path d="M[^"]*A/);
      expect(html).toMatch(/<path d="M[^"]*L|<circle cx="-?0\.\d+"/);
    }
  });

  it('the body never changes with state, in the shader either', () => {
    // vBody comes from the instance attribute only; no state table touches it.
    expect(CREATURE_FS).not.toMatch(/vBody\s*=|state.*vBody/);
  });
});
