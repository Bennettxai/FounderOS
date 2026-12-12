import { TARGET_AGES_H, X_TARGET_AGES_H } from "../measure/age";
import type { LabPlatform } from "../measure/types";

/** Fixed-age snapshot planner (M03 §6.4, S09; GladOS 04 §4). Plan only: Go starts the run. */

export const THIN_TARGETS_H = [6, 24, 72, 168, 336] as const;
export const X_THIN_TARGETS_H = [1, 6, 24, 48] as const;
export const THIN_AT_PCT = 80;

export type SnapshotPost = {
  id: string;
  platform: LabPlatform;
  postedAt: string | null;
  owned: boolean;
  paused?: boolean;
  reads: readonly { capturedAt: string }[];
};

export type DueRead = { postId: string; platform: LabPlatform; targetH: number; ageH: number };

export type SnapshotPlan = {
  reads: { platform: LabPlatform; posts: DueRead[] }[];
  thinned: boolean;
  stopped: boolean;
  skipped: { reason: "cap" | "paused"; platform: LabPlatform }[];
};

/** under 3 h: 0.25 / 0.25; 3 h to 72 h: 0.5 / max(1, 0.1 t); 7 d and 14 d: 2 / 3. */
export function tolerance(targetH: number): { pre: number; post: number } {
  if (targetH < 3) return { pre: 0.25, post: 0.25 };
  if (targetH <= 72) return { pre: 0.5, post: Math.max(1, 0.1 * targetH) };
  return { pre: 2, post: 3 };
}

const hours = (from: string, to: Date | string) => ((typeof to === "string" ? Date.parse(to) : to.getTime()) - Date.parse(from)) / 3_600_000;

export function targetsFor(platform: LabPlatform, thin: boolean): readonly number[] {
  if (platform === "twitter") return thin ? X_THIN_TARGETS_H : X_TARGET_AGES_H;
  return thin ? THIN_TARGETS_H : TARGET_AGES_H;
}

/**
 * A (post, target) pair is due at tick T when the post is owned and not
 * paused, its age at T is inside [target - pre, target + post], no read
 * already sits within `post` of the target, and target <= 336 h (X: nothing
 * past 48 h of age).
 */
export function dueReads(posts: readonly SnapshotPost[], now: Date, opts: { thin?: boolean } = {}): DueRead[] {
  const out: DueRead[] = [];
  for (const p of posts) {
    if (!p.owned || p.paused || !p.postedAt) continue;
    const age = hours(p.postedAt, now);
    if (age < 0) continue;
    // X shows a post for 48 hours: no read is planned past it (04 §3.8).
    if (p.platform === "twitter" && age > 48) continue;
    const readAges = p.reads.map((r) => hours(p.postedAt as string, r.capturedAt));
    for (const t of targetsFor(p.platform, Boolean(opts.thin))) {
      const tol = tolerance(t);
      if (age < t - tol.pre || age > t + tol.post) continue;
      if (readAges.some((a) => Math.abs(a - t) <= tol.post)) continue;
      out.push({ postId: p.id, platform: p.platform, targetH: t, ageH: Math.round(age * 1000) / 1000 });
    }
  }
  return out;
}

/** Groups due reads per platform; thins at the line's thin_at_pct and stops at 100 %. */
export function planSnapshots(posts: readonly SnapshotPost[], now: Date, line: { usedCents: number; capCents: number; thinAtPct?: number }): SnapshotPlan {
  const pct = line.capCents > 0 ? (100 * line.usedCents) / line.capCents : 100;
  const stopped = pct >= 100;
  const thinned = !stopped && pct >= (line.thinAtPct ?? THIN_AT_PCT);
  const skipped: SnapshotPlan["skipped"] = [];
  if (stopped) {
    for (const pl of new Set(posts.filter((p) => p.owned).map((p) => p.platform))) skipped.push({ reason: "cap", platform: pl });
    return { reads: [], thinned: false, stopped: true, skipped };
  }
  for (const p of posts) if (p.owned && p.paused && !skipped.some((s) => s.platform === p.platform)) skipped.push({ reason: "paused", platform: p.platform });
  const due = dueReads(posts, now, { thin: thinned });
  const byPlatform = new Map<LabPlatform, DueRead[]>();
  for (const d of due) byPlatform.set(d.platform, [...(byPlatform.get(d.platform) ?? []), d]);
  return { reads: [...byPlatform.entries()].map(([platform, ps]) => ({ platform, posts: ps })), thinned, stopped: false, skipped };
}
