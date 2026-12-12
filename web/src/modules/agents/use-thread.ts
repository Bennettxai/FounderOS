import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { sse } from '@/api/stream';
import { messagesQuery, streamPath, type Message } from './api';
import { emptyThread, loadMessages, orderedMessages, reduceThread, type StreamEvent, type ThreadState } from './thread-state';

/** Every event the thread stream sends (§5.4). */
export const STREAM_EVENTS = [
  'snapshot',
  'message.created',
  'run.started',
  'token',
  'tool.call',
  'tool.result',
  'approval.required',
  'approval.decided',
  'receipt',
  'message.done',
  'run.done',
  'run.error',
] as const;

type Action = { type: 'reset' } | { type: 'load'; list: Message[] } | { type: 'event'; ev: StreamEvent };

function reducer(state: ThreadState, a: Action): ThreadState {
  switch (a.type) {
    case 'reset':
      return emptyThread;
    case 'load':
      return loadMessages(state, a.list);
    case 'event':
      return reduceThread(state, a.ev);
  }
}

/**
 * One thread: its persisted messages (Query, refreshed by the `threads`
 * topic) merged with its live stream. The stream opens once the first page
 * is in, resuming after the latest seq.
 */
export function useThread(threadId: string | null, opts: { EventSource?: typeof EventSource } = {}) {
  const msgs = useQuery({ ...messagesQuery(threadId ?? ''), enabled: !!threadId });
  const [state, dispatch] = React.useReducer(reducer, emptyThread);
  const loaded = msgs.isSuccess;

  React.useEffect(() => {
    dispatch({ type: 'reset' });
  }, [threadId]);

  React.useEffect(() => {
    if (msgs.data) dispatch({ type: 'load', list: msgs.data });
  }, [msgs.data]);

  React.useEffect(() => {
    if (!threadId || !loaded) return;
    // Resume after the latest persisted message: the server replays anything
    // newer, so nothing between the page load and the stream is lost.
    const first = msgs.data ?? [];
    const last = first[first.length - 1];
    const handle = sse(
      streamPath(threadId),
      (m) => {
        let data: unknown;
        try {
          data = JSON.parse(m.data);
        } catch {
          return;
        }
        dispatch({ type: 'event', ev: { id: m.id, event: m.event, data } });
      },
      { events: STREAM_EVENTS, lastEventId: last ? `${last.seq}.0` : undefined, ...(opts.EventSource ? { EventSource: opts.EventSource } : {}) },
    );
    return () => handle.close();
    // Re-open only when the thread changes or its first page arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, loaded]);

  const apply = React.useCallback((m: Message) => dispatch({ type: 'load', list: [m] }), []);
  return {
    state,
    messages: React.useMemo(() => orderedMessages(state), [state]),
    live: React.useMemo(() => Object.values(state.live), [state]),
    isPending: !!threadId && msgs.isPending,
    error: msgs.error,
    refetch: msgs.refetch,
    apply,
  };
}
