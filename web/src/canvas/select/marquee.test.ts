import { describe, expect, it } from 'vitest';
import type { CanvasWindow } from '../types';
import { boxOf, marqueeHits, marqueeSelection } from './marquee';

/**
 * C-19: the marquee. A Shift drag on the background selects every window on
 * the plane the box touches, in any drag direction; minimized, closed and
 * deleted windows are never hit; Shift adds to what was selected.
 */
const w = (id: string, x: number, y: number, extra: Partial<CanvasWindow> = {}): CanvasWindow =>
  ({ id, space_id: 's', kind: 'notes', ref: null, rect: { x, y, w: 100, h: 100 }, z: 'V', state: 'normal', group_id: null, title: id, locked: false, props: {}, version: 0, ...extra }) as CanvasWindow;

const wins = [w('a', 0, 0), w('b', 200, 0), w('c', 0, 200), w('min', 50, 50, { state: 'minimized' }), w('shut', 60, 60, { state: 'docked' }), w('gone', 70, 70, { deleted_at: '2026-12-11T00:00:00Z' }), w('locked', 210, 210, { locked: true })];

describe('marquee', () => {
  it('the box is the same in every drag direction', () => {
    const want = { x: 10, y: 20, w: 90, h: 180 };
    expect(boxOf({ x: 10, y: 20 }, { x: 100, y: 200 })).toEqual(want);
    expect(boxOf({ x: 100, y: 200 }, { x: 10, y: 20 })).toEqual(want);
    expect(boxOf({ x: 10, y: 200 }, { x: 100, y: 20 })).toEqual(want);
    expect(boxOf({ x: 100, y: 20 }, { x: 10, y: 200 })).toEqual(want);
  });

  it('hits every window on the plane the box touches, locked ones included', () => {
    expect(marqueeHits({ x: 50, y: 50, w: 200, h: 200 }, wins)).toEqual(['a', 'b', 'c', 'locked']);
    expect(marqueeHits({ x: 150, y: -10, w: 100, h: 50 }, wins)).toEqual(['b']);
  });

  it('touching an edge is not a hit, and an empty box hits nothing', () => {
    expect(marqueeHits({ x: 100, y: 0, w: 100, h: 100 }, [wins[0]!])).toEqual([]);
    expect(marqueeHits({ x: 50, y: 50, w: 0, h: 0 }, wins)).toEqual([]);
  });

  it('never hits minimized, closed or deleted windows', () => {
    const hits = marqueeHits({ x: -1000, y: -1000, w: 5000, h: 5000 }, wins);
    expect(hits).not.toContain('min');
    expect(hits).not.toContain('shut');
    expect(hits).not.toContain('gone');
  });

  it('adds to the selection before it, or replaces it', () => {
    expect([...marqueeSelection(new Set(['x']), ['a', 'b'], true)]).toEqual(['x', 'a', 'b']);
    expect([...marqueeSelection(new Set(['x']), ['a', 'b'], false)]).toEqual(['a', 'b']);
    expect([...marqueeSelection(new Set(['a']), ['a'], true)]).toEqual(['a']);
  });
});
