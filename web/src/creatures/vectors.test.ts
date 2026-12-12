// B-52 (spec/v3/workstreams/B-brain.md §6.7, §12): the web half of the
// creature default rule against the vectors Go checks too
// (TestCreatureDefaultVectors), and the vectors file in sync with its
// generator.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { creatureSeed, familyForAgent, fnv1a32, resolveCreature, swatchFromPalette } from './defaults';
import { bodyPoint, isHueFamily, lookKey, VARIANTS } from './palette';
import vectors from './vectors.json' with { type: 'json' };

type Dept = { slot: number; colour_token: string | null } | null;
type Row = { seed: number; swatch: number | null; migrated_from: string | null } | null;
type Case = { input: { agent_id: string; builtin_key: string | null; department: Dept; row: Row }; expect: { seed: number; swatch: number | null; hue_family: string; source: string; variant: number } };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('creature vectors (B-52)', () => {
  it('FNV-1a 32 over UTF-8 matches', () => {
    for (const v of vectors.fnv) expect(fnv1a32(v.s)).toBe(v.h);
  });

  it.each((vectors.cases as Case[]).map((c) => [c.input.agent_id, c] as const))('%s', (_id, c) => {
    const { input, expect: want } = c;
    const agent = { id: input.agent_id, builtin_key: input.builtin_key, department_slot: input.department?.slot ?? null, department_colour_token: input.department?.colour_token ?? null };
    // The family and the default seed come from the web's own rule.
    expect(familyForAgent(agent)).toBe(want.hue_family);
    if (!input.row) {
      expect(resolveCreature(agent)).toEqual({ hue_family: want.hue_family, seed: want.seed, swatch: null, source: 'default' });
      expect(creatureSeed(input.agent_id)).toBe(want.seed);
    }
    // What the server sends is taken as is, and draws the vector's variant.
    const fromServer = resolveCreature({ ...agent, creature: { hue_family: want.hue_family as never, seed: want.seed, swatch: want.swatch, source: want.source as never } });
    expect(fromServer).toEqual({ hue_family: want.hue_family, seed: want.seed, swatch: want.swatch, source: want.source });
    expect(isHueFamily(fromServer.hue_family)).toBe(true);
    if (want.swatch === null && want.hue_family !== 'conductor') {
      expect(bodyPoint(want.seed, null)).toBe(VARIANTS[want.variant]);
      expect(lookKey(fromServer.hue_family, want.seed, null)).toMatch(new RegExp(`:v${want.variant}$`));
    }
  });

  it('carries 2.1 palettes over as their number mod 6', () => {
    for (const p of vectors.palettes) expect(swatchFromPalette(p.palette)).toBe(p.swatch);
  });

  it('a malformed creature from the server falls back to the rule', () => {
    const r = resolveCreature({ id: 'ABC', creature: { hue_family: 'pink' as never, seed: -4, swatch: 9 } });
    expect(r).toEqual({ hue_family: 'builtin', seed: fnv1a32('abc'), swatch: null, source: 'default' });
  });

  it('vectors.json is what the generator writes', () => {
    execFileSync(process.execPath, [path.join(REPO, 'scripts/fos/creatures/make-vectors.mjs'), '--check'], { stdio: 'pipe' });
  });
});
