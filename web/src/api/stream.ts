import { API_BASE_URL, apiUrl } from './config';
import { getWorkspaceId } from './workspace';

/**
 * Stream helpers (SPEC §6.4, §6.5).
 *
 * EventSource and WebSocket cannot set headers, so the workspace goes in the
 * `workspace_id` query parameter and the session rides on cookies.
 *
 * Resume: while the browser reconnects on its own it sends `Last-Event-ID`
 * itself. When the stream is closed for good (an HTTP error, or the server
 * ended it) sse() opens a new one with backoff and passes the last id it saw
 * as `last_event_id`, because a new EventSource cannot set that header.
 */
export type SseMessage = {
  /** The SSE `id:` field ('' when the server sent none). */
  id: string;
  /** The SSE `event:` field, `message` when unnamed. */
  event: string;
  /** The raw `data:` payload. */
  data: string;
};

export type SseOptions = {
  /** Named events to listen for, besides unnamed `message` events. */
  events?: readonly string[];
  /** Resume after this id on the first connection. */
  lastEventId?: string;
  /** Defaults to the current workspace. Pass null to send none. */
  workspaceId?: string | null;
  baseUrl?: string;
  onOpen?: () => void;
  /** Called on every error; `closed` is true when sse() will reconnect itself. */
  onError?: (info: { closed: boolean; retryInMs: number | null }) => void;
  /** Backoff for reopening a closed stream. */
  retry?: { initialMs: number; maxMs: number };
  /** Injected for tests; defaults to the global EventSource. */
  EventSource?: typeof EventSource;
};

export type SseHandle = {
  close: () => void;
  lastEventId: () => string | undefined;
};

export const QUERY_WORKSPACE = 'workspace_id';
export const QUERY_LAST_EVENT_ID = 'last_event_id';

export function sse(path: string, onEvent: (msg: SseMessage) => void, opts: SseOptions = {}): SseHandle {
  const ES = opts.EventSource ?? globalThis.EventSource;
  const retry = opts.retry ?? { initialMs: 1000, maxMs: 30_000 };
  const workspaceId = opts.workspaceId === undefined ? getWorkspaceId() : opts.workspaceId;
  const names = ['message', ...(opts.events ?? []).filter((e) => e !== 'message')];

  let lastId = opts.lastEventId;
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = retry.initialMs;
  let closed = false;

  const handler = (ev: Event) => {
    const m = ev as MessageEvent<string>;
    if (m.lastEventId) lastId = m.lastEventId;
    onEvent({ id: m.lastEventId ?? '', event: m.type, data: typeof m.data === 'string' ? m.data : String(m.data) });
  };

  const open = () => {
    if (closed) return;
    const url = apiUrl(path, { [QUERY_WORKSPACE]: workspaceId, [QUERY_LAST_EVENT_ID]: lastId }, opts.baseUrl ?? API_BASE_URL);
    const es = new ES(url, { withCredentials: true });
    source = es;
    for (const name of names) es.addEventListener(name, handler);
    es.onopen = () => {
      delay = retry.initialMs;
      opts.onOpen?.();
    };
    es.onerror = () => {
      if (closed) return;
      if (es.readyState === ES.CLOSED) {
        const wait = delay;
        delay = Math.min(delay * 2, retry.maxMs);
        opts.onError?.({ closed: true, retryInMs: wait });
        timer = setTimeout(open, wait);
      } else {
        opts.onError?.({ closed: false, retryInMs: null });
      }
    };
  };

  open();

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      source?.close();
      source = null;
    },
    lastEventId: () => lastId,
  };
}

/** `ws://` or `wss://` URL for an API path, with the workspace as a query parameter. */
export function wsUrl(path: string, opts: { workspaceId?: string | null; baseUrl?: string; query?: Record<string, string> } = {}): string {
  const workspaceId = opts.workspaceId === undefined ? getWorkspaceId() : opts.workspaceId;
  const http = apiUrl(path, { ...opts.query, [QUERY_WORKSPACE]: workspaceId }, opts.baseUrl ?? API_BASE_URL);
  return http.replace(/^http/, 'ws');
}

/** A WebSocket to the API. Cookies carry the session; the workspace rides in the query. */
export function ws(path: string, opts: { workspaceId?: string | null; baseUrl?: string; query?: Record<string, string>; protocols?: string | string[] } = {}): WebSocket {
  return new WebSocket(wsUrl(path, opts), opts.protocols);
}
