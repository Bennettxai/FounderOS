import { useEffect } from 'react';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { z } from 'zod';
import { sse, type SseHandle, type SseOptions } from './stream';
import { useWorkspaceId } from './workspace';

/**
 * The workspace event stream (SPEC §6.5): one `GET /api/v1/fos/events` per tab.
 * Each event invalidates the Query keys of its topic.
 *
 * Query key rule for every module: keys start with the topic they belong to,
 * for example ['connections'], ['connections', slug], ['agents', id, 'runs'].
 */
export const FOS_EVENTS_PATH = '/api/v1/fos/events';

export const FOS_TOPICS = [
  'agents',
  'threads',
  'approvals',
  'studio',
  'compute',
  'brain',
  'skills',
  'usage',
  'connections',
  'contentlab',
  'funnel',
  'settings',
  'activity',
  // 2.2 C: {space_id, seq} when a space commits; RestTransport reads ops?after (C-82).
  'canvas',
  // 2.2 T: K7's terminal.status ({session_id, window_id?, status, at}) for the
  // workspace's members (T-36); the Terminals board moves cards on it.
  'terminals',
] as const;
export type FosTopic = (typeof FOS_TOPICS)[number];

export const fosEventSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  topic: z.enum(FOS_TOPICS),
  type: z.string(),
  subject_id: z.string().nullish(),
  at: z.string(),
  data: z.unknown().optional(),
});
export type FosEvent = z.infer<typeof fosEventSchema>;

/** Parse one SSE data payload. Heartbeats, unknown topics and malformed payloads give null. */
export function parseFosEvent(raw: string): FosEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const r = fosEventSchema.safeParse(json);
  return r.success ? r.data : null;
}

/**
 * Keys outside a topic's own prefix that its events also make stale. A
 * module registers them once at import: the shared graph (M07 §6.7) keeps
 * ['graph', view] and refetches on agents, skills, compute and brain.
 */
const extraKeys = new Map<FosTopic, QueryKey[]>();

export function registerTopicKeys(topics: readonly FosTopic[], queryKey: QueryKey): void {
  for (const t of topics) {
    const list = extraKeys.get(t) ?? [];
    if (!list.some((k) => JSON.stringify(k) === JSON.stringify(queryKey))) list.push(queryKey);
    extraKeys.set(t, list);
  }
}

export function invalidateForEvent(queryClient: QueryClient, event: FosEvent): Promise<void> {
  const extra = extraKeys.get(event.topic) ?? [];
  return Promise.all([queryClient.invalidateQueries({ queryKey: [event.topic] }), ...extra.map((queryKey) => queryClient.invalidateQueries({ queryKey }))]).then(() => undefined);
}

/**
 * Listeners for one topic's events, called after the event's invalidation:
 * a module that animates an event's payload (W06's `brain.learned` pulse
 * queue) reads it here instead of refetching. A listener's error never stops
 * the others. The set is cleared when the stream stops, so a workspace switch
 * or a test never keeps an old listener: subscribe again for the new stream.
 */
type FosListener = (event: FosEvent) => void;
const listeners = new Map<FosTopic, Set<FosListener>>();

export function onFosEvent(topic: FosTopic, fn: FosListener): () => void {
  let set = listeners.get(topic);
  if (!set) listeners.set(topic, (set = new Set()));
  set.add(fn);
  return () => {
    listeners.get(topic)?.delete(fn);
  };
}

function notify(event: FosEvent): void {
  const set = listeners.get(event.topic);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(event);
    } catch (e) {
      // One listener's failure is its own; the rest still hear the event.
      console.error(`A ${event.topic} event listener failed`, e);
    }
  }
}

/** The server could not resume (unknown id, or too far behind): refetch everything. */
export const FOS_RESET_EVENT = 'reset';

/** Subscribe a workspace to its event stream. Returns the stop function. */
export function startWorkspaceEvents(
  queryClient: QueryClient,
  workspaceId: string,
  opts: Pick<SseOptions, 'EventSource' | 'baseUrl' | 'retry'> = {},
): () => void {
  const handle: SseHandle = sse(
    FOS_EVENTS_PATH,
    (msg) => {
      if (msg.event === FOS_RESET_EVENT) {
        void queryClient.invalidateQueries();
        return;
      }
      const event = parseFosEvent(msg.data);
      if (!event) return;
      // invalidateQueries marks the keys stale synchronously; listeners run right after, without waiting for refetches.
      void invalidateForEvent(queryClient, event);
      notify(event);
    },
    // The server names events by topic; listen for those, `reset`, and unnamed ones.
    { ...opts, workspaceId, events: [...FOS_TOPICS, FOS_RESET_EVENT] },
  );
  return () => {
    handle.close();
    listeners.clear();
  };
}

/** Mount once at the root: keeps the current workspace's stream open. */
export function useWorkspaceEvents(): void {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceId();
  useEffect(() => {
    if (!workspaceId) return;
    return startWorkspaceEvents(queryClient, workspaceId);
  }, [queryClient, workspaceId]);
}
