/**
 * "Watch it grow" (W07 §5.7), the pure half: the timeline as replay items,
 * the frame at a time, the playback length and the clock. The stage drives
 * the engine from these; the bar shows them.
 *
 * - A skill appears at `appeared_at` (coalesce(origin_created_at,
 *   created_at)) and leaves at `archived_at`.
 * - The union of every timeline skill is laid out once, so nothing visible
 *   moves while the replay plays.
 * - Length at 1x: clamp(skills x 150 ms, 6 s, 40 s); 2x and 4x divide it.
 */
import type { GraphNode, GraphPayload } from '@/graph/types';
import { TREE_KIND, type SkillsScene } from './scene';

export type TimelineItem = { slug: string; name: string; domain: string; group: string; appeared_at: string; approx: boolean; archived_at: string | null };
export type Timeline = { items: TimelineItem[]; first_at: string | null; now: string; truncated: boolean };
export type ReplayItem = { slug: string; name: string; domain: string; group: string; appeared: number; archived: number | null; approx: boolean };
export type ReplaySpeed = 1 | 2 | 4;

export const REPLAY = { perSkill: 150, min: 6000, max: 40000, crowd: 6, crowdWindow: 250, minDur: 120, scrubHz: 10, crossfade: 300 } as const;

export function replayItems(t: Timeline): ReplayItem[] {
  return t.items
    .map((i) => ({ slug: i.slug, name: i.name, domain: i.domain || 'General', group: i.group || 'General', appeared: Date.parse(i.appeared_at), archived: i.archived_at ? Date.parse(i.archived_at) : null, approx: i.approx }))
    .filter((i) => Number.isFinite(i.appeared))
    .sort((a, b) => a.appeared - b.appeared || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Playback length at 1x (ms). */
export function replayLength(skills: number): number {
  return Math.min(REPLAY.max, Math.max(REPLAY.min, skills * REPLAY.perSkill));
}

/** The replay's date range: the first appearance to the timeline's now. */
export function replayRange(items: ReplayItem[], now: number): { start: number; end: number } {
  const start = items.length ? items[0].appeared : now;
  return { start, end: Math.max(start + 1, now) };
}

/** The skills shown at date t: appeared at or before t, and not yet archived. */
export function frameAt(items: ReplayItem[], t: number): Set<string> {
  const out = new Set<string>();
  for (const i of items) if (i.appeared <= t && (i.archived === null || t < i.archived)) out.add(i.slug);
  return out;
}

/** Date at playback progress p (0..1). */
export function dateAt(range: { start: number; end: number }, p: number): number {
  return range.start + Math.min(1, Math.max(0, p)) * (range.end - range.start);
}

/** Playback progress at date t. */
export function progressAt(range: { start: number; end: number }, t: number): number {
  return Math.min(1, Math.max(0, (t - range.start) / (range.end - range.start)));
}

/**
 * The union payload the replay lays out: one skill node per timeline item
 * (archived ones too), placed by its own domain and group. Status and
 * dependencies come from the live payload where the skill is still there.
 */
export function unionPayload(items: ReplayItem[], live: Pick<GraphPayload, 'nodes'> | null): Pick<GraphPayload, 'nodes' | 'edges'> {
  const liveBySlug = new Map<string, GraphNode>();
  for (const n of live?.nodes ?? []) if (n.kind === 'skill') liveBySlug.set(String(n.data.slug ?? n.label), n);
  const nodes: GraphNode[] = items.map((i) => {
    const l = liveBySlug.get(i.slug);
    return {
      id: `skill:${i.slug}@replay`,
      kind: 'skill',
      label: i.name,
      status: l && l.status !== 'archived' ? l.status : 'live',
      data: { slug: i.slug, name: i.name, domain: i.domain, group_name: i.group, group: `${i.domain}/${i.group}`, depth: l ? Number(l.data.depth ?? 0) : 0, builds_on: l?.data.builds_on ?? [], appeared_at: new Date(i.appeared).toISOString(), approx: i.approx },
    };
  });
  return { nodes, edges: [] };
}

/** Month marks for the scrubber: the first of each month inside the range, as progress (0..1) with a short label. */
export function monthMarks(range: { start: number; end: number }, max = 24): { value: number; label: string }[] {
  const out: { value: number; label: string }[] = [];
  const d = new Date(range.start);
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const all: number[] = [];
  while (d.getTime() < range.end) {
    all.push(d.getTime());
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  const step = Math.max(1, Math.ceil(all.length / max));
  all.forEach((t, k) => {
    if (k % step) return;
    const m = new Date(t);
    const label = m.getUTCMonth() === 0 ? String(m.getUTCFullYear()) : m.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    out.push({ value: Math.round(progressAt(range, t) * 1000) / 1000, label });
  });
  return out;
}

/** "12 Mar 2026". */
export function dateLabel(t: number): string {
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Which instances the replay shows for a set of shown slugs: a leaf when its
 * skill is shown, a seat or group when any leaf under it is, the core always.
 * Positions never depend on it: the union is laid out once.
 */
export function replayVisible(scene: SkillsScene, shown: Set<string>): Uint8Array {
  const n = scene.kind.length;
  const out = new Uint8Array(n);
  const seatOn = new Set<number>();
  const groupOn = new Set<string>();
  for (let i = 0; i < n; i++) {
    const lf = scene.leaf[i];
    if (lf && shown.has(lf.slug)) {
      out[i] = 1;
      seatOn.add(scene.seat[i]);
      groupOn.add(`${scene.seat[i]}/${scene.group[i]}`);
    }
  }
  for (let i = 0; i < n; i++) {
    const k = scene.kind[i];
    if (k === TREE_KIND.core) out[i] = 1;
    else if (k === TREE_KIND.seat) out[i] = seatOn.has(scene.seat[i]) ? 1 : 0;
    else if (k === TREE_KIND.group) out[i] = groupOn.has(`${scene.seat[i]}/${scene.group[i]}`) ? 1 : 0;
  }
  return out;
}
