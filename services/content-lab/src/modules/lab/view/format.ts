import { LAB_COPY } from "./copy";

/** The only place numbers become text (M03 §3.1 view-model rule, GladOS D13). */

export type Num = { value: number | null; n: number | null; text: string; lo?: number | null; hi?: number | null };

export const NGATE = 5;

/** A gated number: value null and "not enough yet" under n 5; "Not reported" when the source has none. */
export function num(value: number | null | undefined, n: number | null, fmt: (v: number) => string, opts: { lo?: number | null; hi?: number | null; gate?: number } = {}): Num {
  if (value === null || value === undefined || !Number.isFinite(value)) return { value: null, n, text: n !== null && n < (opts.gate ?? NGATE) ? LAB_COPY.notEnough : LAB_COPY.notReported };
  if (n !== null && n < (opts.gate ?? NGATE)) return { value: null, n, text: LAB_COPY.notEnough };
  const out: Num = { value, n, text: fmt(value) };
  if (opts.lo !== undefined) out.lo = opts.lo;
  if (opts.hi !== undefined) out.hi = opts.hi;
  return out;
}

/** A number with no n gate (counts the Lab owns, like sources). */
export function count(v: number | null | undefined): Num {
  if (v === null || v === undefined) return { value: null, n: null, text: LAB_COPY.notReported };
  return { value: v, n: null, text: intText(v) };
}

export function ratioText(v: number): string {
  if (v >= 10) return `${Math.round(v)}x`;
  return `${(Math.round(v * 10) / 10).toFixed(1)}x`;
}

export function pctText(v: number, signed = false): string {
  const p = Math.round(v * 100);
  return `${signed && p > 0 ? "+" : ""}${p}%`;
}

export function signedInt(v: number): string {
  return `${v > 0 ? "+" : ""}${intText(v)}`;
}

export function intText(v: number): string {
  return Math.round(v).toLocaleString("en-US");
}

export function compactText(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return intText(v);
}

export function usdText(v: number): string {
  return `$${v < 1 && v > 0 ? v.toFixed(2) : v.toFixed(2).replace(/\.00$/, "")}`;
}

export function agoText(fromIso: string | null, asOf: string): string | null {
  if (!fromIso) return null;
  const m = Math.max(0, Math.round((Date.parse(asOf) - Date.parse(fromIso)) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function hoursText(h: number): string {
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}
