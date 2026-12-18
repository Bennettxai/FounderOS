import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

// The team site comes from the environment; set it before content-os loads.
vi.hoisted(() => { process.env.FOUNDEROS_CONTENT_URL = 'https://content.example.test'; });
import { contentHandler } from '../src/main/content-os';
import { APPS_PARTITION, routeOfUrl } from '../src/shared/apps';
import { appUrl, guestNavigation, isSafeExternalUrl } from '../src/shared/urls';
import { checkWebviewAttach } from '../src/main/webview-guard';

const base = 'https://mini.test:8443';
const origin = 'founderos-content://app';
const service = 'https://content.example.test';
const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'local-calendar-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'index.html'), '<main>local</main>');
  writeFileSync(path.join(dir, 'assets/local.js'), 'let local = true');
  const remote = vi.fn(async (_url: string, _opts: RequestInit) => Response.json({ ok: true }, {
    headers: { 'set-cookie': 'opaque=fixture', 'access-control-allow-origin': '*' },
  }));
  const serve = contentHandler(dir, remote);
  const get = (route: string, init?: RequestInit) => serve(new Request(origin + route, init));
  return { get, remote, dir };
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('only the Content app and its canvas card use the private in-app address', () => {
  const local = appUrl(base, '/content');
  expect(local).toBe(origin + '/');
  expect(routeOfUrl(local, base)).toBe('/content');
  expect(appUrl(base, '/content/lead-magnets')).toBe(base + '/content/lead-magnets');
  expect(guestNavigation(local, base)).toBe('allow');
  expect(isSafeExternalUrl(local)).toBe(false);
  expect(checkWebviewAttach({ src: local, partition: APPS_PARTITION }, base).ok).toBe(true);
  for (const bad of [origin + '.evil/', origin + '/api/state', origin + ':23/', 'founderos-content://user@app/', service]) {
    expect(checkWebviewAttach({ src: bad, partition: APPS_PARTITION }, base).ok).toBe(false);
  }
  expect(checkWebviewAttach({ src: local, partition: 'other' }, base).ok).toBe(false);
});

test('the document and its assets come from disk, never the remote website', async () => {
  const { get, remote, dir } = fixture();
  const doc = await get('/');
  expect(await doc.text()).toBe('<main>local</main>');
  expect(doc.headers.get('content-security-policy')).toContain("script-src 'self'");
  expect((await get('/assets/local.js')).headers.get('content-type')).toMatch(/javascript/);
  expect(await (await get('/assets/local.js')).text()).toContain('let local');
  rmSync(path.join(dir, 'index.html'));
  const unavailable = await get('/');
  expect(unavailable.status).toBe(503);
  expect(await unavailable.text()).toContain('Content OS');
  expect(remote).not.toHaveBeenCalled();
});

test('only the team endpoints get requests, preserving edits, query and playback ranges', async () => {
  const { get, remote } = fixture();
  const op = JSON.stringify({ type: 'edit', id: 'demo' });
  const res = await get('/api/state', { method: 'POST', body: op, headers: { 'x-calendar-client': 'desktop', 'content-type': 'application/json', authorization: 'not forwarded' } });
  expect(res.status).toBe(200);
  expect(res.headers.has('set-cookie')).toBe(false);
  expect(res.headers.has('access-control-allow-origin')).toBe(false);
  expect(await res.json()).toEqual({ ok: true });
  expect(remote).toHaveBeenCalledTimes(1);
  const [url, opts] = remote.mock.calls[0]!;
  expect(url).toBe(service + '/api/state');
  expect(opts).toMatchObject({ method: 'POST', credentials: 'include', redirect: 'manual' });
  expect(new Headers(opts.headers).has('authorization')).toBe(false);
  expect(new Headers(opts.headers).has('x-calendar-client')).toBe(false);
  expect(await new Response(opts.body).text()).toBe(op);
  await get('/api/social?shot=1');
  expect(remote.mock.calls[1]![0]).toBe(service + '/api/social?shot=1');
  await get('/api/state?video=one&version=2', { headers: { range: 'bytes=0-30' } });
  expect(new Headers(remote.mock.calls[2]![1].headers).get('range')).toBe('bytes=0-30');
});

test('no arbitrary files, proxy destinations, pipeline calls or cross-site writes', async () => {
  const { get, remote, dir } = fixture();
  symlinkSync(path.join(dir, 'index.html'), path.join(dir, 'assets', 'redirect.js'));
  for (const route of ['/.env', '/assets/redirect.js', '/assets/%2e%2e%2fsecret.js', '//evil.test', '/api/pipeline', '/__logout', '/api/state/extra']) {
    expect((await get(route)).ok, route).toBe(false);
  }
  for (const headers of [{ origin: 'https://example.org' }, { origin: 'null' }, { origin: '' }, { origin }]) {
    expect((await get('/api/state', { method: 'POST', headers, body: '{}' })).ok).toBe(false);
  }
  for (const source of ['null', 'https://example.org']) {
    const headers = { origin: source, 'x-calendar-client': 'desktop', 'content-type': 'application/json' };
    expect((await get('/api/state', { method: 'POST', headers, body: '{}' })).ok).toBe(false);
  }
  expect((await get('/api/state', { method: 'OPTIONS' })).ok).toBe(false);
  expect((await get('/__auth', { method: 'POST', headers: { origin }, body: new URLSearchParams() })).ok).toBe(false);
  expect(remote).not.toHaveBeenCalled();
});

test('login and logout use the existing team gate without loading its web client', async () => {
  const { get, remote } = fixture();
  remote.mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: '/' } }));
  const headers = { origin, 'x-calendar-client': 'desktop' };
  expect((await get('/__auth', { method: 'POST', headers, body: new URLSearchParams() })).status).toBe(204);
  expect(remote.mock.calls[0]![0]).toBe(service + '/__auth');
  remote.mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: '/' } }));
  expect((await get('/__logout', { method: 'POST', headers })).status).toBe(204);
  remote.mockRejectedValueOnce(new Error('private network details'));
  const offline = await get('/api/state');
  expect(offline.status).toBe(503);
  expect(await offline.text()).not.toContain('private network');
});
