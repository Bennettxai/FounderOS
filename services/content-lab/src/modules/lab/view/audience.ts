import { DAYS_MS } from "./common";
import type { AudienceView } from "./types";
import type { LabWorld } from "./world";

/**
 * The audience read for Home (W10-29, W04's ask): one row per owned account
 * with its followers, a 30-day series from creator_snapshots (oldest first,
 * one value per day: that day's last reading) and the change across the
 * series. Anything not read is null, never 0.
 */
export function buildAudience(w: LabWorld): AudienceView {
  const asOfMs = Date.parse(w.asOf);
  const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const days = Array.from({ length: 30 }, (_, i) => dayKey(asOfMs - (29 - i) * DAYS_MS));
  const rows = w.sources
    .filter((s) => s.kind === "owned")
    .map((s) => {
      const reads = s.followers.filter((f) => Date.parse(f.capturedAt) <= asOfMs && Number.isFinite(f.followers)).sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
      const byDay = new Map<string, number>();
      for (const r of reads) byDay.set(r.capturedAt.slice(0, 10), Math.round(r.followers));
      const series = days.map((d) => byDay.get(d) ?? null);
      const known = series.filter((x): x is number => x !== null);
      const first = known[0];
      const last = known[known.length - 1];
      const delta = known.length >= 2 && first > 0 ? Math.round(((last - first) / first) * 1000) / 10 : null;
      return {
        source_id: s.id,
        platform: s.platform,
        handle: `@${s.handle.replace(/^@/, "")}`,
        followers: reads.length ? Math.round(reads[reads.length - 1].followers) : null,
        series,
        delta_pct: delta,
      };
    })
    .sort((a, b) => (a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : a.handle < b.handle ? -1 : 1));
  return { as_of: w.asOf, rows };
}
