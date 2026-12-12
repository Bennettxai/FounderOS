// B-43 (spec/v3/workstreams/B-brain.md §6.5): who a creature looks at, the
// +/-0.45 rad clamp, the 180 ms ease, and at most 16 pointer followers.
import { describe, expect, it } from 'vitest';
import { easeInstrument } from '../instrument/ease';
import { clampGaze, easeGaze, gazeAlongBearing, gazeToward, GAZE_CLAMP, GAZE_MS, pointerFollowers, resolveGaze, VIEWER } from './gaze';

const at = { x: 100, y: 100 };

describe('gaze rules (B-43)', () => {
  it('clamps to +/-0.45 rad on both axes', () => {
    expect(GAZE_CLAMP).toBe(0.45);
    expect(clampGaze([2, -2])).toEqual([0.45, -0.45]);
    expect(gazeToward(at, { x: 10_000, y: -10_000 })).toEqual([0.45, 0.45]);
  });

  it('eases over 180 ms on the one curve', () => {
    expect(GAZE_MS).toBe(180);
    expect(easeGaze([0, 0], [0.4, -0.2], 1000, 1000)).toEqual([0, 0]);
    const mid = easeGaze([0, 0], [0.4, 0], 1000, 1090);
    expect(mid[0]).toBeCloseTo(0.4 * easeInstrument(0.5), 9);
    expect(easeGaze([0, 0], [0.4, -0.2], 1000, 1180)).toEqual([0.4, -0.2]);
  });

  it('defaults outward along the sector bearing, 0.1 rad up', () => {
    const g = resolveGaze({ at, bearing: 90 });
    expect(g.reason).toBe('bearing');
    expect(g.gaze[0]).toBeCloseTo(0.45, 6);
    expect(g.gaze[1]).toBeCloseTo(0.1, 6);
    expect(gazeAlongBearing(0)[1]).toBe(0.45);
  });

  it('follows the table in priority order', () => {
    const core = { x: 100, y: 300 };
    const doc = { x: 300, y: 100 };
    const sib = { x: 0, y: 100 };
    const ptr = { x: 140, y: 60 };
    expect(resolveGaze({ at, bearing: 10, calledBy: core, pulseTarget: doc, siblingLocked: sib, pointer: ptr }).reason).toBe('called');
    expect(resolveGaze({ at, bearing: 10, pulseTarget: doc, siblingLocked: sib, pointer: ptr }).reason).toBe('pulse');
    expect(resolveGaze({ at, bearing: 10, siblingLocked: sib, pointer: ptr }).reason).toBe('sibling');
    expect(resolveGaze({ at, bearing: 10, pointer: ptr }).reason).toBe('pointer');
    expect(resolveGaze({ at, conductor: true, idle: true })).toEqual({ reason: 'viewer', gaze: VIEWER });
    // Called by the Conductor: it looks down toward the core.
    expect(resolveGaze({ at, calledBy: core }).gaze[1]).toBeLessThan(0);
    // A pulse to the right: it looks right.
    expect(resolveGaze({ at, pulseTarget: doc }).gaze[0]).toBeGreaterThan(0);
  });

  it('a state with gaze off holds forward', () => {
    expect(resolveGaze({ at, gazeOn: false, pointer: { x: 120, y: 100 } })).toEqual({ reason: 'forward', gaze: VIEWER });
  });

  it('the pointer moves at most 16 creatures a frame, the nearest within 120 px first', () => {
    const pts = Array.from({ length: 40 }, (_, i) => ({ x: 200 + i * 3, y: 200 }));
    const p = { x: 200, y: 200 };
    const f = pointerFollowers(pts, p);
    expect(f.length).toBe(16);
    expect(f).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(pointerFollowers([{ x: 0, y: 0 }], { x: 121, y: 0 })).toEqual([]);
    expect(pointerFollowers([{ x: 0, y: 0 }], { x: 120, y: 0 })).toEqual([0]);
    expect(pointerFollowers(pts, null)).toEqual([]);
  });
});
