import { BASELINE_AGES_H, judgeAge, matureAge, targetAges, valueAtAge, ageHours, type BasisSnap } from "./age";
import { baselineConfidence, growthOffsets, isBreakout, PROJECTED_MIN_OFFSET_N, type GrowthOffset } from "./breakout";
import { isDualHigh, nicheBaseline, quadrantOf } from "./dualhigh";
import { ebBaseline, fitEb, judge, type EbCell, type EbFit } from "./eb";
import { detectStepJump } from "./exogenous";
import { cellKey, depthOf, epochOf, metricBasis, perView, surfaceOf } from "./platform";
import { median, robustSd } from "./stats";
import { dailyCumulative, peakDayShare, trajectoryClass } from "./trajectory";
import type { Confidence, LabPlatform, MeasurePost, MetricBasis, Quadrant, Surface, TrajectoryClass, VolatilityClass } from "./types";
import { volatilityClass } from "./volatility";

export const MEASURE_VERSION = "measure-v2";
const DAY_MS = 86_400_000;
const SAMPLE_DAYS = 90;
const SAMPLE_MAX = 30;

export type FollowerRead = { capturedAt: string; followers: number };

export type AgeEntry = { y: number; ratio: number | null; lo: number | null; hi: number | null; z: number | null; n: number; how: string };

/** One lab_measures row (M03 §4.2 _fos_02_measure). */
export type LabMeasure = {
  postId: string;
  measureVersion: string;
  judgeAgeH: number | null;
  ratio: number | null;
  ratioLo: number | null;
  ratioHi: number | null;
  robustZ: number | null;
  confidence: Confidence;
  baselineSource: "matched" | "projected" | null;
  baselineN: number;
  volatility: number | null;
  volatilityClass: VolatilityClass | null;
  maxOverMedian: number | null;
  nicheRatio: number | null;
  nicheN: number;
  dualHigh: boolean;
  isBreakout: boolean;
  depth: number | null;
  sharesPerView: number | null;
  savesPerView: number | null;
  trajectoryClass: TrajectoryClass | null;
  exoAuto: boolean;
  quadrant: Quadrant | null;
  basis: MetricBasis;
  ages: Record<string, AgeEntry>;
  computedAt: string;
};

export type ComputeResult = {
  measures: LabMeasure[];
  fits: EbFit[];
  offsets: GrowthOffset[];
  summary: { posts: number; measured: number; breakouts: number; dualHigh: number; projected: number; fits: number };
};

type Prepared = {
  post: MeasurePost;
  platform: LabPlatform;
  surface: Surface;
  cell: string;
  postedMs: number;
  basis: MetricBasis;
  snaps: BasisSnap[];
  ages: Map<number, number>; // age -> y
  ageNowH: number;
};

/** Followers as of a moment: the newest snapshot at or before it (leakage guard 6.2). */
export function followersAsOf(reads: readonly FollowerRead[] | undefined, at: string): number | null {
  if (!reads?.length) return null;
  const t = Date.parse(at);
  let best: FollowerRead | null = null;
  for (const r of reads) if (Date.parse(r.capturedAt) <= t && (!best || Date.parse(r.capturedAt) > Date.parse(best.capturedAt))) best = r;
  return best ? best.followers : null;
}

/**
 * Recomputes every measure as of asOf (pure: no clock, no I/O). Only reads
 * captured at or before asOf and posts posted before it are seen, so a
 * backtest at an earlier asOf cannot see the future (04 §6 leakage guards).
 */
