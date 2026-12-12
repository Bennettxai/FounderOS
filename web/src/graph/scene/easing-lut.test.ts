import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CURVE, DEFAULT_EASE, EASE_TOKENS, EasingLut, LUT_SAMPLES, parseDuration, parseEasing, sampleLut } from './easing';

/**
 * W06-05: the 64-sample lookup matches a reference evaluator within 0.002 at
 * every sample for each kit token, and a token change re-bakes exactly once.
 */

// The kit's tokens, read from the installed stylesheet (not copied by hand).
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/glass-motion.css'), 'utf8');
const kitToken = (name: string) => {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!m) throw new Error(`${name} missing from glass-motion.css`);
  return m[1].trim();
};

/** Reference cubic-bezier: x(s) sampled densely and inverted by bisection on the samples. */
function refBezier(x1: number, y1: number, x2: number, y2: number) {
  const N = 200_000;
  const xs = new Float64Array(N + 1);
  const ys = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const u = 1 - s;
    xs[i] = 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s;
    ys[i] = 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s;
  }
  return (t: number) => {
    let lo = 0;
    let hi = N;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= t) lo = mid;
      else hi = mid;
    }
    const f = xs[hi] === xs[lo] ? 0 : (t - xs[lo]) / (xs[hi] - xs[lo]);
    return ys[lo] + (ys[hi] - ys[lo]) * f;
  };
}

/** Reference linear(): the kit's form, evenly spaced stops with no percentages. */
function refLinear(stops: number[]) {
  return (t: number) => {
    const x = t * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    return stops[i] + (stops[i + 1] - stops[i]) * (x - i);
  };
}

function reference(value: string) {
  const bez = /^cubic-bezier\(([^)]*)\)$/.exec(value);
  if (bez) {
    const [a, b, c, d] = bez[1].split(',').map(Number);
    return refBezier(a, b, c, d);
  }
  const lin = /^linear\(([^)]*)\)$/.exec(value);
  if (!lin) throw new Error(`no reference for ${value}`);
  return refLinear(lin[1].split(',').map(Number));
}

describe('the easing lookup', () => {
  const tokens = Object.fromEntries(EASE_TOKENS.map((t) => [t, kitToken(t)]));
  const lut = new EasingLut(tokens);

  it.each(EASE_TOKENS.map((t, i) => [t, i + 1] as const))('%s: every one of the 64 samples within 0.002 of the reference', (token, row) => {
    const ref = reference(tokens[token]);
    let worst = 0;
    for (let i = 0; i < LUT_SAMPLES; i++) {
      const t = i / (LUT_SAMPLES - 1);
      worst = Math.max(worst, Math.abs(lut.values[row * LUT_SAMPLES + i] - ref(t)));
    }
    expect(worst).toBeLessThanOrEqual(0.002);
  });

  it('agrees with the defaults the engine uses before tokens are read', () => {
    for (const t of EASE_TOKENS) expect(DEFAULT_EASE[t]).toBe(tokens[t]);
  });

  it('starts at 0 and ends at 1 on every row, linear on row 0', () => {
    for (let row = 0; row < 5; row++) {
      expect(lut.at(row, 0)).toBeCloseTo(0, 6);
      expect(lut.at(row, 1)).toBeCloseTo(1, 6);
    }
    expect(sampleLut(lut.values, CURVE.linear, 0.37)).toBeCloseTo(0.37, 6);
    // The spring overshoots a little, as the token does.
    expect(Math.max(...Array.from({ length: 64 }, (_, i) => lut.at(CURVE.spring, i / 63)))).toBeGreaterThan(1);
  });

  it('re-bakes exactly once per token change', () => {
    const l = new EasingLut(tokens);
    expect(l.bakes).toBe(1);
    expect(l.update(tokens)).toBe(false);
    expect(l.bakes).toBe(1);
    const before = l.values.slice();
    const changed = { ...tokens, '--ease': 'cubic-bezier(0.2, 0.7, 0.2, 1)' };
    expect(l.update(changed)).toBe(true);
    expect(l.update(changed)).toBe(false);
    expect(l.bakes).toBe(2);
    // The same buffer, new values in the changed row only.
    expect(l.values[CURVE.ease * LUT_SAMPLES + 20]).not.toBe(before[CURVE.ease * LUT_SAMPLES + 20]);
    expect(l.values[CURVE.enter * LUT_SAMPLES + 20]).toBe(before[CURVE.enter * LUT_SAMPLES + 20]);
  });

  it('parses both forms and the keywords, and rejects junk', () => {
    expect(parseEasing('linear(0, 0.5 50%, 1)')!(0.25)).toBeCloseTo(0.25, 6);
    expect(parseEasing('linear(0, 0.9 10%, 1)')!(0.1)).toBeCloseTo(0.9, 6);
    expect(parseEasing('ease-in-out')!(0.5)).toBeCloseTo(0.5, 3);
    expect(parseEasing('steps(4)')).toBeNull();
    expect(parseEasing('cubic-bezier(1, 2)')).toBeNull();
    expect(parseDuration('720ms', 0)).toBe(720);
    expect(parseDuration('0.9s', 0)).toBe(900);
    expect(parseDuration('', 420)).toBe(420);
  });
});
