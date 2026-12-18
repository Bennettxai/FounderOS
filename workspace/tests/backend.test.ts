import { describe, expect, test } from 'vitest';
import { BACKEND_PATHS, fetchOrg, type Fetcher } from '../src/main/backend';

const BASE = 'https://mini.test:8443';

const DEPARTMENTS = { departments: [{ id: 'dept-sales', name: 'Sales', slug: 'sales', tagline: '', color: '#fff', order: 1 }] };
const AGENTS = {
  agents: [
    {
      id: 'sales-agent',
      departmentId: 'dept-sales',
      name: 'Sales Agent',
      role: 'r',
      status: 'active',
      tier: 'lead',
      description: '',
      model: '',
      tools: [],
      parentId: null,
      instance: 'builtin',
    },
  ],
};

const ACTIVITY = {
  events: [{ kind: 'run', agentId: 'sales-agent', at: '2026-12-10T23:00:18.690Z', summary: 'Pipeline checked', ok: true }],
};

type Call = { url: string; method: string };

function fetcher(routes: Record<string, { status: number; body: unknown } | Error>, calls: Call[] = []): Fetcher {
  return async (url, init) => {
    calls.push({ url, method: init.method });
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (!r) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
}

describe('fetchOrg: the BUILD canvas data, read-only from the mini', () => {
  const ORG_ROUTES = {
    [`${BASE}/api/departments`]: { status: 200, body: DEPARTMENTS },
    [`${BASE}/api/agents`]: { status: 200, body: AGENTS },
  };

  test('GETs departments, agents and activity and validates each', async () => {
    const calls: Call[] = [];
    const r = await fetchOrg(fetcher({ ...ORG_ROUTES, [`${BASE}/api/agents/activity`]: { status: 200, body: ACTIVITY } }, calls), BASE);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.departments.map((d) => d.id)).toEqual(['dept-sales']);
      expect(r.agents.map((a) => a.id)).toEqual(['sales-agent']);
      expect(r.activity?.map((e) => e.summary)).toEqual(['Pipeline checked']);
      expect(r.activityError).toBeNull();
      expect(r.url).toBe(BASE);
    }
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET']);
    expect(calls.map((c) => c.url).sort()).toEqual([
      `${BASE}/api/agents`,
      `${BASE}/api/agents/activity`,
      `${BASE}/api/departments`,
    ]);
  });

  test('only ever reads the allowlisted paths', () => {
    expect(BACKEND_PATHS).toEqual({
      departments: '/api/departments',
      agents: '/api/agents',
      activity: '/api/agents/activity',
    });
  });

  test('activity is extra: when it fails the org still draws, and says why the feed is missing', async () => {
    const down = await fetchOrg(fetcher({ ...ORG_ROUTES, [`${BASE}/api/agents/activity`]: { status: 500, body: {} } }), BASE);
    expect(down).toMatchObject({ ok: true, activity: null });
    if (down.ok) expect(down.activityError).toContain('500');

    const odd = await fetchOrg(fetcher({ ...ORG_ROUTES, [`${BASE}/api/agents/activity`]: { status: 200, body: { events: 'no' } } }), BASE);
    expect(odd).toMatchObject({ ok: true, activity: null });
    if (odd.ok) expect(odd.activityError).toContain('/api/agents/activity');

    const thrown = await fetchOrg(fetcher({ ...ORG_ROUTES, [`${BASE}/api/agents/activity`]: new TypeError('socket hang up') }), BASE);
    expect(thrown).toMatchObject({ ok: true, activity: null });
    if (thrown.ok) expect(thrown.activityError).toContain('socket hang up');
  });

  test('a network failure is "unreachable", with the reason', async () => {
    const r = await fetchOrg(fetcher({ [`${BASE}/api/departments`]: new TypeError('fetch failed: ENOTFOUND') }), BASE);
    expect(r).toMatchObject({ ok: false, reason: 'unreachable', url: BASE });
    if (!r.ok) expect(r.message).toContain('ENOTFOUND');
  });

  test('a non-2xx answer is an http failure naming the status', async () => {
    const r = await fetchOrg(
      fetcher({ [`${BASE}/api/departments`]: { status: 502, body: {} }, [`${BASE}/api/agents`]: { status: 200, body: AGENTS } }),
      BASE,
    );
    expect(r).toMatchObject({ ok: false, reason: 'http' });
    if (!r.ok) expect(r.message).toContain('502');
  });

  test('a body of the wrong shape is invalid, never half-shown', async () => {
    const r = await fetchOrg(
      fetcher({
        [`${BASE}/api/departments`]: { status: 200, body: DEPARTMENTS },
        [`${BASE}/api/agents`]: { status: 200, body: { agents: [{ id: 'x' }] } },
      }),
      BASE,
    );
    expect(r).toMatchObject({ ok: false, reason: 'invalid' });
  });

  test('a hung request times out as unreachable', async () => {
    const hang: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const r = await fetchOrg(hang, BASE, 30);
    expect(r).toMatchObject({ ok: false, reason: 'unreachable' });
    if (!r.ok) expect(r.message).toMatch(/timed out/);
  });
});
