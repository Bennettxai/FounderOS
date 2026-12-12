import { describe, expect, it } from 'vitest';
import kindsFile from '../../../../contracts/canvas/kinds.json';
import type { CanvasWindow, KindSpec, OpBatch, RemoteEvent } from '../types';
import { MemoryTransport } from './memory';
import { BACKOFF_MAX_MS, BACKOFF_START_MS, RestTransport, backoffMs } from './rest';
import type { Transport, TransportStatus } from './transport';

/**
 * C-82: the transport contract. One suite runs against RestTransport (over
 * a fake HTTP server that speaks C's REST routes) and against the in-memory
 * authority that stands in for a socket until M's SocketTransport lands
 * (P4), which joins this table. The engine sees the same behaviour through
 * either.
 */

const kinds = (kindsFile as { kinds: KindSpec[] }).kinds;
const SPACE = '01900000-0000-7000-8000-000000000001';
let n = 0;
const v7 = () => `01900000-0000-7000-8000-${String(++n).padStart(12, '0')}`;

function notes(id = v7()): CanvasWindow {
  return { id, space_id: SPACE, kind: 'notes', ref: { type: 'notes_doc', id: 'doc-' + id }, rect: { x: 0, y: 0, w: 400, h: 480 }, z: 'a0', state: 'normal', group_id: null, title: 'Notes', locked: false, props: {}, version: 0 };
}
const batch = (ops: OpBatch['ops']): OpBatch => ({ op_id: v7(), base_seq: 0, ops });

/** A fake server: C's REST routes over a MemoryTransport authority, plus the canvas event. */
function restHarness(opts: { failFirst?: number; trimBelow?: number } = {}) {
  const server = new MemoryTransport({ kinds });
  const listeners = new Set<(e: { space_id: string; seq: number }) => void>();
  let fails = opts.failFirst ?? 0;
  const requests: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    const u = new URL(url, 'http://x');
    if (u.pathname.endsWith('/ops') && init?.method === 'POST') {
      if (fails > 0) {
        fails--;
        throw new TypeError('network down');
      }
      const b = JSON.parse(String(init.body)) as OpBatch;
      const r = await server.send(b);
      if (r.t === 'ack') {
        queueMicrotask(() => listeners.forEach((l) => l({ space_id: SPACE, seq: r.seq })));
        return json(200, { op_id: r.op_id, seq: r.seq });
      }
      const status = { invalid: 400, forbidden: 403, not_found: 404, conflict: 409 }[r.code as 'invalid'] ?? 400;
      return json(status, { error: { code: r.code, message: r.message, ...(r.reason ? { reason: r.reason } : {}) } });
    }
    if (u.pathname.endsWith('/ops')) {
      const after = Number(u.searchParams.get('after'));
      if (opts.trimBelow !== undefined && after < opts.trimBelow) return json(410, { error: { code: 'gone', message: 'gone' } });
      return json(200, { ops: server.journal.filter((e) => e.seq > after).map(({ t: _t, ...e }) => e) });
    }
    if (u.pathname.endsWith('/state')) {
      return json(200, { seq: server.seq, windows: [...server.windows.values()], groups: [...server.groups.values()] });
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  };
  const make = (): Transport =>
    new RestTransport(SPACE, { fetch, onCanvasEvent: (cb) => (listeners.add(cb), () => listeners.delete(cb)), sleep: async () => {}, random: () => 0.5 });
  return { server, make, requests };
}

const impls: Array<[string, () => { server: MemoryTransport; make: () => Transport }]> = [
  ['RestTransport', () => restHarness()],
  [
    'in-memory socket stand-in',
    () => {
      const server = new MemoryTransport({ kinds });
      return { server, make: () => server };
    },
  ],
];

const flush = () => new Promise((r) => setTimeout(r, 0));

