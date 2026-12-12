// B-46 (spec/v3/workstreams/B-brain.md §6.7): the Conductor's department tick
// ring; each tick arc's colour is its own department's token, at its bearing.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { CONDUCTOR_RING, conductorTicks, dialSectors } from './conductor';
import { ConductorRing } from './conductor-ring';
import { HUE_FAMILIES, type HueFamily } from './palette';

const FAMS = HUE_FAMILIES.filter((f) => f.startsWith('dept-')) as HueFamily[];

describe('the Conductor ring (B-46)', () => {
  it('6 ticks per department, each in that department\'s token, inside its own sector', () => {
    const sectors = dialSectors(FAMS);
    const ticks = conductorTicks(sectors);
    expect(ticks.length).toBe(8 * CONDUCTOR_RING.perSector);
    for (const t of ticks) {
      expect(t.token).toBe(`--in-${t.family}`);
      const s = sectors.find((x) => x.family === t.family)!;
      const d = Math.abs(((t.bearing - s.bearing + 540) % 360) - 180);
      expect(d).toBeLessThan(360 / 8 / 2);
    }
  });

  it('slot 0 sits at bearing 180 and the rest follow clockwise', () => {
    expect(dialSectors(FAMS.slice(0, 4)).map((s) => s.bearing)).toEqual([180, 270, 0, 90]);
  });

  it('is static and 2 px, at 1.25r', () => {
    expect(CONDUCTOR_RING).toMatchObject({ radius: 1.25, width: 2 });
    const html = renderToStaticMarkup(createElement(ConductorRing, { sectors: dialSectors(FAMS), size: 160 }));
    expect(html).not.toMatch(/animate|transition/);
    const strokes = [...html.matchAll(/data-tick-family="(dept-\d)"[^>]*style="stroke:var\((--in-dept-\d)\)/g)];
    expect(strokes.length).toBe(48);
    for (const m of strokes) expect(m[2]).toBe(`--in-${m[1]}`);
  });
});