export function computeMeasures(input: { asOf: string; posts: readonly MeasurePost[]; followers?: ReadonlyMap<string, readonly FollowerRead[]> }): ComputeResult {
  const { asOf } = input;
  const asOfMs = Date.parse(asOf);
  const prepared: Prepared[] = [];
  for (const post of input.posts) {
    if (Date.parse(post.postedAt) > asOfMs) continue;
    const reads = post.reads.filter((r) => Date.parse(r.capturedAt) <= asOfMs && ageHours(post.postedAt, r.capturedAt) > 0);
    let basis: MetricBasis = post.platform === "linkedin" ? "li_reactions" : "views";
    const snaps: BasisSnap[] = reads.map((r) => {
      const b = metricBasis(post.platform, r);
      basis = b.basis;
      return { capturedAt: r.capturedAt, basis: b.value };
    });
    const ages = new Map<number, number>();
    const wanted = new Set<number>([...BASELINE_AGES_H, ...targetAges(post.platform)]);
    for (const a of wanted) {
      const v = valueAtAge(snaps, post.postedAt, a, asOf, post.platform);
      if (v) ages.set(a, v.y);
    }
    prepared.push({
      post,
      platform: post.platform,
      surface: surfaceOf(post),
      cell: cellKey(post),
      postedMs: Date.parse(post.postedAt),
      basis,
      snaps,
      ages,
      ageNowH: ageHours(post.postedAt, asOf),
    });
  }

  const byCell = new Map<string, Prepared[]>();
  for (const p of prepared) byCell.set(p.cell, [...(byCell.get(p.cell) ?? []), p]);
  for (const list of byCell.values()) list.sort((a, b) => b.postedMs - a.postedMs);

  const offsets = growthOffsets(
    prepared.map((p) => ({ platform: p.platform, surface: p.surface, ages: Object.fromEntries(p.ages) })),
    matureAge,
  );
  const offsetFor = (pl: LabPlatform, s: Surface, a: number) => offsets.find((o) => o.platform === pl && o.surface === s && o.ageH === a);

  // Sample for target t at age a: same cell, earlier, within 90 days, newest 30.
  const sampleFor = (t: Prepared, a: number): number[] => {
    const out: number[] = [];
    for (const p of byCell.get(t.cell) ?? []) {
      if (p.postedMs >= t.postedMs || p.postedMs < t.postedMs - SAMPLE_DAYS * DAY_MS) continue;
      const y = p.ages.get(a);
      if (y !== undefined) out.push(y);
      if (out.length >= SAMPLE_MAX) break;
    }
    return out;
  };

  // EB fits per platform x surface x age, from each cell's newest sample.
  const fits = new Map<string, EbFit>();
  const fitKey = (pl: LabPlatform, s: Surface, a: number) => `eb:${pl}:${s}:${a}`;
  const fitFor = (pl: LabPlatform, s: Surface, a: number): EbFit => {
    const k = fitKey(pl, s, a);
    const hit = fits.get(k);
    if (hit) return hit;
    const cells: EbCell[] = [];
    for (const list of byCell.values()) {
      const head = list[0];
      if (!head || head.platform !== pl || head.surface !== s) continue;
      const ys = list.filter((p) => asOfMs - p.postedMs <= SAMPLE_DAYS * DAY_MS).map((p) => p.ages.get(a)).filter((y): y is number => y !== undefined).slice(0, SAMPLE_MAX);
      if (ys.length < 5) continue;
      const sd = robustSd(ys);
      const f = followersAsOf(input.followers?.get(head.post.sourceId), head.post.postedAt);
      cells.push({ m: median(ys), s2: sd * sd, n: ys.length, logF: f === null ? null : Math.log10(Math.max(f, 1)) });
    }
    const fit = fitEb(cells, k);
    fits.set(k, fit);
    return fit;
  };

  const measures: LabMeasure[] = [];
  const pre: { p: Prepared; m: LabMeasure }[] = [];
  for (const t of prepared) {
    const a = judgeAge(t.ageNowH, t.platform);
    const ageEntries: Record<string, AgeEntry> = {};
    const logF = (() => {
      const f = followersAsOf(input.followers?.get(t.post.sourceId), t.post.postedAt);
      return f === null ? null : Math.log10(Math.max(f, 1));
    })();
    let head: { ratio: number | null; lo: number | null; hi: number | null; z: number | null; n: number; source: "matched" | "projected" | null; hasPrior: boolean } = {
      ratio: null, lo: null, hi: null, z: null, n: 0, source: null, hasPrior: false,
    };
    for (const age of new Set<number>([...BASELINE_AGES_H, ...(a !== null ? [a] : [])])) {
      const y = t.ages.get(age);
      if (y === undefined || age > t.ageNowH) continue;
      let sample = sampleFor(t, age);
      let source: "matched" | "projected" = "matched";
      let extra = 0;
      if (sample.length < 5) {
        const mature = matureAge(t.platform);
        const off = offsetFor(t.platform, t.surface, age);
        const matureSample = sampleFor(t, mature);
        if (off && off.n >= PROJECTED_MIN_OFFSET_N && matureSample.length >= 5) {
          sample = matureSample.map((v) => v - off.c);
          source = "projected";
          extra = (1.5708 * off.sd * off.sd) / off.n;
        }
      }
      const eb = ebBaseline(sample, fitFor(t.platform, t.surface, age), logF, extra);
      const j = eb ? judge(y, eb) : null;
      ageEntries[String(age)] = { y, ratio: j?.ratio ?? null, lo: j?.lo ?? null, hi: j?.hi ?? null, z: j?.z ?? null, n: sample.length, how: eb ? source : "no_baseline" };
      if (age === a && eb && j) head = { ratio: j.ratio, lo: j.lo, hi: j.hi, z: j.z, n: eb.n, source, hasPrior: eb.hasPrior };
    }

    // Volatility: s~ at 24 h, else 168 h, else 336 h.
    let vol: number | null = null;
    let mom: number | null = null;
    for (const age of [24, 168, 336]) {
      const s = sampleFor(t, age);
      if (s.length >= 5) {
        const eb = ebBaseline(s, fitFor(t.platform, t.surface, age), logF);
        if (eb) {
          vol = eb.sTilde;
          break;
        }
      }
    }
    const matureS = sampleFor(t, matureAge(t.platform));
    if (matureS.length > 0) mom = 10 ** (Math.max(...matureS) - median(matureS));

    // Niche baseline: tracked posts, same platform x surface, age a, last 90 days.
    let nicheRatio: number | null = null;
    let nicheN = 0;
    if (a !== null && t.ages.has(a)) {
      const vals = prepared
        .filter((p) => !p.post.owned && p.platform === t.platform && p.surface === t.surface && p.post.id !== t.post.id && t.postedMs - p.postedMs <= SAMPLE_DAYS * DAY_MS && p.postedMs <= t.postedMs)
        .map((p) => p.ages.get(a))
        .filter((y): y is number => y !== undefined)
        .map((y) => 10 ** y);
      nicheN = vals.length;
      const nb = nicheBaseline(vals);
      if (nb && nb.median > 0) nicheRatio = 10 ** (t.ages.get(a) as number) / nb.median;
    }

    const latest = [...t.post.reads].filter((r) => Date.parse(r.capturedAt) <= asOfMs).sort((x, y) => Date.parse(y.capturedAt) - Date.parse(x.capturedAt))[0];
    const pv = latest ? perView(latest) : { sharesPerView: null, savesPerView: null };
    const basisAges = t.snaps.filter((s) => s.basis !== null).map((s) => ({ ageH: ageHours(t.post.postedAt, s.capturedAt), basis: s.basis as number }));
    const traj = t.platform === "twitter" || t.ageNowH < 14 * 24 ? null : trajectoryClass(peakDayShare(dailyCumulative(basisAges) ?? []));
    const confidence = baselineConfidence(head.n, head.hasPrior);
    const m: LabMeasure = {
      postId: t.post.id,
      measureVersion: MEASURE_VERSION,
      judgeAgeH: a,
      ratio: head.ratio,
      ratioLo: head.lo,
      ratioHi: head.hi,
      robustZ: head.z,
      confidence,
      baselineSource: head.source,
      baselineN: head.n,
      volatility: vol,
      volatilityClass: vol === null ? null : volatilityClass(vol),
      maxOverMedian: mom,
      nicheRatio,
      nicheN,
      dualHigh: isDualHigh(head.ratio, nicheRatio),
      isBreakout: isBreakout({ ratio: head.ratio, z: head.z, confidence, judgedAgeH: a }),
      depth: latest ? depthOf(latest) : null,
      sharesPerView: t.platform === "tiktok" ? pv.sharesPerView : null,
      savesPerView: t.platform === "tiktok" ? pv.savesPerView : null,
      trajectoryClass: traj,
      exoAuto: detectStepJump(basisAges).flagged,
      quadrant: null,
      basis: t.basis,
      ages: ageEntries,
      computedAt: asOf,
    };
    pre.push({ p: t, m });
  }

  // Quadrants split at niche (tracked) medians of depth and ratio, per platform.
  const splits = new Map<LabPlatform, { depth: number; ratio: number } | null>();
  for (const { p } of pre) {
    if (splits.has(p.platform)) continue;
    const tracked = pre.filter((x) => x.p.platform === p.platform && !x.p.post.owned && x.m.depth !== null && x.m.ratio !== null);
    splits.set(p.platform, tracked.length >= 5 ? { depth: median(tracked.map((x) => x.m.depth as number)), ratio: median(tracked.map((x) => x.m.ratio as number)) } : null);
  }
  for (const x of pre) {
    x.m.quadrant = quadrantOf(x.m.depth, x.m.ratio, splits.get(x.p.platform) ?? null);
    measures.push(x.m);
  }
  void epochOf;
  return {
    measures,
    fits: [...fits.values()],
    offsets,
    summary: {
      posts: prepared.length,
      measured: measures.filter((m) => m.ratio !== null).length,
      breakouts: measures.filter((m) => m.isBreakout).length,
      dualHigh: measures.filter((m) => m.dualHigh).length,
      projected: measures.filter((m) => m.baselineSource === "projected").length,
      fits: fits.size,
    },
  };
}
