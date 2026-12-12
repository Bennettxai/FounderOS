/**
 * Spring maths for FounderOS Glass motion (SPEC §8.2, §10.1).
 *
 * A damped spring from rest (x = 0, v = 0) to a target of 1. The same curve is
 * used by the CSS generator (scripts/spring-to-linear.ts → `linear()`) and at
 * runtime by count-up.
 *
 * Note: compressing a zero-velocity spring's duration is identical to raising
 * its stiffness at the same damping ratio, so one `linear()` curve per damping
 * ratio serves every duration.
 */

export type Spring = { stiffness: number; damping: number; mass: number };

/** The kit's spring S: settles in about 14 frames at 24 fps. */
export const SPRING_S: Spring = { stiffness: 170, damping: 20, mass: 0.8 };
/** The kit's drawer spring. */
export const SPRING_DRAWER: Spring = { stiffness: 210, damping: 26, mass: 1 };

export function naturalFrequency(s: Spring): number {
  return Math.sqrt(s.stiffness / s.mass);
}

export function dampingRatio(s: Spring): number {
  return s.damping / (2 * Math.sqrt(s.stiffness * s.mass));
}

/** Position at time `t` seconds. */
export function springAt(s: Spring, t: number): number {
  if (t <= 0) return 0;
  const w0 = naturalFrequency(s);
  const z = dampingRatio(s);
  if (Math.abs(z - 1) < 1e-6) {
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  }
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
  }
  const r = Math.sqrt(z * z - 1);
  const r1 = -w0 * (z - r);
  const r2 = -w0 * (z + r);
  return 1 + (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r1 - r2);
}

/** Seconds until the spring stays within `eps` of the target for good. */
export function settleTime(s: Spring, eps = 0.001): number {
  const dt = 0.0005;
  let last = 0;
  for (let t = 0; t <= 10; t += dt) {
    if (Math.abs(1 - springAt(s, t)) >= eps) last = t;
  }
  return last + dt;
}

/** Peak overshoot above the target, as a fraction (0.005 = 0.5 %). */
export function overshoot(s: Spring): number {
  const end = settleTime(s);
  let peak = 0;
  for (let t = 0; t <= end; t += 0.0005) peak = Math.max(peak, springAt(s, t));
  return Math.max(0, peak - 1);
}

/** A spring with the same damping ratio that settles in `ms` milliseconds. */
export function springForDuration(s: Spring, ms: number): Spring {
  const scale = settleTime(s) / (ms / 1000);
  const w0 = naturalFrequency(s) * scale;
  const stiffness = s.mass * w0 * w0;
  const damping = 2 * dampingRatio(s) * Math.sqrt(stiffness * s.mass);
  return { stiffness, damping, mass: s.mass };
}

/** Normalised progress (0 → 1 over the settle time) for runtime tweens. */
export function springProgress(s: Spring, fraction: number): number {
  if (fraction <= 0) return 0;
  if (fraction >= 1) return 1;
  return springAt(s, fraction * settleTime(s));
}

/** The CSS `linear()` easing for this spring, sampled evenly over its settle time. */
export function toLinear(s: Spring, points = 40): string {
  const end = settleTime(s);
  const stops: string[] = [];
  for (let i = 0; i <= points; i++) {
    const v = i === points ? 1 : springAt(s, (i / points) * end);
    stops.push(String(Math.round(v * 10000) / 10000));
  }
  return `linear(${stops.join(', ')})`;
}

export function describe(s: Spring) {
  return {
    zeta: Math.round(dampingRatio(s) * 1000) / 1000,
    settleMs: Math.round(settleTime(s) * 1000),
    overshootPct: Math.round(overshoot(s) * 10000) / 100,
  };
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
