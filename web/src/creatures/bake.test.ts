// B-47 (spec/v3/workstreams/B-brain.md §6.9): the atlas plan and bake input.
// Same input, same hash; 1,000 agents fit one 4096 px texture; frame 0 of
// every state is its still pose. (creature-bake.gl.spec.ts times the GPU
// bake: all looks x 8 states x 4 frames at 64 px in at most 120 ms.)
import { describe, expect, it } from 'vitest';
import { CREATURE_FLOATS } from './glsl';
import { atlasCapacity, bakeHash, bakePasses, cellGeometry, CELLS_PER_LOOK, FRAMES, frameRecipes, looksFor, MAX_TEXTURE, planAtlas } from './bake';
import { creatureSeed, familyForDepartment } from './defaults';
import type { CreatureInks } from './gl';
import { creatureColours, familyToken, HUE_FAMILIES, lookKey, type HueFamily, type Rgb } from './palette';
import { AGENT_STATES, stateCode } from './rig';
import { colour } from './test-tokens';

const inks: CreatureInks = { ground: [0, 0, 0, 1], ink24: [1, 1, 1, 0.24], ink56: [1, 1, 1, 0.56], ink100: [1, 1, 1, 1], signal: [1, 0.6, 0.3, 1], alert: [1, 0.5, 0.5, 1], dept: [] };
const anchor = (f: HueFamily, seed: number): Rgb => {
  const c = colour(familyToken(f, seed));
  return [c[0], c[1], c[2]];
};
const item = (family: HueFamily, seed: number, swatch: number | null) => ({ family, seed, swatch, colours: creatureColours(family, anchor(family, seed), seed, swatch) });

/** 1,000 agents: 8 departments, built-ins, the Conductor, and a third with a picked swatch. */
function thousand() {
  const out = [item('conductor', 1, null)];
  for (let i = 0; i < 999; i++) {
    const seed = creatureSeed(`agent-${i}`);
    const fam = i % 50 === 0 ? 'builtin' : familyForDepartment(i % 8);
    out.push(item(fam, seed, i % 3 === 0 ? i % 6 : null));
  }
  return out;
}

/** Every look there can be: 8 departments x (8 variants + 6 swatches), built-ins, the Conductor. */
function everyLook() {
  const out = [item('conductor', 0, null)];
  for (const f of HUE_FAMILIES.filter((x) => x !== 'conductor'))
    for (let seed = 0; seed < 8; seed++) for (const sw of [null, 0, 1, 2, 3, 4, 5]) out.push(item(f, seed, sw));
  return out;
}

describe('the atlas bake (B-47)', () => {
  it('same input, same plan, same instances, same hash', () => {
    const a = looksFor(thousand());
    const b = looksFor(thousand().reverse());
    const pa = planAtlas(a.map((l) => l.key), 64);
    const pb = planAtlas(b.map((l) => l.key), 64);
    expect(pb).toEqual(pa);
    const ha = bakeHash(pa, bakePasses(pa, a), inks);
    expect(bakeHash(pb, bakePasses(pb, b), inks)).toBe(ha);
    // A different ink changes it.
    expect(bakeHash(pa, bakePasses(pa, a), { ...inks, ground: [0.1, 0, 0, 1] })).not.toBe(ha);
  });

  it('1,000 agents fit one 4096 px texture at 64 px, and so does every possible look', () => {
    const plan = planAtlas(looksFor(thousand()).map((l) => l.key), 64);
    expect(plan.width).toBeLessThanOrEqual(MAX_TEXTURE);
    expect(plan.height).toBeLessThanOrEqual(MAX_TEXTURE);
    const all = looksFor(everyLook());
    expect(all.length).toBeGreaterThan(100);
    const full = planAtlas(all.map((l) => l.key), 64);
    expect(full.height).toBeLessThanOrEqual(MAX_TEXTURE);
    expect(atlasCapacity(64)).toBeGreaterThanOrEqual(128);
  });

  it('cells never overlap and a state never wraps a row', () => {
    const plan = planAtlas(looksFor(everyLook()).map((l) => l.key), 64);
    const seen = new Set<string>();
    for (const k of plan.looks)
      for (const s of AGENT_STATES) {
        const c = plan.cells[k][s];
        expect(c.frames).toBe(FRAMES[s]);
        expect(c.x + c.frames * 64).toBeLessThanOrEqual(MAX_TEXTURE);
        for (let i = 0; i < c.frames; i++) {
          const key = `${c.x + i * 64},${c.y}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        }
      }
    expect(seen.size).toBe(plan.looks.length * CELLS_PER_LOOK);
  });

  it('4 frames for every state that moves; error and disabled hold their still pose', () => {
    for (const s of AGENT_STATES) expect(frameRecipes(s).length).toBe(s === 'error' || s === 'disabled' ? 1 : 4);
  });

  it('frame 0 of every state is its still pose', () => {
    for (const s of AGENT_STATES) {
      const f0 = frameRecipes(s)[0];
      expect(f0).toEqual({ pass: 'calm', calm: true, time: 0 });
    }
    const looks = looksFor([item('dept-3', 5, null)]);
    const plan = planAtlas(looks.map((l) => l.key), 64);
    const calm = bakePasses(plan, looks).find((p) => p.name === 'calm')!;
    expect(calm.calm).toBe(true);
    const { r } = cellGeometry(64);
    const n = calm.data.length / CREATURE_FLOATS;
    // Each state's frame 0 is in the calm pass at the cell's own radius.
    for (const s of AGENT_STATES) {
      const cell = plan.cells[lookKey('dept-3', 5, null)][s];
      let found = false;
      for (let i = 0; i < n; i++) {
        const o = i * CREATURE_FLOATS;
        if (calm.data[o + 12] === stateCode(s) && Math.abs(calm.data[o] - (cell.x + 32)) < 1e-3) {
          expect(calm.data[o + 2]).toBeCloseTo(r, 4);
          found = true;
        }
      }
      expect(found, s).toBe(true);
    }
  });

  it('the body in a cell never depends on state', () => {
    const looks = looksFor([item('dept-1', 2, 3)]);
    const plan = planAtlas(looks.map((l) => l.key), 64);
    const bodies = new Set<string>();
    for (const p of bakePasses(plan, looks)) for (let o = 0; o < p.data.length; o += CREATURE_FLOATS) bodies.add([p.data[o + 4], p.data[o + 5], p.data[o + 6]].join());
    expect(bodies.size).toBe(1);
  });

  it('keys cells by look, not by agent', () => {
    expect(looksFor(thousand()).length).toBeLessThan(150);
  });
});
