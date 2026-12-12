import { computeMeasures, type LabMeasure } from "../measure/compute";
import { median } from "../measure/stats";
import { windowFor, type Window } from "../radar/windows";
import { LAB_COPY } from "./copy";
import { agoText, num, ratioText } from "./format";
import type { Frame, Mode, PostCard } from "./types";
import type { LabWorld, WorldEvent, WorldPost } from "./world";

const DAY = 86_400_000;

/** Measures, computed when the world doesn't carry them (fixtures, tests). */
export function measuresOf(w: LabWorld): Map<string, LabMeasure> {
  const list =
    w.measures ??
    computeMeasures({
      asOf: w.asOf,
      posts: w.posts.map((p) => ({ id: p.id, sourceId: p.sourceId, platform: p.platform, contentType: p.contentType, postedAt: p.postedAt, owned: p.owned, exoReason: p.exoReason, reads: p.reads })),
      followers: new Map(w.sources.map((s) => [s.id, s.followers])),
    }).measures;
  return new Map(list.map((m) => [m.postId, m]));
}

export function withinDays(iso: string, asOf: string, days: number, offsetDays = 0): boolean {
  const t = Date.parse(iso);
  const end = Date.parse(asOf) - offsetDays * DAY;
  return t <= end && t > end - days * DAY;
}

/** The mode (M03 §3.11): not_configured, empty, degraded, running, thin, ready. */
export function modeOf(w: LabWorld, measures: Map<string, LabMeasure>): Mode {
  if (!w.configured.apify) return { state: "not_configured", banner: LAB_COPY.banner.not_configured, body: LAB_COPY.banner.not_configured_body, provider: "apify", setup: "/connections#apify" };
  if (w.sources.length === 0) return { state: "empty", banner: LAB_COPY.banner.empty, body: null, provider: null, setup: "?setup=sources" };
  if (w.degraded) return { state: "degraded", banner: LAB_COPY.banner.degraded(w.degraded.provider), body: w.degraded.message, provider: w.degraded.provider, setup: w.degraded.setup };
  if (w.activeRun) return { state: "running", banner: null, body: null, provider: null, setup: null };
  const judged = [...measures.values()].filter((m) => m.ratio !== null && m.baselineN >= 5).length;
  if (w.posts.length === 0 || judged < Math.max(5, w.posts.length / 2)) return { state: "thin", banner: LAB_COPY.banner.thin, body: null, provider: null, setup: null };
  return { state: "ready", banner: null, body: null, provider: null, setup: null };
}

export function windowOf(e: WorldEvent, asOf: string): Window {
  return windowFor({ klass: e.klass, opensAt: e.opensAt, coveredCreators: e.coveredCreators, activeTrackedCreators: e.activeTracked }, asOf);
}

export function frameOf(w: LabWorld, measures: Map<string, LabMeasure>): Frame {
  return {
    synced_at: w.syncedAt,
    synced_text: LAB_COPY.synced(agoText(w.syncedAt, w.asOf)),
    mode: modeOf(w, measures),
    open_windows: w.events.filter((e) => !e.dismissed && e.status === "confirmed" && windowOf(e, w.asOf).state !== "closed").length,
    open_ideas: w.configured.apify ? w.ideas.filter((i) => i.state === "open").length : null,
    graded_month: w.configured.apify ? w.predictions.filter((p) => !p.voided && p.postId && withinDays(p.frozenAt, w.asOf, 30)).length : null,
    checklist_done: w.checklist.firstRunConfirmed,
    dry: w.dry,
    active_run: w.activeRun ? { run_id: w.activeRun.id, state: w.activeRun.state } : null,
  };
}

export function readState(m: LabMeasure | undefined, p: WorldPost, asOf: string): string {
  const age = (Date.parse(asOf) - Date.parse(p.postedAt)) / 3_600_000;
  if (age < 6) return "too new";
  if (!m || m.ratio === null) return m && m.baselineN < 5 ? "no baseline yet" : "not read yet";
  return `judged at ${m.judgeAgeH}h`;
}

export function creatorOf(w: LabWorld, p: WorldPost): string {
  return w.sources.find((s) => s.id === p.sourceId)?.handle ?? "unknown";
}

export function postCard(w: LabWorld, p: WorldPost, m: LabMeasure | undefined): PostCard {
  const n = m?.baselineN ?? 0;
  const ratio = num(m?.ratio ?? null, m ? n : 0, ratioText, { lo: m?.ratioLo ?? null, hi: m?.ratioHi ?? null });
  const reads = [...p.reads].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt)).filter((r) => Date.parse(r.capturedAt) <= Date.parse(w.asOf));
  return {
    id: p.id,
    platform: p.platform,
    creator: creatorOf(w, p),
    caption: p.caption.slice(0, 280),
    thumb_url: p.thumbUrl,
    post_url: p.postUrl,
    owned: p.owned,
    ratio,
    interval_text: ratio.value !== null && m?.ratioLo != null && m?.ratioHi != null ? `90% interval ${ratioText(m.ratioLo)} to ${ratioText(m.ratioHi)}` : null,
    read_state: readState(m, p, w.asOf),
    dual_high: m?.dualHigh ?? false,
    is_breakout: m?.isBreakout ?? false,
    volatility_class: m?.volatilityClass ?? null,
    quadrant: m?.quadrant ?? null,
    spark: reads.map((r) => r.views ?? 0),
    posted_at: p.postedAt,
  };
}

export function medianOrNull(xs: number[]): number | null {
  return xs.length ? median(xs) : null;
}

/** Screen context: route, ids, and a summary clipped to 4,000 characters (§7.5). */
export function contextOf(route: string, ids: string[], parts: (string | null | undefined)[]) {
  let summary = parts.filter(Boolean).join(" ");
  if (summary.length > 4000) summary = `${summary.slice(0, 3997)}...`;
  return { route, ids: ids.slice(0, 50), summary };
}

export const DAYS_MS = DAY;
