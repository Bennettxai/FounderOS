import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiClient } from '@/api/client';
import { clearCsrfToken } from '@/api/csrf';
import { setWorkspaceId } from '@/api/workspace';

// A stand-in contract so these tests do not depend on the generated schema.
type Thing = { id: string };
type Ok<T> = { 200: { headers: Record<string, unknown>; content: { 'application/json': T } } };
type TestPaths = {
  '/api/v1/fos/things': {
    parameters: { query?: never; header?: never; path?: never; cookie?: never };
    get: { parameters: { query?: never; header?: never; path?: never; cookie?: never }; requestBody?: never; responses: Ok<Thing[]> };
    post: {
      parameters: { query?: never; header?: never; path?: never; cookie?: never };
      requestBody: { content: { 'application/json': { name: string } } };
      responses: Ok<Thing> & { 403: { headers: Record<string, unknown>; content: { 'application/json': { code: string } } } };
    };
  };
};

const BASE = 'http://api.test';

function fakeServer() {
  const seen: Request[] = [];
  let csrfIssued = 0;
  let rejectNextWith: string | null = null;
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push(req);
    const { pathname } = new URL(req.url);
    if (pathname === '/api/v1/auth/csrf') return Response.json({ csrf_token: `tok-${++csrfIssued}` });
    if (req.method === 'POST' && rejectNextWith) {
      const code = rejectNextWith;
      rejectNextWith = null;
      return Response.json({ code }, { status: 403 });
    }
    return Response.json(req.method === 'GET' ? [] : { id: 't1' });
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    seen,
    things: () => seen.filter((r) => new URL(r.url).pathname === '/api/v1/fos/things'),
    csrfCalls: () => seen.filter((r) => new URL(r.url).pathname === '/api/v1/auth/csrf').length,
    rejectNext: (code: string) => (rejectNextWith = code),
  };
}

describe('API client', () => {
  beforeEach(() => {
    clearCsrfToken();
    setWorkspaceId(null);
  });
  afterEach(() => setWorkspaceId(null));

  it('sends cookies and X-Workspace-ID, and no CSRF token on reads', async () => {
    const s = fakeServer();
    setWorkspaceId('ws-42');
    const api = createApiClient<TestPaths>({ baseUrl: BASE, fetch: s.fetch });
    const { data } = await api.GET('/api/v1/fos/things');
    expect(data).toEqual([]);
    const [req] = s.things();
    expect(req!.credentials).toBe('include');
    expect(req!.headers.get('X-Workspace-ID')).toBe('ws-42');
    expect(req!.headers.get('X-CSRF-Token')).toBeNull();
    expect(s.csrfCalls()).toBe(0);
  });

  it('omits X-Workspace-ID when no workspace is selected', async () => {
    const s = fakeServer();
    const api = createApiClient<TestPaths>({ baseUrl: BASE, fetch: s.fetch });
    await api.GET('/api/v1/fos/things');
    expect(s.things()[0]!.headers.has('X-Workspace-ID')).toBe(false);
  });

  it('fetches the CSRF token once from /api/v1/auth/csrf and sends it on every mutation', async () => {
    const s = fakeServer();
    const api = createApiClient<TestPaths>({ baseUrl: BASE, fetch: s.fetch });
    await api.POST('/api/v1/fos/things', { body: { name: 'a' } });
    await api.POST('/api/v1/fos/things', { body: { name: 'b' } });
    expect(s.csrfCalls()).toBe(1);
    const csrfReq = s.seen.find((r) => r.url.endsWith('/api/v1/auth/csrf'))!;
    expect(csrfReq.credentials).toBe('include');
    expect(s.things().map((r) => r.headers.get('X-CSRF-Token'))).toEqual(['tok-1', 'tok-1']);
  });

  it('drops a rejected CSRF token and fetches a fresh one for the next mutation', async () => {
    const s = fakeServer();
    const api = createApiClient<TestPaths>({ baseUrl: BASE, fetch: s.fetch });
    s.rejectNext('csrf_token_mismatch');
    const first = await api.POST('/api/v1/fos/things', { body: { name: 'a' } });
    expect(first.response.status).toBe(403);
    await api.POST('/api/v1/fos/things', { body: { name: 'b' } });
    expect(s.csrfCalls()).toBe(2);
    expect(s.things()[1]!.headers.get('X-CSRF-Token')).toBe('tok-2');
  });

  it('keeps the token after a 403 that is not about CSRF', async () => {
    const s = fakeServer();
    const api = createApiClient<TestPaths>({ baseUrl: BASE, fetch: s.fetch });
    s.rejectNext('forbidden_role');
    await api.POST('/api/v1/fos/things', { body: { name: 'a' } });
    await api.POST('/api/v1/fos/things', { body: { name: 'b' } });
    expect(s.csrfCalls()).toBe(1);
  });
});
