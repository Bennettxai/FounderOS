/**
 * Radar rules (M03 §6.4 M5; GladOS 05 §5, §7, §9, §13): ping velocity and
 * robust z, which pings qualify, the t0 rule, spike against adopted, and the
 * lead-time ledger. Pure functions.
 */
import type { EventClass } from "./windows";

const H = 3_600_000;
const DAY = 24 * H;

export type RadarSourceId = "hn" | "hf_models" | "hf_spaces" | "github" | "vendor" | "x" | "producthunt" | "tiktok_cc";
export type RadarFamily = "hn" | "hf" | "github" | "vendor" | "x" | "producthunt" | "tiktok";

export const FAMILY_OF: Record<RadarSourceId, RadarFamily> = { hn: "hn", hf_models: "hf", hf_spaces: "hf", github: "github", vendor: "vendor", x: "x", producthunt: "producthunt", tiktok_cc: "tiktok" };
/** Sources whose qualifying pings may start a candidate event (hf_spaces and non-vendor tweets only attach). */
export const CREATES: ReadonlySet<RadarSourceId> = new Set(["hn", "hf_models", "github", "vendor", "producthunt", "tiktok_cc", "x"]);

export const BASELINE_MIN = 50;
export const FAMILY_WINDOW_H = 72;
export const CANDIDATE_TTL_H = 72;

