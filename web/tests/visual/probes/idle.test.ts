import { describe, expect, it } from 'vitest';
import { damageCovered, idleVerdict } from './idle';
import type { TraceSummary } from './trace';

const VP = { width: 1400, height: 900 };
// The Brain at 1400 x 900: the sidebar, the top bar, and the stage under the top bar.
const SIDEBAR = { x: 0, y: 0, width: 232, height: 900 };
const TOPBAR = { x: 232, y: 0, width: 1168, height: 56 };
const STAGE = { x: 232, y: 56, width: 1168, height: 844 };
const trace = (...damage: { x: number; y: number; width: number; height: number }[]) => ({ drawn: damage.length, damage }) as unknown as TraceSummary;
const frames = (n: number, d: { x: number; y: number; width: number; height: number }) => Array.from({ length: n }, () => d);

describe('the idle verdict with a named stage and its frosted chrome (CR12, CR24)', () => {
  it('the stage drawing inside its box passes', () => {
    expect(idleVerdict(trace(...frames(120, { x: 232, y: 56, width: 1168, height: 760 })), [], STAGE, 1, VP).fail).toBe(false);
  });

  it('the re-blur of the top bar and the sidebar beside the stage passes (whole-viewport damage they cover)', () => {
    const v = idleVerdict(trace(...frames(120, { x: 0, y: 0, width: 1400, height: 900 })), [], STAGE, 1, VP, [SIDEBAR, TOPBAR]);
    expect(v).toMatchObject({ fail: false, drawn: 0, full: 0 });
  });

  it('without the chrome in the allowance, the same damage fails', () => {
    expect(idleVerdict(trace(...frames(120, { x: 0, y: 0, width: 1400, height: 900 })), [], STAGE, 1, VP).fail).toBe(true);
  });

  it('a plant animating outside the union still fails, beside a named stage', () => {
    // After L-W03-1 the sidebar has no frost, so only the top bar joins the stage: a dot pulsing in the sidebar is outside.
    const plant = { x: 20, y: 400, width: 40, height: 40 };
    const v = idleVerdict(trace(...frames(60, { x: 232, y: 56, width: 1168, height: 760 }), ...frames(60, plant)), [], STAGE, 1, VP, [TOPBAR]);
    expect(v.fail).toBe(true);
    expect(v.drawn).toBe(60);
    // and the stage's damage grown into the sidebar's reach is not covered either
    expect(idleVerdict(trace(...frames(10, { x: 0, y: 0, width: 1400, height: 900 })), [], STAGE, 1, VP, [TOPBAR])).toMatchObject({ fail: true, full: 10 });
  });

  it('a plant on a route without a stage fails even where chrome would be', () => {
    const v = idleVerdict(trace(...frames(10, { x: 232, y: 0, width: 1168, height: 56 })), [], null, 1, VP, [TOPBAR]);
    expect(v.fail).toBe(true);
  });

  it('a damage rect spanning a gap the boxes leave is not covered', () => {
    // the stage and a chrome box with 100 px between them: their bounding box is not their union
    expect(damageCovered({ x: 0, y: 0, width: 1400, height: 900 }, [{ x: 0, y: 0, width: 132, height: 900 }, STAGE, TOPBAR])).toBe(false);
    expect(damageCovered({ x: 0, y: 0, width: 1400, height: 900 }, [SIDEBAR, STAGE, TOPBAR])).toBe(true);
  });
});
