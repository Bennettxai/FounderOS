/**
 * Null-safe number formatting for FounderOS Glass (SPEC R11: honest or absent).
 * `null` / `undefined` / NaN never render as 0: they render as the absent mark.
 * `parseCountable` / `formatCountable` are ported from GladOS count-up so a
 * formatted figure (`$631K`, `2.29x`, `+7%`, `1,204`) can be tweened in place.
 */

/** What is shown when a value does not exist. Screen readers get ABSENT_LABEL. */
export const ABSENT = '—';
export const ABSENT_LABEL = 'No data';

export function isPresent(v: number | string | null | undefined): v is number | string {
  if (v === null || v === undefined) return false;
  if (typeof v === 'number') return Number.isFinite(v);
  return v.trim() !== '';
}

/** Symbols only before the figure, a short unit after it: `Oct 29` and `v2` never count. */
const FIGURE = /^([^\w\s]{0,3})(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\s?[A-Za-z%×/]{0,6})$/;

export type Countable = { pre: string; n: number; dec: number; comma: boolean; post: string };

export function parseCountable(text: string): Countable | null {
  const m = FIGURE.exec(text.trim());
  if (!m) return null;
  const whole = m[2];
  const frac = m[3] ?? '';
  const n = Number(whole.replace(/,/g, '') + frac);
  if (!Number.isFinite(n)) return null;
  return { pre: m[1], n, dec: frac ? frac.length - 1 : 0, comma: whole.includes(','), post: m[4] };
}

export function formatCountable(p: Countable, v: number): string {
  const body = p.comma
    ? v.toLocaleString('en-US', { minimumFractionDigits: p.dec, maximumFractionDigits: p.dec })
    : v.toFixed(p.dec);
  return `${p.pre}${body}${p.post}`;
}

export type FormatOptions = Intl.NumberFormatOptions & { locale?: string };

/** Format a number with Intl, or return the absent mark. */
export function formatNumber(v: number | null | undefined, opts: FormatOptions = {}): string {
  if (!isPresent(v)) return ABSENT;
  const { locale, ...intl } = opts;
  return new Intl.NumberFormat(locale ?? 'en-US', intl).format(v as number);
}

/** Compact figures: 1.2K, 3.4M. */
export function formatCompact(v: number | null | undefined, opts: FormatOptions = {}): string {
  return formatNumber(v, { notation: 'compact', maximumFractionDigits: 1, ...opts });
}

export function formatPercent(v: number | null | undefined, opts: FormatOptions = {}): string {
  return formatNumber(v, { style: 'percent', maximumFractionDigits: 1, ...opts });
}

export function formatMoney(v: number | null | undefined, currency = 'USD', opts: FormatOptions = {}): string {
  return formatNumber(v, { style: 'currency', currency, maximumFractionDigits: 0, ...opts });
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
