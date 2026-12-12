/**
 * K6 Brain events for the stage (spec/v3/CONTRACTS.md K6, B §13): one SSE
 * stream per stage on `GET /api/v1/fos/brain/events`, no replay on reconnect
 * (a reconnecting client refetches the graph). `node.*` and `graph.changed`
 * refetch ['graph', 'brain'] and ['graph', 'brain_core']; `knowledge.*` and
 * `ingest.*` go straight to the stage (pulses and the sweep), with no fetch.
 *
 * `FOS_BRAIN_EVENTS=off` (B-62): the route answers 503 `unavailable`, and the
 * stage says "Live events off" and draws no pulses or sweep. A browser's
 * EventSource can't read a status, so a plain GET probes it first.
 */
import { API_BASE_URL } from '@/api/config';
import { sse, type SseHandle } from '@/api/stream';
import { getWorkspaceId } from '@/api/workspace';
import type { K6Event } from '../model';

export const K6_PATH = '/api/v1/fos/brain/events';
export const K6_TYPES = ['knowledge.read', 'knowledge.write', 'ingest.started', 'ingest.progress', 'ingest.finished', 'node.added', 'node.removed', 'graph.changed'] as const;

export type K6Status = 'connecting' | 'live' | 'off' | 'unavailable';

/** Parse one SSE payload into a K6 event; anything else is null. */
export function parseK6(type: string, raw: string): K6Event | null {
  if (!(K6_TYPES as readonly string[]).includes(type)) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object') return null;
    return { ...(v as K6Event), type: typeof v.type === 'string' ? v.type : type, at: typeof v.at === 'string' ? v.at : new Date().toISOString() };
  } catch {
    return null;
  }
}

/** Probe the route: 503 with reason brain_events_off means live events are off. */
async function probe(signal: AbortSignal): Promise<K6Status> {
  try {
    const ws = getWorkspaceId();
    const res = await fetch(`${API_BASE_URL}${K6_PATH}${ws ? `?workspace_id=${encodeURIComponent(ws)}` : ''}`, {
      credentials: 'include',
      signal,
      headers: { Accept: 'text/event-stream', 'X-Workspace-ID': ws ?? '' },
    });
    const status = res.status;
    if (status === 503) {
      const body = (await res.json().catch(() => null)) as { error?: { reason?: string }; reason?: string } | null;
      return body?.error?.reason === 'brain_events_off' || body?.reason === 'brain_events_off' ? 'off' : 'unavailable';
    }
    // Close the probe's stream at once; the EventSource below is the real one.
    await res.body?.cancel().catch(() => undefined);
    return res.ok ? 'live' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Subscribe to K6. Returns an unsubscribe. */
export function subscribeK6(onEvent: (e: K6Event) => void, onStatus: (s: K6Status) => void): () => void {
  const ctl = new AbortController();
  let handle: SseHandle | null = null;
  let stopped = false;
  onStatus('connecting');
  void probe(ctl.signal).then((st) => {
    if (stopped) return;
    if (st !== 'live') {
      onStatus(st);
      return;
    }
    handle = sse(
      K6_PATH,
      (m) => {
        const e =
          parseK6(m.event === 'message' ? '' : m.event, m.data) ??
          (() => {
            // Unnamed messages carry their type inside.
            try {
              const v = JSON.parse(m.data) as { type?: string };
              return v.type ? parseK6(v.type, m.data) : null;
            } catch {
              return null;
            }
          })();
        if (e) onEvent(e);
      },
      { events: K6_TYPES, onOpen: () => onStatus('live'), onError: (i) => (i.closed ? onStatus('connecting') : undefined) },
    );
  });
  return () => {
    stopped = true;
    ctl.abort();
    handle?.close();
  };
}