describe.each(impls)('transport contract: %s', (_name, setup) => {
  it('acks a batch with the next seq, durable on the server', async () => {
    const { server, make } = setup();
    const t = make();
    const w = notes();
    const r = await t.send(batch([{ k: 'win.create', window: w }]));
    expect(r).toMatchObject({ t: 'ack', seq: 1 });
    expect(server.windows.get(w.id)?.title).toBe('Notes');
  });

  it('answers a repeated op_id with the original ack', async () => {
    const { make } = setup();
    const t = make();
    const b = batch([{ k: 'win.create', window: notes() }]);
    const a = await t.send(b);
    await t.send(batch([{ k: 'win.create', window: notes() }]));
    expect(await t.send(b)).toEqual(a);
  });

  it('rejects with the K3 code and reason, and nothing changes', async () => {
    const { server, make } = setup();
    const t = make();
    const r = await t.send(batch([{ k: 'win.create', window: { ...notes(), kind: 'whatsapp', ref: { type: 'chat_bridge', id: 'x' } } }]));
    expect(r).toMatchObject({ t: 'reject', code: 'invalid' });
    expect(server.windows.size).toBe(0);
    for (let i = 0; i < 250; i++) server.windows.set(`w${i}`, notes(`w${i}`));
    const full = await t.send(batch([{ k: 'win.create', window: notes() }]));
    expect(full).toMatchObject({ t: 'reject', code: 'conflict', reason: 'space_full' });
  });

  it('delivers committed batches through onRemote, in seq order, and resume refills a gap', async () => {
    const { server, make } = setup();
    const t = make();
    const seen: number[] = [];
    t.onRemote((e: RemoteEvent) => e.t === 'ops' && seen.push(e.seq));
    server.remote([{ k: 'win.create', window: notes() }]);
    server.remote([{ k: 'win.create', window: notes() }]);
    await t.resume(0);
    await flush();
    expect([...new Set(seen)]).toEqual([1, 2]);
  });
});

describe('RestTransport only', () => {
  it('retries a network failure with backoff and reports Saving then retrying', async () => {
    const { make, requests } = restHarness({ failFirst: 3 });
    const t = make();
    const states: TransportStatus[] = [];
    t.onStatus?.((s) => states.push(s));
    const r = await t.send(batch([{ k: 'win.create', window: notes() }]));
    expect(r.t).toBe('ack');
    expect(requests.filter((x) => x.startsWith('POST')).length).toBe(4);
    expect(states.some((s) => s.pending === 1 && !s.retrying)).toBe(true);
    expect(states.some((s) => s.retrying)).toBe(true);
    expect(states.at(-1)).toEqual({ pending: 0, retrying: false });
  });

  it('backoff is full jitter from 0.5 s doubling to 30 s', () => {
    expect(backoffMs(0, () => 0.999)).toBeLessThan(BACKOFF_START_MS);
    expect(backoffMs(1, () => 0.999)).toBeLessThan(2 * BACKOFF_START_MS);
    expect(backoffMs(30, () => 0.999)).toBeLessThan(BACKOFF_MAX_MS);
    expect(backoffMs(30, () => 0.999)).toBeGreaterThan(BACKOFF_MAX_MS - 100);
    expect(backoffMs(5, () => 0)).toBe(0);
  });

  it('a second tab hears the canvas event and reads ops after its seq', async () => {
    const { make } = restHarness();
    const writer = make();
    const reader = make();
    const seen: number[] = [];
    reader.onRemote((e) => e.t === 'ops' && seen.push(e.seq));
    await writer.send(batch([{ k: 'win.create', window: notes() }]));
    await flush();
    await flush();
    expect(seen).toEqual([1]);
  });

  it('a seq the journal no longer holds becomes a snapshot from /state', async () => {
    const h = restHarness({ trimBelow: 5 });
    h.server.remote([{ k: 'win.create', window: notes() }]);
    const t = h.make();
    const got: RemoteEvent[] = [];
    t.onRemote((e) => got.push(e));
    await t.resume(0);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ t: 'snapshot', seq: 1 });
    expect(h.requests.some((r) => r.endsWith('/state'))).toBe(true);
  });
});
