/**
 * The one curve (spec/v3/workstreams/B-brain.md §7.1, SPEC §3.4):
 * `--ease-instrument: cubic-bezier(.2,.7,.2,1)` for every Instrument and
 * creature transition. No springs, no bounce, no overshoot. The same solve
 * runs on the CPU (here) and in shaders (EASE_GLSL), so a transition the CPU
 * starts and the GPU animates lands on the same curve.
 */
export const EASE_INSTRUMENT = [0.2, 0.7, 0.2, 1] as const;

const [X1, Y1, X2, Y2] = EASE_INSTRUMENT;
const bez = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
const dBez = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * a + 6 * (1 - t) * t * (b - a) + 3 * t * t * (1 - b);

/** cubic-bezier(.2,.7,.2,1) at x in [0, 1] (clamped). Newton on x(t), then y(t). */
export function easeInstrument(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let t = x;
  for (let i = 0; i < 6; i++) {
    const d = dBez(t, X1, X2);
    if (Math.abs(d) < 1e-6) break;
    t -= (bez(t, X1, X2) - x) / d;
    t = Math.min(1, Math.max(0, t));
  }
  return bez(t, Y1, Y2);
}

/** Progress of a transition that started at t0 and lasts dur ms, on the one curve. */
export const eased = (now: number, t0: number, dur: number) => easeInstrument(dur <= 0 ? 1 : (now - t0) / dur);

/** The same curve in GLSL ES 3.00 (float easeInstrument(float x)). */
export const EASE_GLSL = /* glsl */ `
float bezC(float t, float a, float b) { float u = 1.0 - t; return 3.0 * u * u * t * a + 3.0 * u * t * t * b + t * t * t; }
float bezD(float t, float a, float b) { float u = 1.0 - t; return 3.0 * u * u * a + 6.0 * u * t * (b - a) + 3.0 * t * t * (1.0 - b); }
float easeInstrument(float x) {
  x = clamp(x, 0.0, 1.0);
  float t = x;
  for (int i = 0; i < 6; i++) {
    float d = bezD(t, ${X1.toFixed(3)}, ${X2.toFixed(3)});
    t = clamp(t - (bezC(t, ${X1.toFixed(3)}, ${X2.toFixed(3)}) - x) / max(d, 1e-4), 0.0, 1.0);
  }
  return bezC(t, ${Y1.toFixed(3)}, ${Y2.toFixed(3)});
}
`;
