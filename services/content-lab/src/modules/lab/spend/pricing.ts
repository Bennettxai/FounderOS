import { APIFY_ACTORS } from "../../scraping/apify.service";
import type { LabPlatform } from "../measure/types";

/**
 * Apify published event prices (USD per result) read 2026-10-11 by GladOS
 * (09 §1.2, decision C21), FREE and STARTER tiers. Instagram detailed data
 * bills two events ($2.70 / $2.30 per 1,000). X bills 50 results per query
 * at least. lab_pricing rows override these when present.
 */
export type Tier = "free" | "starter";
export const DEFAULT_PRICES: Record<LabPlatform, { perItem: Record<Tier, number>; perRun: number; minItems: number }> = {
  instagram: { perItem: { free: 2.7 / 1000, starter: 2.3 / 1000 }, perRun: 0, minItems: 0 },
  tiktok: { perItem: { free: 3.7 / 1000, starter: 3.0 / 1000 }, perRun: 0.001, minItems: 0 },
  youtube: { perItem: { free: 4.0 / 1000, starter: 3.0 / 1000 }, perRun: 0, minItems: 0 },
  linkedin: { perItem: { free: 2.0 / 1000, starter: 2.0 / 1000 }, perRun: 0.00005, minItems: 0 },
  twitter: { perItem: { free: 0.4 / 1000, starter: 0.4 / 1000 }, perRun: 0, minItems: 50 },
  facebook: { perItem: { free: 2.0 / 1000, starter: 2.0 / 1000 }, perRun: 0, minItems: 0 },
};
export const PRICE_SOURCE = "Apify published event prices, read 2026-10-11 (GladOS 09 §1.2)";

export type PlanItem = { platform: LabPlatform; items: number; runs: number };
export type PlanEstimate = {
  line: string;
  kind: string;
  items: number;
  est_usd: { low: number; point: number; high: number };
  thinned: boolean;
  skipped: { reason: string; platform: string }[];
  price_source: string;
  calibration: number;
};

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** est = sum(items x price + runs x start fee), times the line's calibration; band -15 % / +25 %. */
export function estimate(line: string, kind: string, plan: readonly PlanItem[], opts: { tier?: Tier; calibration?: number; thinned?: boolean; skipped?: PlanEstimate["skipped"]; prices?: typeof DEFAULT_PRICES; minutes?: number; perMinute?: number } = {}): PlanEstimate {
  const tier = opts.tier ?? "free";
  const prices = opts.prices ?? DEFAULT_PRICES;
  let usd = 0;
  let items = 0;
  for (const p of plan) {
    const pr = prices[p.platform];
    const billed = Math.max(p.items, pr.minItems * p.runs);
    usd += billed * pr.perItem[tier] + p.runs * pr.perRun;
    items += p.items;
  }
  if (opts.minutes !== undefined) usd += opts.minutes * (opts.perMinute ?? 0.006);
  const c = opts.calibration && opts.calibration > 0 ? opts.calibration : 1;
  const point = usd * c;
  return { line, kind, items, est_usd: { low: round4(point * 0.85), point: round4(point), high: round4(point * 1.25) }, thinned: Boolean(opts.thinned), skipped: opts.skipped ?? [], price_source: PRICE_SOURCE, calibration: c };
}

/** Calibration: EWMA of actual over estimate (alpha 0.3), kept in lab_priors `calib:<line>`. */
export function calibrate(prev: number | null, actual: number, estimated: number): number {
  if (estimated <= 0) return prev ?? 1;
  const sample = actual / estimated;
  return prev === null ? sample : 0.7 * prev + 0.3 * sample;
}

export const actorFor = (p: LabPlatform) => APIFY_ACTORS[p].actorId;
