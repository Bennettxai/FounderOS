/**
 * Delta maths, ported from GladOS lib/delta.ts (SPEC §14.1.5).
 * Percentage under 999 %, otherwise the absolute change; under 0.05 % reads as flat;
 * null when either side is missing (the caller hides the delta instead of printing +0).
 */
export const MAX_PCT = 999;
export const FLAT_PCT = 0.05;

export type DeltaTone = 'ok' | 'err' | 'neutral';
export type DeltaDirection = 'up' | 'down' | 'flat';
export type Delta = { kind: 'pct' | 'abs'; pct: number | null; abs: number; direction: DeltaDirection; tone: DeltaTone; text: string; title: string };

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function deltaPct(cur: number, prev: number): number | null {
  if (!finite(cur) || !finite(prev) || prev === 0) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

export function formatPct(pct: number): string {
  if (Math.abs(pct) < FLAT_PCT) return '0.0%';
  const body = Math.abs(pct) < 10 ? Math.abs(pct).toFixed(1) : String(Math.round(Math.abs(pct)));
  return `${pct > 0 ? '+' : '-'}${body}%`;
}

const compact = (n: number, money: boolean) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, ...(money ? { style: 'currency', currency: 'USD' } : {}) }).format(n);
const full = (n: number, money: boolean) => (money ? `$${Math.round(n).toLocaleString('en-US')}` : n.toLocaleString('en-US'));

export type DeltaOptions = {
  money?: boolean;
  invert?: boolean;
  /** `percent` (default): a percentage under 999 %, else the change; `absolute`: always the change. */
  format?: 'percent' | 'absolute';
};

export function formatDelta(cur: number | null | undefined, prev: number | null | undefined, opts: DeltaOptions = {}): Delta | null {
  if (!finite(cur) || !finite(prev)) return null;
  const money = Boolean(opts.money);
  const abs = cur - prev;
  const pct = deltaPct(cur, prev);
  const title = `Previous ${full(prev, money)} · now ${full(cur, money)}`;
  const toneOf = (n: number): DeltaTone => (n === 0 ? 'neutral' : (n > 0) !== Boolean(opts.invert) ? 'ok' : 'err');
  if (opts.format === 'absolute') {
    const direction: DeltaDirection = abs === 0 ? 'flat' : abs > 0 ? 'up' : 'down';
    return { kind: 'abs', pct, abs, direction, tone: toneOf(abs), text: `${abs > 0 ? '+' : abs < 0 ? '-' : ''}${compact(Math.abs(abs), money)}`, title };
  }
  if (pct == null || Math.abs(pct) > MAX_PCT) {
    if (abs === 0) return { kind: 'pct', pct: 0, abs, direction: 'flat', tone: 'neutral', text: formatPct(0), title };
    const suffix = prev === 0 ? 'vs nothing before' : 'vs previous';
    return { kind: 'abs', pct, abs, direction: abs > 0 ? 'up' : 'down', tone: toneOf(abs), text: `${abs > 0 ? '+' : '-'}${compact(Math.abs(abs), money)} ${suffix}`, title };
  }
  const flat = Math.abs(pct) < FLAT_PCT;
  return { kind: 'pct', pct, abs, direction: flat ? 'flat' : pct > 0 ? 'up' : 'down', tone: flat ? 'neutral' : toneOf(pct), text: formatPct(pct), title };
}

/** Only when the previous value is a real base: positive and at least `min`. */
export function deltaIfMeaningful(cur: number | null | undefined, prev: number | null | undefined, min: number, opts: DeltaOptions = {}): Delta | null {
  if (!finite(cur) || !finite(prev) || prev <= 0 || prev < min) return null;
  return formatDelta(cur, prev, opts);
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
