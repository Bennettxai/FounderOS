import type { Epoch, LabPlatform, MetricBasis, MetricRead, Surface } from "./types";

/** YouTube changed how Shorts views count on this date; baselines never cross it. */
export const SHORTS_EPOCH = "2025-03-31T00:00:00Z";

/** contentType per platform mapped to a surface (YouTube video is long, short is short). */
export function surfaceOf(p: { platform: LabPlatform; contentType: string | null }): Surface {
  const ct = (p.contentType ?? "").toLowerCase();
  if (p.platform === "youtube") return ct === "short" || ct === "shorts" ? "short" : "long";
  if (ct === "reel" || ct === "image" || ct === "carousel" || ct === "text" || ct === "short") return ct as Surface;
  if (p.platform === "twitter" || p.platform === "linkedin") return ct === "video" ? "video" : "text";
  if (p.platform === "tiktok") return "short";
  return "video";
}

export function epochOf(p: { platform: LabPlatform; contentType: string | null; postedAt: string }): Epoch {
  if (p.platform === "youtube" && surfaceOf(p) === "short" && Date.parse(p.postedAt) < Date.parse(SHORTS_EPOCH)) {
    return "yt_shorts_pre_2025_03_31";
  }
  return "current";
}

/** The baseline cell: source, surface, epoch. Never a dissected field (04 §3.2). */
export function cellKey(p: { sourceId: string; platform: LabPlatform; contentType: string | null; postedAt: string }): string {
  return `${p.sourceId}|${surfaceOf(p)}|${epochOf(p)}`;
}

/** X action score, a proxy: 0.5 likes + 1 reposts + 5 replies + 5 quotes. Null when nothing is reported. */
export function xActionScore(m: { likes: number | null; shares: number | null; comments: number | null; quotes?: number | null }): number | null {
  const parts = [m.likes, m.shares, m.comments, m.quotes ?? null];
  if (parts.every((v) => v === null || v === undefined)) return null;
  return 0.5 * (m.likes ?? 0) + 1 * (m.shares ?? 0) + 5 * (m.comments ?? 0) + 5 * (m.quotes ?? 0);
}

/** The value a breakout is judged on, per platform (04 §3.8). */
export function metricBasis(platform: LabPlatform, m: MetricRead): { basis: MetricBasis; value: number | null } {
  if (platform === "linkedin") {
    const parts = [m.likes, m.comments, m.shares];
    if (parts.every((v) => v === null)) return { basis: "li_reactions", value: null };
    return { basis: "li_reactions", value: (m.likes ?? 0) + (m.comments ?? 0) + (m.shares ?? 0) };
  }
  if (platform === "twitter" && (m.views === null || m.views === undefined)) {
    return { basis: "x_action", value: xActionScore(m) };
  }
  return { basis: "views", value: m.views };
}

/** TikTok shares and saves per view; other platforms leave saves null (honest or absent). */
export function perView(m: { views: number | null; shares: number | null; saves: number | null }): {
  sharesPerView: number | null;
  savesPerView: number | null;
} {
  if (!m.views || m.views <= 0) return { sharesPerView: null, savesPerView: null };
  return {
    sharesPerView: m.shares === null ? null : m.shares / m.views,
    savesPerView: m.saves === null ? null : m.saves / m.views,
  };
}

/** Depth: (likes + comments + saves) / views; null without views. */
export function depthOf(m: MetricRead): number | null {
  if (!m.views || m.views <= 0) return null;
  return ((m.likes ?? 0) + (m.comments ?? 0) + (m.saves ?? 0)) / m.views;
}

export function platformNote(platform: LabPlatform, basis: MetricBasis, epoch: Epoch): string | null {
  if (basis === "x_action") return "X action score, a proxy: link shares, DM shares and negative signals are not public";
  if (basis === "li_reactions") return "Judged on reactions, LinkedIn shows no views";
  if (epoch === "yt_shorts_pre_2025_03_31") return "Counted under YouTube's old Shorts view rule";
  if (platform === "twitter") return "X stops showing posts after 48 hours, so the Lab stops reading them too";
  return null;
}
