import type { Ack, CanvasGroup, CanvasWindow, KindSpec, Op, OpBatch, Reject, RemoteEvent, RemoteOps, WindowKind } from '../types';
import { MAX_WINDOWS } from '../types';
import type { Transport, TransportStatus } from './transport';

/**
 * An in-memory authority behind the `Transport` interface: one space, K3's
 * order and the checks the engine relies on (the 250 cap with
 * `space_full`, `ref` and `kind` never changing, reserved kinds refused,
 * `op_id` idempotent). It is the engine's unit-test server and the canvas
 * test page's backend; the real one is `canvassync.Commit` behind
 * `RestTransport`. It records every batch it was sent, so a spec can count
 * them ("exactly one ops request after pointer-up").
 */
export class MemoryTransport implements Transport {
  seq = 0;
  readonly windows = new Map<string, CanvasWindow>();
  readonly groups = new Map<string, CanvasGroup>();
  readonly sent: OpBatch[] = [];
  readonly journal: RemoteOps[] = [];
  private acks = new Map<string, Ack>();
  private listeners = new Set<(e: RemoteEvent) => void>();
  private statusListeners = new Set<(s: TransportStatus) => void>();
  private kinds: Map<WindowKind, KindSpec>;
  /** Milliseconds before an answer (tests of the Saving state). */
  latencyMs = 0;
  /** Force the next answers to be rejects (tests of rollback). */
  rejectNext: Omit<Reject, 't' | 'op_id'> | null = null;

  constructor(opts: { kinds: KindSpec[]; windows?: CanvasWindow[]; groups?: CanvasGroup[]; seq?: number }) {
    this.kinds = new Map(opts.kinds.map((k) => [k.kind, k]));
    for (const w of opts.windows ?? []) this.windows.set(w.id, structuredClone(w));
    for (const g of opts.groups ?? []) this.groups.set(g.id, structuredClone(g));
    this.seq = opts.seq ?? 0;
  }

  async send(batch: OpBatch): Promise<Ack | Reject> {
    this.sent.push(structuredClone(batch));
    this.emitStatus(1);
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    try {
      const prior = this.acks.get(batch.op_id);
      if (prior) return prior;
      if (this.rejectNext) {
        const r = this.rejectNext;
        this.rejectNext = null;
        return { t: 'reject', op_id: batch.op_id, ...r };
      }
      const err = this.check(batch.ops);
      if (err) return { t: 'reject', op_id: batch.op_id, ...err };
      this.seq++;
      for (const op of batch.ops) this.apply(op, this.seq);
      const ack: Ack = { t: 'ack', op_id: batch.op_id, seq: this.seq };
      this.acks.set(batch.op_id, ack);
      const e: RemoteOps = { t: 'ops', seq: this.seq, op_id: batch.op_id, actor: { kind: 'member', id: 'me' }, ops: structuredClone(batch.ops) };
      this.journal.push(e);
      // Echo to listeners after the ack resolves, as a server's broadcast would arrive.
      queueMicrotask(() => this.listeners.forEach((l) => l(e)));
      return ack;
    } finally {
      this.emitStatus(0);
    }
  }

  onRemote(cb: (e: RemoteEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async resume(lastSeq: number): Promise<void> {
    for (const e of this.journal) if (e.seq > lastSeq) this.listeners.forEach((l) => l(e));
  }

  onStatus(cb: (s: TransportStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  /** Another member's batch, committed and broadcast (tests of remote ops). */
  remote(ops: Op[], actor = { kind: 'member' as const, id: 'someone-else' }, op_id = `remote-${this.seq + 1}`): RemoteOps {
    this.seq++;
    for (const op of ops) this.apply(op, this.seq);
    const e: RemoteOps = { t: 'ops', seq: this.seq, op_id, actor, ops: structuredClone(ops) };
    this.journal.push(e);
    this.listeners.forEach((l) => l(e));
    return e;
  }

  /** Requests that carried a batch whose ops match. */
  count(pred: (op: Op) => boolean = () => true): number {
    return this.sent.filter((b) => b.ops.some(pred)).length;
  }

  private emitStatus(pending: number) {
    for (const l of this.statusListeners) l({ pending, retrying: false });
  }

  private live(): number {
    let n = 0;
    for (const w of this.windows.values()) if (!w.deleted_at) n++;
    return n;
  }

  private check(ops: Op[]): Omit<Reject, 't' | 'op_id'> | null {
    let live = this.live();
    for (const op of ops) {
      if (op.k === 'win.create') {
        const k = this.kinds.get(op.window.kind);
        if (!k) return { code: 'invalid', message: `unknown kind ${op.window.kind}` };
        if (k.available === 'reserved') return { code: 'invalid', message: `${op.window.kind} is reserved` };
        if (live >= MAX_WINDOWS) return { code: 'conflict', message: 'the space is full', reason: 'space_full' };
        live++;
      } else if (op.k === 'win.set') {
        const w = this.windows.get(op.id);
        if (!w) return { code: 'not_found', message: 'no such window' };
        const p = op.p as Record<string, unknown>;
        if ('ref' in p || 'kind' in p) return { code: 'invalid', message: 'ref and kind never change' };
        if (op.p.z !== undefined && (op.p.z.length < 1 || op.p.z.length > 64)) return { code: 'invalid', message: 'z is 1 to 64 chars' };
      } else if (op.k === 'win.restore') {
        if (live >= MAX_WINDOWS) return { code: 'conflict', message: 'the space is full', reason: 'space_full' };
        live++;
      } else if (op.k === 'win.delete') {
        live--;
      }
    }
    return null;
  }

  private apply(op: Op, seq: number) {
    switch (op.k) {
      case 'win.create':
        this.windows.set(op.window.id, { ...structuredClone(op.window), version: seq, deleted_at: null });
        break;
      case 'win.set': {
        const w = this.windows.get(op.id);
        if (w) this.windows.set(op.id, { ...w, ...structuredClone(op.p), version: seq });
        break;
      }
      case 'win.delete': {
        const w = this.windows.get(op.id);
        if (w) this.windows.set(op.id, { ...w, deleted_at: new Date().toISOString(), version: seq });
        break;
      }
      case 'win.restore': {
        const w = this.windows.get(op.id);
        if (w) this.windows.set(op.id, { ...w, deleted_at: null, version: seq });
        break;
      }
      case 'group.create':
        this.groups.set(op.group.id, { ...structuredClone(op.group), version: seq });
        break;
      case 'group.set': {
        const g = this.groups.get(op.id);
        if (g) this.groups.set(op.id, { ...g, ...op.p, version: seq });
        break;
      }
      case 'group.delete':
        this.groups.delete(op.id);
        for (const w of this.windows.values()) if (w.group_id === op.id) w.group_id = null;
        break;
      case 'space.set':
        break;
    }
  }
}
