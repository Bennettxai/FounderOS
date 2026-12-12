/**
 * The easing lookup (W06-05). The kit's motion curves are CSS tokens
 * (`--ease`, `--ease-enter`, `--ease-spring`, `--ease-drawer` in
 * glass-motion.css). This bakes each into 64 samples, one row per curve, so
 * the GPU (a texture) and the CPU mirror (the same Float32Array) ease with the
 * very curves the DOM uses. It re-bakes only when a token's text changes.
 *
 * Pure: no DOM. The engine reads the tokens with getComputedStyle and passes
 * the strings in.
 */

export const EASE_TOKENS = ['--ease', '--ease-enter', '--ease-spring', '--ease-drawer'] as const;
export type EaseToken = (typeof EASE_TOKENS)[number];

/** Rows of the lookup. Row 0 is linear (particles, scroll-linked values). */
export const CURVE = { linear: 0, ease: 1, enter: 2, spring: 3, drawer: 4 } as const;
export type CurveId = (typeof CURVE)[keyof typeof CURVE];
export const CURVE_ROWS = 5;
export const LUT_SAMPLES = 64;

export type EasingFn = (t: number) => number;

/** The kit's values, used until the tokens are read (and in Node). */
export const DEFAULT_EASE: Record<EaseToken, string> = {
  '--ease': 'cubic-bezier(0.32, 0.72, 0, 1)',
  '--ease-enter': 'cubic-bezier(0.16, 1, 0.3, 1)',
  '--ease-spring':
    'linear(0, 0.0212, 0.0748, 0.1485, 0.2331, 0.3218, 0.4097, 0.4936, 0.5715, 0.642, 0.7047, 0.7596, 0.8068, 0.847, 0.8806, 0.9085, 0.9313, 0.9497, 0.9644, 0.9758, 0.9847, 0.9913, 0.9963, 0.9998, 1.0022, 1.0038, 1.0048, 1.0052, 1.0053, 1.0052, 1.0049, 1.0045, 1.004, 1.0035, 1.0031, 1.0026, 1.0022, 1.0019, 1.0015, 1.0012, 1)',
  '--ease-drawer':
    'linear(0, 0.0197, 0.0695, 0.1381, 0.2169, 0.2999, 0.3826, 0.4621, 0.5364, 0.6045, 0.6657, 0.72, 0.7675, 0.8086, 0.8439, 0.8738, 0.8989, 0.9199, 0.9372, 0.9514, 0.9629, 0.9721, 0.9795, 0.9853, 0.9898, 0.9932, 0.9959, 0.9978, 0.9992, 1.0002, 1.0009, 1.0013, 1.0016, 1.0017, 1.0017, 1.0016, 1.0015, 1.0014, 1.0013, 1.0011, 1)',
};

const clamp01 = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t);

/** CSS cubic-bezier(x1, y1, x2, y2): solve x(s) = t by Newton, then bisection. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sy = (s: number) => ((ay * s + by) * s + cy) * s;
  const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  return (t: number) => {
    const x = clamp01(t);
    if (x === 0 || x === 1) return x;
    let s = x;
    for (let i = 0; i < 8; i++) {
      const err = sx(s) - x;
      if (Math.abs(err) < 1e-7) return sy(s);
      const d = dx(s);
      if (Math.abs(d) < 1e-6) break;
      s -= err / d;
    }
    let lo = 0;
    let hi = 1;
    s = x;
    for (let i = 0; i < 40; i++) {
      const v = sx(s);
      if (Math.abs(v - x) < 1e-7) break;
      if (v < x) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return sy(s);
  };
}

type Stop = { y: number; x: number | null };

/** CSS linear(): points with optional percentages; missing positions spread evenly (CSS Easing 2). */
export function linearEasing(stopsIn: { y: number; x?: number | null }[]): EasingFn {
  const stops: Stop[] = stopsIn.map((s) => ({ y: s.y, x: s.x ?? null }));
  if (!stops.length) return (t) => clamp01(t);
  if (stops[0].x === null) stops[0].x = 0;
  if (stops[stops.length - 1].x === null) stops[stops.length - 1].x = 1;
  // Each position is at least the largest before it.
  let max = 0;
  for (const s of stops) {
    if (s.x !== null) {
      s.x = Math.max(s.x, max);
      max = s.x;
    }
  }
  // Runs of missing positions are spread evenly between their neighbours.
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].x !== null) continue;
    let j = i;
    while (stops[j].x === null) j++;
    const a = stops[i - 1].x!;
    const b = stops[j].x!;
    for (let k = i; k < j; k++) stops[k].x = a + ((b - a) * (k - i + 1)) / (j - i + 1);
    i = j;
  }
  const xs = stops.map((s) => s.x!);
  const ys = stops.map((s) => s.y);
  return (t: number) => {
    const x = clamp01(t);
    // The last stop whose position is <= x (ties: the later one).
    let i = 0;
    while (i < xs.length - 2 && xs[i + 1] <= x) i++;
    const x0 = xs[i];
    const x1 = xs[i + 1];
    if (x1 === undefined) return ys[i];
    if (x1 === x0) return ys[i + 1];
    return ys[i] + ((ys[i + 1] - ys[i]) * (x - x0)) / (x1 - x0);
  };
}

