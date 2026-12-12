/**
 * The topic tide (M03 §3.5): CINTEL's own trend detection (`scoring`,
 * shared/utils/trend-detection) over analysed posts, read as of the world's
 * clock. detectTrends counts days back from `Date.now()`; shifting every
 * post by the whole days between asOf and now asks it the same question as of `asOf`, so views
 * stay pure and fixtures stay deterministic.
 */
import { detectTrends } from "../../../shared/utils/trend-detection";

export type TidePost = { id: string; platform: string; postedAt: string; topics: readonly string[] };
export type Tide = { weeks: string[]; series: { topic: string; values: number[] }[]; velocity: Record<string, "rising" | "peaking" | "declining"> };

const DAY = 86_400_000;

export function cintelTide(posts: readonly TidePost[], asOf: string, weeks = 12, nowMs = Date.now()): Tide {
  const days = weeks * 7;
  // Whole days, so each post lands in the same day bucket whatever the wall clock reads.
  const shift = (Math.floor(nowMs / DAY) - Math.floor(Date.parse(asOf) / DAY)) * DAY;
  const trends = detectTrends(
    posts.filter((p) => p.topics.length > 0).map((p) => {
      const at = new Date(Date.parse(p.postedAt) + shift).toISOString();
      return { id: p.id, platform: p.platform, posted_at: at, created_at: at, topics: [...p.topics] };
    }),
    days,
  );
  const asOfMs = Date.parse(asOf);
  // Week labels: the first day of each 7-day block ending on asOf's day.
  const labels = Array.from({ length: weeks }, (_, i) => new Date(asOfMs - (days - 1 - i * 7) * DAY).toISOString().slice(0, 10));
  const series = trends
    .map((t) => ({ topic: t.topic, values: labels.map((_, i) => t.daily_counts.slice(i * 7, i * 7 + 7).reduce((a, b) => a + b, 0)) }))
    .sort((a, b) => b.values.reduce((x, y) => x + y, 0) - a.values.reduce((x, y) => x + y, 0) || a.topic.localeCompare(b.topic))
    .slice(0, 8);
  const keep = new Set(series.map((s) => s.topic));
  return { weeks: series.length ? labels : [], series, velocity: Object.fromEntries(trends.filter((t) => keep.has(t.topic)).map((t) => [t.topic, t.velocity])) };
}
