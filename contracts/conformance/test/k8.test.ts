import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { checks, fill } from '../src/k8.ts';
import { loadProfile, DEFAULT_PROFILE } from '../src/meta.ts';
import { SchemaRegistry } from '../src/registry.ts';
import type { CheckContext } from '../src/runner.ts';
import { CONTRACTS } from './helpers.ts';

// P-26 (spec/v3/workstreams/P-apps.md): the K8 checks against stub servers.
// A server serving FounderOS's 15 manifests and the app's HTML on every
// route passes; one whose route answers 404, or whose list breaks the
// schema, or whose window page doesn't resolve, fails.

const MANIFESTS = join(CONTRACTS, '..', 'desktop', 'backend-go', 'internal', 'founderos', 'modules', 'manifests');
const registry = new SchemaRegistry();
const profile = loadProfile(DEFAULT_PROFILE);

function served(): Record<string, unknown>[] {
  return readdirSync(MANIFESTS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const { x_fos: _x, ...m } = JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8')) as Record<string, unknown>;
      return m;
    });
}

type Stub = { modules: Record<string, unknown>[]; missingRoute?: string; one?: (id: string) => unknown; list?: unknown };

async function stub(s: Stub): Promise<{ server: Server; base: URL }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/v1/fos/modules') return json(200, s.list ?? { v: 1.1, modules: s.modules });
    const one = /^\/api\/v1\/fos\/modules\/([^/]+)$/.exec(url.pathname);
    if (one) {
      const body = s.one ? s.one(one[1]) : s.modules.find((m) => m.id === one[1]);
      return body ? json(200, body) : json(404, { error: { code: 'not_found', message: 'Not found.' } });
    }
    if (s.missingRoute && url.pathname === s.missingRoute) {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>Not found</title>');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>FounderOS</title><div id="root"></div>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`) };
}

function ctx(base: URL): CheckContext {
  return { base, member: 'ws-conformance:session-k8', registry, profile, log: () => {} };
}

async function withStub(s: Stub, fn: (c: CheckContext) => Promise<void>) {
  const { server, base } = await stub(s);
  try {
    await fn(ctx(base));
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('fill puts a value in every $param', () => {
  assert.equal(fill('/studio/t/$threadId'), '/studio/t/conformance');
  assert.equal(fill('/usage/spend/$by/$key'), '/usage/spend/conformance/conformance');
  assert.equal(fill('/funnel'), '/funnel');
});

test('K8: the 15 FounderOS manifests on a well-behaved server pass all three checks', async () => {
  await withStub({ modules: served() }, async (c) => {
    const r1 = await checks['K8.1'](c);
    assert.equal(r1.status, 'pass', r1.detail);
    const r2 = await checks['K8.2'](c);
    assert.equal(r2.status, 'pass', r2.detail);
    assert.match(r2.detail ?? '', /^50 routes/);
    const r3 = await checks['K8.3'](c);
    assert.equal(r3.status, 'pass', r3.detail);
    assert.match(r3.detail ?? '', /^18 window pages/);
  });
});

test('K8.2: a manifest route that answers 404 fails', async () => {
  await withStub({ modules: served(), missingRoute: '/funnel/journeys' }, async (c) => {
    const r = await checks['K8.2'](c);
    assert.equal(r.status, 'fail');
    assert.match(r.detail ?? '', /funnel \/funnel\/journeys: 404/);
  });
});

test('K8.1: a list that breaks the schema, or carries x_fos, fails', async () => {
  await withStub({ modules: served(), list: { v: 2, modules: served() } }, async (c) => {
    assert.equal((await checks['K8.1'](c)).status, 'fail');
  });
  const withX = served().map((m) => ({ ...m, x_fos: { private: false } }));
  await withStub({ modules: withX }, async (c) => {
    const r = await checks['K8.1'](c);
    assert.equal(r.status, 'fail');
    assert.match(r.detail ?? '', /x_fos/);
  });
});

test('K8.3: a window page the module endpoint does not list fails', async () => {
  await withStub({ modules: served(), one: (id) => (id === 'studio' ? { ...served().find((m) => m.id === 'studio'), windows: [] } : served().find((m) => m.id === id)) }, async (c) => {
    const r = await checks['K8.3'](c);
    assert.equal(r.status, 'fail');
    assert.match(r.detail ?? '', /studio:queue \(module\) does not resolve/);
  });
});

test('K8: no server is a fail, never a throw', async () => {
  const c = ctx(new URL('http://127.0.0.1:1'));
  for (const id of ['K8.1', 'K8.2', 'K8.3']) {
    const r = await checks[id](c).catch((e: Error) => ({ status: 'fail' as const, detail: e.message }));
    assert.equal(r.status, 'fail', id);
  }
});
