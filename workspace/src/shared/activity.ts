/**
 * What the agents did lately, from FounderOS `GET /api/agents/activity`: runs,
 * chat replies and broadcast replies, newest first (root lib/agents/activity.ts
 * builds the feed; desktop/ cannot import it). Read-only, and extra: the
 * BUILD canvas draws without it and says when it could not be read.
 */
import { z } from 'zod';

// Lenient on `kind` so a new kind on the mini cannot blank the feed.
export const ActivityEventSchema = z.object({
  kind: z.string().default('run'),
  agentId: z.string().min(1),
  at: z.string().default(''),
  summary: z.string().default(''),
  /** How a run or broadcast reply ended. Chat replies carry no verdict. */
  ok: z.boolean().optional(),
});

export const ActivityResponseSchema = z.object({ events: z.array(ActivityEventSchema) });

export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

const when = (e: ActivityEvent): number => {
  const t = Date.parse(e.at);
  return Number.isNaN(t) ? -Infinity : t;
};

/** The newest `limit` events, newest first; events with an unreadable time go last. */
export function latestEvents(events: readonly ActivityEvent[], limit: number): ActivityEvent[] {
  return [...events].sort((a, b) => when(b) - when(a)).slice(0, Math.max(0, limit));
}

/** Each agent's newest event, newest first: who did what last, without one busy agent filling the list. */
export function latestPerAgent(events: readonly ActivityEvent[], limit: number): ActivityEvent[] {
  const seen = new Set<string>();
  const out: ActivityEvent[] = [];
  for (const e of latestEvents(events, events.length)) {
    if (seen.has(e.agentId)) continue;
    seen.add(e.agentId);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out.slice(0, Math.max(0, limit));
}

/** One agent's newest `limit` events, newest first. */
export function recentFor(events: readonly ActivityEvent[], agentId: string, limit: number): ActivityEvent[] {
  return latestEvents(
    events.filter((e) => e.agentId === agentId),
    limit,
  );
}

/** The dot beside an event: how it ended, or empty when it carries no verdict. */
export function activityTone(e: ActivityEvent): 'ok' | 'err' | 'off' {
  if (e.ok === false) return 'err';
  return e.ok === true ? 'ok' : 'off';
}

/** A summary as one line of at most `max` characters. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat;
}