const median = (v: readonly number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Velocity per hour: (metric - prev) over the poll gap, or metric over age at first sight. TikTok's metric is rank: climbing is positive, per day. */
export function velocity(o: { source: RadarSourceId; metric: number | null; prevMetric: number | null; sourceTime: string; firstSeenAt: string; prevSeenAt: string | null; lastSeenAt: string }): number | null {
  if (o.metric === null) return null;
  if (o.source === "tiktok_cc") {
    if (o.prevMetric === null || !o.prevSeenAt) return null;
    const days = Math.max(1 / 24, (Date.parse(o.lastSeenAt) - Date.parse(o.prevSeenAt)) / DAY);
    return (o.prevMetric - o.metric) / days;
  }
  if (o.prevMetric === null || !o.prevSeenAt) return o.metric / Math.max(0.25, (Date.parse(o.firstSeenAt) - Date.parse(o.sourceTime)) / H);
  return (o.metric - o.prevMetric) / Math.max(0.25, (Date.parse(o.lastSeenAt) - Date.parse(o.prevSeenAt)) / H);
}

/** Robust z against the source's own 30-day baseline; null under 50 baseline pings or MAD 0. */
export function robustZ(v: number | null, baseline: readonly number[]): number | null {
  if (v === null || baseline.length < BASELINE_MIN) return null;
  const med = median(baseline);
  const mad = median(baseline.map((x) => Math.abs(x - med)));
  if (mad === 0) return null;
  return (v - med) / (1.4826 * mad);
}

export type QualifyInput = {
  source: RadarSourceId;
  metric: number | null;
  rank: number | null;
  prevMetric: number | null;
  velocity: number | null;
  z: number | null;
  baselineN: number;
  isLaunch: boolean;
  firstSeenAt: string;
  meta: Record<string, unknown>;
};

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** Whether a ping can count toward t0, with the reason the Event sheet shows (§5.3). */
export function qualifies(p: QualifyInput): { ok: boolean; reason: string | null } {
  switch (p.source) {
    case "hn": {
      const pts = p.metric ?? 0;
      if (pts >= 100) return { ok: true, reason: `HN: ${fmt(pts)} points` };
      if (p.z !== null && p.z >= 3) return { ok: true, reason: `HN: ${p.z.toFixed(1)} sd above its normal pace` };
      if (p.baselineN < BASELINE_MIN && (p.velocity ?? 0) >= 30) return { ok: true, reason: `HN: ${fmt(p.velocity!)} points an hour` };
      return { ok: false, reason: null };
    }
    case "hf_models": {
      const created = typeof p.meta["createdAt"] === "string" ? Date.parse(p.meta["createdAt"] as string) : NaN;
      const fresh = Number.isFinite(created) && Date.parse(p.firstSeenAt) - created <= 14 * DAY;
      if ((p.rank ?? 99) <= 20 && fresh && !p.meta["reupload"]) return { ok: true, reason: `HF: trending #${p.rank}` };
      return { ok: false, reason: null };
    }
    case "hf_spaces":
      return (p.rank ?? 99) <= 15 ? { ok: true, reason: `HF Spaces: trending #${p.rank}` } : { ok: false, reason: null };
    case "github": {
      const trust = p.meta["trust"] as { ok: boolean; reason: string } | undefined;
      if (!trust) return { ok: false, reason: null };
      if (!trust.ok) return { ok: false, reason: trust.reason };
      const created = typeof p.meta["created_at"] === "string" ? Date.parse(p.meta["created_at"] as string) : NaN;
      const young = Number.isFinite(created) && Date.parse(p.firstSeenAt) - created <= 7 * DAY;
      if ((p.velocity ?? 0) >= 50) return { ok: true, reason: `GitHub: ${fmt(p.velocity!)} stars an hour` };
      if ((p.metric ?? 0) >= 500 && young) return { ok: true, reason: `GitHub: ${fmt(p.metric!)} stars in its first week` };
      return { ok: false, reason: null };
    }
    case "vendor":
      return p.isLaunch ? { ok: true, reason: "Vendor: launch post" } : { ok: false, reason: null };
    case "x":
      return p.isLaunch ? { ok: true, reason: "X: vendor launch post" } : p.meta["synthetic"] ? { ok: true, reason: `X: ${p.metric} watched accounts within 6 hours` } : { ok: false, reason: null };
    case "producthunt":
      return (p.metric ?? 0) >= 300 ? { ok: true, reason: `Product Hunt: ${fmt(p.metric!)} votes` } : { ok: false, reason: null };
    case "tiktok_cc": {
      if (p.prevMetric === null) return { ok: true, reason: `TikTok: new in the trending list at #${p.metric}` };
      if (p.metric !== null && p.prevMetric - p.metric >= 10) return { ok: true, reason: `TikTok: up ${p.prevMetric - p.metric} places to #${p.metric}` };
      return { ok: false, reason: null };
    }
  }
}

/** Families whose qualifying pings can confirm; a vendor-family ping confirms alone (T1), two families within 72 h confirm (T2). */
export function confirmation(firsts: readonly { family: RadarFamily; at: string; vendorLaunch: boolean }[]): { t0: string; rule: "vendor" | "two_sources" } | null {
  if (firsts.length === 0) return null;
  const vendor = firsts.filter((f) => f.family === "vendor" || f.vendorLaunch).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  if (vendor) return { t0: vendor.at, rule: "vendor" };
  const byFamily = new Map<RadarFamily, number>();
  for (const f of firsts) byFamily.set(f.family, Math.min(byFamily.get(f.family) ?? Infinity, Date.parse(f.at)));
  const times = [...byFamily.values()].sort((a, b) => a - b);
  if (times.length >= 2 && times[1] - times[0] <= FAMILY_WINDOW_H * H) return { t0: new Date(times[0]).toISOString(), rule: "two_sources" };
  return null;
}

export const CLASS_RULE = { decideAtH: 96, baselineShare: 0.2, recheckAtH: 168, day7Floor: 0.3 };
export type AttentionDay = { day: string; v: number };

/** Spike or adopted from the attention series (§9.2): decided at t0 + 96 h, re-checked at t0 + 168 h; null before then or with no series. */
export function classify(series: readonly AttentionDay[], t0: string, now: string, current: EventClass): EventClass | null {
  if (series.length === 0) return null;
  const t = Date.parse(t0);
  const age = (Date.parse(now) - t) / H;
  if (age < CLASS_RULE.decideAtH) return null;
  const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const around = series.filter((s) => at(s.day) >= t - DAY && at(s.day) <= t + 4 * DAY);
  if (around.length === 0) return null;
  const peakDay = around.reduce((a, b) => (b.v > a.v ? b : a));
  if (peakDay.v <= 0) return null;
  const pre = series.filter((s) => at(s.day) < t && at(s.day) >= t - 7 * DAY).map((s) => s.v);
  const share = pre.length ? median(pre) / peakDay.v : 0;
  let klass: EventClass = share >= CLASS_RULE.baselineShare ? "adopted" : "spike";
  if (current === "adopted") klass = "adopted";
  if (klass === "spike" && age >= CLASS_RULE.recheckAtH) {
    const d7 = series.find((s) => at(s.day) === at(peakDay.day) + 7 * DAY);
    if (d7 && d7.v / peakDay.v >= CLASS_RULE.day7Floor) klass = "adopted";
  }
  return klass;
}

/** A new wave (§9.3): a day after the last wave start + 7 d at half the previous peak and twice the 7-day median before it. */
export function newWave(series: readonly AttentionDay[], lastWaveStart: string): string | null {
  const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const start = Date.parse(lastWaveStart);
  const before = series.filter((s) => at(s.day) <= start + 7 * DAY);
  const peak = Math.max(0, ...before.map((s) => s.v));
  if (peak <= 0) return null;
  for (const s of series) {
    if (at(s.day) <= start + 7 * DAY) continue;
    const prior = series.filter((x) => at(x.day) < at(s.day) && at(x.day) >= at(s.day) - 7 * DAY).map((x) => x.v);
    if (prior.length && s.v >= 0.5 * peak && s.v >= 2 * median(prior)) return `${s.day}T00:00:00.000Z`;
  }
  return null;
}

export type LeadEvent = { klass: EventClass; firstByFamily: Partial<Record<RadarFamily, string>>; firstCreatorAt: string | null };
export type LeadRow = { class: EventClass; family: RadarFamily; leads: number[] };

/** Lead time per (class, family): hours from a family's first ping to the first tracked creator post on events with a tracked breakout (§13). */
export function leadTimes(events: readonly LeadEvent[]): LeadRow[] {
  const rows = new Map<string, LeadRow>();
  for (const e of events) {
    if (!e.firstCreatorAt) continue;
    for (const [family, seen] of Object.entries(e.firstByFamily) as [RadarFamily, string][]) {
      const k = `${e.klass}:${family}`;
      const r = rows.get(k) ?? { class: e.klass, family, leads: [] };
      r.leads.push((Date.parse(e.firstCreatorAt) - Date.parse(seen)) / H);
      rows.set(k, r);
    }
  }
  return [...rows.values()].sort((a, b) => a.class.localeCompare(b.class) || a.family.localeCompare(b.family));
}

export const medianOf = median;
