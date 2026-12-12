import { rng } from "../measure/stats";

/** Case-control profile per format family (M03 §6.4 M7, GladOS 04 §5). Pure. */

export const FAMILY_MIN_CASES = 8;
export const FAMILY_MIN_CONTROLS = 8;
export const FEATURE_MIN_CASES = 8;
export const FEATURE_MIN_CONTROLS = 3;

export type ProfilePost = {
  id: string;
  family: string;
  isBreakout: boolean;
  quadrant: string | null;
  exo: boolean;
  features: Record<string, string | null>;
};

export type FeatureLift = { feature: string; value: string; cases: number; controls: number; lift: number; lo: number; hi: number; confirmed: boolean; shown: boolean; hiddenReason: string | null };
export type FamilyProfile = { family: string; cases: number; controls: number; gated: boolean; rows: FeatureLift[]; hidden: number };

/** Clickbait (high ratio, low depth) and outside-pushed posts never enter mining. */
export const minesPatterns = (p: ProfilePost) => p.quadrant !== "clickbait" && !p.exo;

/** Controls: non-breakouts sampled with a recorded probability (deterministic seed). */
export function sampleControls(pool: readonly ProfilePost[], want: number, seed = 11): { post: ProfilePost; p: number }[] {
  const candidates = pool.filter((x) => !x.isBreakout && minesPatterns(x));
  const p = candidates.length ? Math.min(1, want / candidates.length) : 0;
  const r = rng(seed);
  return candidates.filter(() => r() < p).map((post) => ({ post, p }));
}

/**
 * Lift of feature=value among cases against controls (odds ratio with a 0.5
 * continuity correction) and its 90 % Woolf interval. A row is shown only
 * with 8 or more cases having the value, 3 or more controls having it and an
 * interval that excludes 1.
 */
export function familyProfile(family: string, cases: readonly ProfilePost[], controls: readonly ProfilePost[]): FamilyProfile {
  const C = cases.filter(minesPatterns);
  const K = controls.filter(minesPatterns);
  const gated = C.length < FAMILY_MIN_CASES || K.length < FAMILY_MIN_CONTROLS;
  if (gated) return { family, cases: C.length, controls: K.length, gated, rows: [], hidden: 0 };
  const values = new Map<string, Set<string>>();
  for (const p of [...C, ...K]) for (const [f, v] of Object.entries(p.features)) if (v !== null) values.set(f, (values.get(f) ?? new Set()).add(v));
  const rows: FeatureLift[] = [];
  for (const [feature, vs] of values) for (const value of vs) {
    const a = C.filter((p) => p.features[feature] === value).length;
    const b = C.length - a;
    const c = K.filter((p) => p.features[feature] === value).length;
    const d = K.length - c;
    const or = ((a + 0.5) * (d + 0.5)) / ((b + 0.5) * (c + 0.5));
    const se = Math.sqrt(1 / (a + 0.5) + 1 / (b + 0.5) + 1 / (c + 0.5) + 1 / (d + 0.5));
    const lo = Math.exp(Math.log(or) - 1.645 * se);
    const hi = Math.exp(Math.log(or) + 1.645 * se);
    const reasons: string[] = [];
    if (a < FEATURE_MIN_CASES) reasons.push("cases");
    if (c < FEATURE_MIN_CONTROLS) reasons.push("controls");
    if (lo <= 1 && hi >= 1) reasons.push("interval");
    const shown = reasons.length === 0;
    rows.push({ feature, value, cases: a, controls: c, lift: or, lo, hi, confirmed: shown && lo > 1.5, shown, hiddenReason: shown ? null : reasons.join(",") });
  }
  rows.sort((x, y) => y.lift - x.lift);
  return { family, cases: C.length, controls: K.length, gated, rows: rows.filter((r) => r.shown), hidden: rows.filter((r) => !r.shown && r.cases >= FEATURE_MIN_CASES).length };
}

/** Readiness date for a gated family at the recent breakout pace (GateEta). */
export function gateEta(cases: number, casesPerWeek: number, asOf: string): string | null {
  if (cases >= FAMILY_MIN_CASES) return null;
  if (casesPerWeek <= 0) return null;
  const weeks = (FAMILY_MIN_CASES - cases) / casesPerWeek;
  return new Date(Date.parse(asOf) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);
}
