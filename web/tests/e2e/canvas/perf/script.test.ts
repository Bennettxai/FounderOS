// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DURATION_MS, FRAME_MS, PINCH_MAX, PINCH_MIN, STEP_COUNT, WHEEL_ZOOM_K, buildScript } from './script.ts';

/** C-04: the shared script has a fixed step count and duration, and the specs import this one module. */
describe('the 20 s interaction script', () => {
  const steps = buildScript({ startZoom: 0.58, dragWorldDx: 1600 });

  it('has a fixed step count and lasts 20 s, one step per 60 Hz frame', () => {
    expect(STEP_COUNT).toBe(1200);
    expect(steps).toHaveLength(STEP_COUNT);
    expect(buildScript({ startZoom: 0.5, dragWorldDx: 1600 })).toHaveLength(STEP_COUNT);
    expect(steps[0]!.at).toBe(0);
    expect(steps[STEP_COUNT - 1]!.at + FRAME_MS).toBeCloseTo(DURATION_MS, 6);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!.at - steps[i - 1]!.at).toBeCloseTo(FRAME_MS, 9);
  });

  it('runs the phases in order: pan 4 s, pinch 6 s, drag 5 s, resize 5 s', () => {
    const span = (phase: string) => steps.filter((s) => s.phase === phase).length;
    expect([span('pan'), span('pinch'), span('drag'), span('resize')]).toEqual([240, 360, 300, 300]);
    const order = [...new Set(steps.map((s) => s.phase))];
    expect(order).toEqual(['pan', 'pinch', 'drag', 'resize']);
  });

  it('pans four ways and returns to the start', () => {
    const pan = steps.filter((s) => s.phase === 'pan' && s.kind === 'wheel') as { dx: number; dy: number }[];
    expect(pan.reduce((a, s) => a + s.dx, 0)).toBe(0);
    expect(pan.reduce((a, s) => a + s.dy, 0)).toBe(0);
    expect(new Set(pan.map((s) => `${Math.sign(s.dx)},${Math.sign(s.dy)}`)).size).toBe(4);
  });

  it('pinches from the start zoom to 0.3, up to 1.5 and back', () => {
    let z = 0.58;
    let lo = z;
    let hi = z;
    for (const s of steps) {
      if (s.kind !== 'wheel' || !s.ctrl) continue;
      z *= Math.exp(-s.dy * WHEEL_ZOOM_K);
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
    expect(lo).toBeCloseTo(PINCH_MIN, 6);
    expect(hi).toBeCloseTo(PINCH_MAX, 6);
    expect(z).toBeCloseTo(0.58, 6);
  });

  it('drags one window four cells and resizes one, each gesture one down and one up', () => {
    const downs = steps.filter((s) => s.kind === 'down');
    expect(downs.map((s) => (s as { target: string }).target)).toEqual(['drag', 'resize']);
    expect(steps.filter((s) => s.kind === 'up')).toHaveLength(2);
    const lastDrag = steps.filter((s) => s.phase === 'drag' && s.kind === 'move').pop() as { dx: number };
    expect(lastDrag.dx).toBeCloseTo(1600 * 0.58, 6);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(buildScript({ startZoom: 0.58, dragWorldDx: 1600 }))).toBe(JSON.stringify(steps));
  });

  it('the perf specs play this module: run.ts imports it, and the engine specs run through run.ts', () => {
    // The P0 prototype played it the same way until C-35 deleted the prototype.
    expect(readFileSync(new URL('./run.ts', import.meta.url), 'utf8')).toMatch(/from '\.\/script(\.ts)?'/);
    for (const spec of ['budget-sweep.canvas.spec.ts', 'scenario-a.canvas.spec.ts', 'scenario-b.canvas.spec.ts']) {
      const src = readFileSync(new URL(`./${spec}`, import.meta.url), 'utf8');
      expect(src, spec).toMatch(/from '\.\/run(\.ts)?'/);
    }
  });
});
