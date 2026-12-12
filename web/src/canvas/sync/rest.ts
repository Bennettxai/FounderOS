import type { Ack, CanvasGroup, CanvasWindow, ErrorCode, OpBatch, Reject, RemoteEvent, RemoteOps } from '../types';
import type { Transport, TransportStatus } from './transport';

/**
 * RestTransport (C-82, C §3.12): the single-user transport over K3's REST
 * endpoints, until M's SocketTransport replaces it in P4 with the same
 * interface.
 *
 * - `send` posts `{op_id, base_seq, ops}` to `POST /canvas/{space}/ops`,
 *   which calls `canvassync.Commit` (CR40). The server's answer is an ack or
 *   a K3 reject (an error body with a contract code). A network failure, a
 *   5xx or a 429 is never a reject: the batch waits in memory and is sent
 *   again with backoff from 0.5 s doubling to 30 s, full jitter, so the
 *   top bar shows "Saving", then "Not saved, retrying". op_id makes the
 *   retry safe: a batch that did commit answers its original ack.
 * - `onRemote` hears committed batches: a second tab learns of them from
 *   the `canvas` event (`{space_id, seq}`) on the workspace stream and reads
 *   `GET /canvas/{space}/ops?after=`; a seq the journal no longer holds
 *   (410) becomes a snapshot from `GET /canvas/{space}/state`.
 */

export type RestDeps = {
  /** fetch with the app's session, workspace header and CSRF token (the app's api middleware). */
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Subscribe to the workspace stream's canvas events. Returns an unsubscribe. */
  onCanvasEvent?: (cb: (e: { space_id: string; seq: number }) => void) => () => void;
  /** Timer and randomness, replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  base?: string;
};

export const BACKOFF_START_MS = 500;
export const BACKOFF_MAX_MS = 30_000;

/** Full jitter: a uniform wait in [0, min(cap, start * 2^attempt)). */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** attempt);
  return Math.floor(random() * ceiling);
}

const CODES: ReadonlySet<ErrorCode> = new Set(['not_found', 'forbidden', 'unauthenticated', 'conflict', 'invalid', 'rate_limited', 'gone', 'unavailable']);

class Retryable extends Error {}

export class RestTransport implements Transport {
  private readonly spaceId: string;
  private readonly deps: Required<Omit<RestDeps, 'onCanvasEvent'>> & Pick<RestDeps, 'onCanvasEvent'>;
  private remoteListeners = new Set<(e: RemoteEvent) => void>();
  private statusListeners = new Set<(s: TransportStatus) => void>();
  private pending = 0;
  private retrying = 0;
  private closed = false;
  /** The highest seq delivered through onRemote. */
  private cursor = 0;
  private resuming: Promise<void> | null = null;
  private again = false;
  private offEvents: (() => void) | null = null;

  constructor(spaceId: string, deps: RestDeps, opts: { seq?: number } = {}) {
    this.spaceId = spaceId;
    this.deps = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      random: Math.random,
      base: '/api/v1/fos/canvas',
      ...deps,
    };
    this.cursor = opts.seq ?? 0;
    this.offEvents =
      deps.onCanvasEvent?.((e) => {
        if (e.space_id === this.spaceId && e.seq > this.cursor) void this.resume(this.cursor);
      }) ?? null;
  }

  private url(path: string): string {
    return `${this.deps.base}/${encodeURIComponent(this.spaceId)}${path}`;
  }

  async send(batch: OpBatch): Promise<Ack | Reject> {
    this.pending++;
    this.emit();
    try {
      for (let attempt = 0; ; attempt++) {
        if (this.closed) return { t: 'reject', op_id: batch.op_id, code: 'unavailable', message: 'The space was closed before this change was saved.' };
        try {
          return await this.post(batch);
        } catch (e) {
          if (!(e instanceof Retryable) && !(e instanceof TypeError)) throw e;
          if (attempt === 0) {
            this.retrying++;
            this.emit();
          }
          await this.deps.sleep(backoffMs(attempt, this.deps.random));
        }
      }
    } finally {
      this.pending--;
      // retrying counts batches that have failed at least once and are still pending.
      this.retrying = Math.min(this.retrying, this.pending);
      this.emit();
    }
  }

  private async post(batch: OpBatch): Promise<Ack | Reject> {
    const res = await this.deps.fetch(this.url('/ops'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
    });
    if (res.ok) {
      const body = (await res.json()) as { op_id: string; seq: number };
      return { t: 'ack', op_id: body.op_id, seq: body.seq };
    }
    if (res.status >= 500 || res.status === 429 || res.status === 408) {
      // 503 unavailable is the server saying it can't save yet: keep the batch and retry.
      throw new Retryable(`HTTP ${res.status}`);
    }
    const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; reason?: string } } | null;
    const err = body?.error ?? {};
    const code = CODES.has(err.code as ErrorCode) ? (err.code as ErrorCode) : res.status === 404 ? 'not_found' : res.status === 403 ? 'forbidden' : res.status === 409 ? 'conflict' : 'invalid';
    return { t: 'reject', op_id: batch.op_id, code, message: err.message ?? `The change was refused (HTTP ${res.status}).`, ...(err.reason ? { reason: err.reason } : {}) };
  }

  onRemote(cb: (e: RemoteEvent) => void): () => void {
    this.remoteListeners.add(cb);
    return () => this.remoteListeners.delete(cb);
  }

  onStatus(cb: (s: TransportStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status());
    return () => this.statusListeners.delete(cb);
  }

  private status(): TransportStatus {
    return { pending: this.pending, retrying: this.retrying > 0 };
  }

  private emit() {
    const s = this.status();
    for (const l of this.statusListeners) l(s);
  }

  private deliver(e: RemoteEvent) {
    if (e.t === 'ops' && e.seq <= this.cursor) return;
    this.cursor = Math.max(this.cursor, e.seq);
    for (const l of [...this.remoteListeners]) l(e);
  }

  /** Deliver everything after lastSeq: journal pages, or a snapshot when the journal no longer has them. */
  resume(lastSeq: number): Promise<void> {
    if (lastSeq < this.cursor) this.cursor = lastSeq;
    if (this.resuming) {
      this.again = true;
      return this.resuming;
    }
    this.resuming = (async () => {
      try {
        do {
          this.again = false;
          await this.pull();
        } while (this.again && !this.closed);
      } finally {
        this.resuming = null;
      }
    })();
    return this.resuming;
  }

  private async pull(): Promise<void> {
    for (let page = 0; page < 1000 && !this.closed; page++) {
      const res = await this.deps.fetch(this.url(`/ops?after=${this.cursor}&limit=1000`));
      if (res.status === 410) {
        await this.snapshot();
        return;
      }
      if (!res.ok) return;
      const body = (await res.json()) as { ops: Array<Omit<RemoteOps, 't'>> };
      for (const e of body.ops) this.deliver({ t: 'ops', ...e });
      if (body.ops.length < 1000) return;
    }
  }

  private async snapshot(): Promise<void> {
    const res = await this.deps.fetch(this.url('/state'));
    if (!res.ok) return;
    const st = (await res.json()) as { seq: number; windows: CanvasWindow[]; groups: CanvasGroup[] };
    this.cursor = st.seq;
    for (const l of [...this.remoteListeners]) l({ t: 'snapshot', seq: st.seq, windows: st.windows, groups: st.groups });
  }

  close(): void {
    this.closed = true;
    this.offEvents?.();
    this.offEvents = null;
    this.remoteListeners.clear();
    this.statusListeners.clear();
  }
}
