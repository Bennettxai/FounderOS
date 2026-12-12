import assert from 'node:assert/strict';
import { createServer, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { checks, timing } from '../src/k6.ts';
import { DEFAULT_PROFILE, loadProfile } from '../src/meta.ts';
import { SchemaRegistry } from '../src/registry.ts';
import type { CheckContext } from '../src/runner.ts';

// B-63 (spec/v3/workstreams/B-brain.md): the K6 checks against stub servers.
// A stub that answers an ingest with ingest.* then knowledge.write, stays
// quiet when idle (heartbeat comments only) and turns a burst into one
// graph.changed passes; one that writes before finishing, fires while idle,
// or sends node.* beside graph.changed fails.

timing.idleMs = 300;
timing.waitMs = 1500;
timing.settleMs = 100;
timing.burst = 60;

const registry = new SchemaRegistry();
const profile = loadProfile(DEFAULT_PROFILE);
const WS = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
const INGEST = '0193a1b2-c3d4-7e5f-8a6b-000000000b02';

type Behaviour = {
  onIngest?: (n: number, send: (e: object) => void) => void;
  idle?: (send: (e: object) => void) => void;
};

function ev(type: string, extra: object): object {
  return { type, at: new Date().toISOString(), agent_id: null, run_id: null, ...extra };
}

async function stub(b: Behaviour): Promise<{ server: Server; ctx: CheckContext }> {
  const streams = new Set<ServerResponse>();
  let ingests = 0;
  const send = (e: object) => {
    for (const s of streams) s.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`);
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/v1/auth/csrf') return json(200, { csrf_token: 't' });
    if (url.pathname === '/api/v1/fos/brain/state') return json(200, { state: 'live' });
    if (url.pathname === '/api/v1/fos/brain/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('retry: 3000\n\n');
      streams.add(res);
      const beat = setInterval(() => res.write(`: heartbeat ${new Date().toISOString()}\n\n`), 50);
      if (b.idle) setTimeout(() => b.idle?.(send), 150);
      req.on('close', () => {
        clearInterval(beat);
        streams.delete(res);
      });
      return;
    }
    if (url.pathname === '/api/v1/fos/brain/ingest/text' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        const n = ++ingests;
        json(201, { id: 'x' });
        setTimeout(() => b.onIngest?.(n, send), 10);
      });
      return;
    }
    json(404, { error: { code: 'not_found', message: 'Not found.' } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const ctx: CheckContext = { base: new URL(`http://127.0.0.1:${port}`), member: `${WS}:session`, registry, profile, log: () => {} };
  return { server, ctx };
}

const goodIngest = (_n: number, send: (e: object) => void) => {
  send(ev('ingest.started', { ingest_id: INGEST, source: 'text', done: 0, total: 1 }));
  send(ev('ingest.progress', { ingest_id: INGEST, source: 'text', done: 1, total: 1 }));
  send(ev('ingest.finished', { ingest_id: INGEST, source: 'text', done: 1, total: 1 }));
  setTimeout(() => send(ev('knowledge.write', { target: { node: 'kp:sig_1' }, kind: 'ingest', count: 1 })), 50);
};

test('K6.1 passes on ingest.* then knowledge.write', async () => {
  const { server, ctx } = await stub({ onIngest: goodIngest });
  try {
    const out = await checks['K6.1'](ctx);
    assert.equal(out.status, 'pass', out.detail);
  } finally {
    server.close();
  }
});

test('K6.1 fails when the write comes before the ingest finishes', async () => {
  const { server, ctx } = await stub({
    onIngest: (_n, send) => {
      send(ev('ingest.started', { ingest_id: INGEST, source: 'text', done: 0, total: 1 }));
      send(ev('knowledge.write', { target: { node: 'kp:sig_1' }, kind: 'ingest' }));
      send(ev('ingest.finished', { ingest_id: INGEST, source: 'text', done: 1, total: 1 }));
    },
  });
  try {
    const out = await checks['K6.1'](ctx);
    assert.equal(out.status, 'fail');
    assert.match(out.detail ?? '', /before the ingest finished/);
  } finally {
    server.close();
  }
});

test('K6.1 fails on a frame that is not K6', async () => {
  const { server, ctx } = await stub({
    onIngest: (n, send) => {
      goodIngest(n, send);
      send({ type: 'ingest.progress', at: new Date().toISOString(), ingest_id: INGEST, source: 'text', done: 2, total: 1 });
    },
  });
  try {
    const out = await checks['K6.1'](ctx);
    assert.equal(out.status, 'fail');
    assert.match(out.detail ?? '', /aren't K6/);
  } finally {
    server.close();
  }
});

test('K6.2 passes on heartbeats alone and fails on an idle event', async () => {
  let { server, ctx } = await stub({});
  try {
    const out = await checks['K6.2'](ctx);
    assert.equal(out.status, 'pass', out.detail);
  } finally {
    server.close();
  }
  ({ server, ctx } = await stub({ idle: (send) => send(ev('graph.changed', { added: 51, removed: 0 })) }));
  try {
    const out = await checks['K6.2'](ctx);
    assert.equal(out.status, 'fail');
  } finally {
    server.close();
  }
});

test('K6.3 passes on one graph.changed and fails on node.* beside it', async () => {
  const burst = (withNodes: boolean) => (n: number, send: (e: object) => void) => {
    if (withNodes && n === 1) send(ev('node.added', { node: { id: 'kp:1', kind: 'knowledge_page', department: null } }));
    if (n === timing.burst) setTimeout(() => send(ev('graph.changed', { added: timing.burst, removed: 0 })), 20);
  };
  let { server, ctx } = await stub({ onIngest: burst(false) });
  try {
    const out = await checks['K6.3'](ctx);
    assert.equal(out.status, 'pass', out.detail);
  } finally {
    server.close();
  }
  ({ server, ctx } = await stub({ onIngest: burst(true) }));
  try {
    const out = await checks['K6.3'](ctx);
    assert.equal(out.status, 'fail');
    assert.match(out.detail ?? '', /node\.\*/);
  } finally {
    server.close();
  }
});
