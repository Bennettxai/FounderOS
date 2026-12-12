// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { brainRadial, sameAboutCentre } from './brain-radial';

const payload = JSON.parse(readFileSync(fileURLToPath(new URL('../../../tests/fixtures/graph/brain-530.json', import.meta.url)), 'utf8')) as GraphPayload;

describe('sameAboutCentre (W06-04: a resize that only moves the centre never rebuilds the scene)', () => {
  it('a width change while the height sets R draws the same about the new centre', () => {
    const wide = brainRadial(payload, { w: 1168, h: 760 });
    for (const w of [1100, 948, 792]) expect(sameAboutCentre(wide, brainRadial(payload, { w, h: 760 })), `width ${w}`).toBe(true);
  });
  it('a change that moves R (the height, or a width below the height) is a rebuild', () => {
    const wide = brainRadial(payload, { w: 1168, h: 760 });
    expect(sameAboutCentre(wide, brainRadial(payload, { w: 1168, h: 700 }))).toBe(false);
    expect(sameAboutCentre(wide, brainRadial(payload, { w: 740, h: 760 }))).toBe(false);
  });
});