const KEYWORDS: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

/** Parse a CSS easing value: cubic-bezier(), linear(), or a keyword. Null when it isn't one. */
export function parseEasing(css: string): EasingFn | null {
  const v = css.trim().toLowerCase();
  if (v === 'linear') return (t) => clamp01(t);
  if (KEYWORDS[v]) return cubicBezier(...KEYWORDS[v]);
  const bez = /^cubic-bezier\(\s*([^)]*)\)$/.exec(v);
  if (bez) {
    const n = bez[1].split(',').map((s) => Number(s.trim()));
    if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return null;
    return cubicBezier(n[0], n[1], n[2], n[3]);
  }
  const lin = /^linear\(\s*([^)]*)\)$/.exec(v);
  if (lin) {
    const stops: { y: number; x?: number | null }[] = [];
    for (const part of lin[1].split(',')) {
      const bits = part.trim().split(/\s+/);
      const y = Number(bits[0]);
      if (!Number.isFinite(y)) return null;
      const pcts = bits.slice(1).map((b) => (b.endsWith('%') ? Number(b.slice(0, -1)) / 100 : NaN));
      if (pcts.some((p) => !Number.isFinite(p))) return null;
      if (!pcts.length) stops.push({ y });
      for (const p of pcts) stops.push({ y, x: p });
    }
    return linearEasing(stops);
  }
  return null;
}

/** Sample i of a row sits at t = i / (LUT_SAMPLES - 1). */
export function bakeRow(fn: EasingFn, out: Float32Array, row: number): void {
  for (let i = 0; i < LUT_SAMPLES; i++) out[row * LUT_SAMPLES + i] = fn(i / (LUT_SAMPLES - 1));
}

/**
 * Read the lookup at t (clamped), linear between samples. The shaders do the
 * same (`ease()` in gl/shaders.ts), so the CPU mirror agrees with the GPU.
 */
export function sampleLut(lut: Float32Array, curve: number, t: number): number {
  const x = clamp01(t) * (LUT_SAMPLES - 1);
  const i = Math.floor(x);
  const j = i < LUT_SAMPLES - 1 ? i + 1 : i;
  const f = x - i;
  const base = curve * LUT_SAMPLES;
  return lut[base + i] + (lut[base + j] - lut[base + i]) * f;
}

/** The baked rows, plus a version that moves on every re-bake. */
export class EasingLut {
  readonly values = new Float32Array(CURVE_ROWS * LUT_SAMPLES);
  /** How many times the rows were baked (W06-05: a token change re-bakes once). */
  bakes = 0;
  private last = '';

  constructor(tokens: Partial<Record<EaseToken, string>> = {}) {
    this.update(tokens);
  }

  /** Re-bake when any token's text changed. Returns true when it baked. */
  update(tokens: Partial<Record<EaseToken, string>>): boolean {
    const resolved = EASE_TOKENS.map((t) => (tokens[t] ?? '').trim() || DEFAULT_EASE[t]);
    const key = resolved.join('|');
    if (key === this.last) return false;
    this.last = key;
    bakeRow((t) => clamp01(t), this.values, CURVE.linear);
    resolved.forEach((css, i) => {
      const fn = parseEasing(css) ?? parseEasing(DEFAULT_EASE[EASE_TOKENS[i]])!;
      bakeRow(fn, this.values, i + 1);
    });
    this.bakes++;
    return true;
  }

  at(curve: number, t: number): number {
    return sampleLut(this.values, curve, t);
  }
}

/** Read the easing tokens from computed style (one call). */
export function readEaseTokens(root: Element = document.documentElement): Record<EaseToken, string> {
  const cs = getComputedStyle(root);
  return Object.fromEntries(EASE_TOKENS.map((t) => [t, cs.getPropertyValue(t).trim()])) as Record<EaseToken, string>;
}

/** A duration token in ms ("420ms", "0.72s"); the fallback when it is missing or bad. */
export function parseDuration(css: string, fallback: number): number {
  const v = css.trim();
  const m = /^(-?[\d.]+)(ms|s)$/.exec(v);
  if (!m) return fallback;
  const n = Number(m[1]) * (m[2] === 's' ? 1000 : 1);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
