// B-44 (spec/v3/workstreams/B-brain.md §6.7): eye against body at least 3:1
// for every family, variant and swatch under every accent; ring against the
// Instrument ground at least 3:1 for every ring ink but ink-24, which the
// look-dev sheet keeps at about 1.9:1 for idle, asleep and disabled and
// asks Brody about (APPROVALS.md decision 3, BLOCKERS).
import { describe, expect, it } from 'vitest';
import { contrast, creatureColours, familyToken, HUE_FAMILIES, srgbToLinear, SWATCHES, VARIANTS, type Rgb } from './palette';
import { AGENT_STATES, RIG } from './rig';
import { ACCENTS, colour, over } from './test-tokens';

const rgb = (c: readonly number[]): Rgb => [c[0], c[1], c[2]];
const INK_TOKEN: Record<string, string> = { ink24: '--in-ink-24', ink56: '--in-ink-56', ink100: '--in-ink-100', signal: '--in-signal', alert: '--in-alert' };

describe('contrast (B-44)', () => {
  it.each(ACCENTS)('eye (the ground ink) against every body is at least 3:1 under %s', (accent) => {
    const eye = srgbToLinear(rgb(colour('--in-ground', accent)));
    let worst = Infinity;
    for (const f of HUE_FAMILIES) {
      for (let seed = 0; seed < 8; seed++) {
        for (const sw of [null, ...SWATCHES.map((_, i) => i)]) {
          const a = rgb(colour(familyToken(f, seed), accent));
          const body = creatureColours(f, a, seed, sw).body;
          worst = Math.min(worst, contrast(eye, body));
        }
      }
    }
    expect(worst).toBeGreaterThanOrEqual(3);
  });

  it('every ring ink but ink-24 is at least 3:1 on the Instrument ground', () => {
    const ground = colour('--in-ground');
    const ratios: Record<string, number> = {};
    for (const [k, tok] of Object.entries(INK_TOKEN)) ratios[k] = contrast(srgbToLinear(over(colour(tok), ground)), srgbToLinear(rgb(ground)));
    for (const k of ['ink100', 'signal', 'alert']) expect(ratios[k], k).toBeGreaterThanOrEqual(3);
    // The known exception, pending Brody (APPROVALS.md decision 3): ink-24 rings measure under 3:1.
    expect(ratios.ink24).toBeLessThan(3);
    expect(ratios.ink24).toBeGreaterThan(1.5);
  });

  it('the ink-24 exception is exactly idle, asleep and disabled', () => {
    expect(AGENT_STATES.filter((s) => RIG[s].ring.ink === 'ink24')).toEqual(['idle', 'asleep', 'disabled']);
  });

  it('every variant body is light enough for the dark eye on every family', () => {
    expect(VARIANTS.every((v) => v.L >= 0.74)).toBe(true);
  });
});
