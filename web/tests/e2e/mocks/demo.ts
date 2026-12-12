import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for W12's Settings switch (docs/founderos/openapi/demo.yaml).
 * Default: the install doesn't allow it (available false), so the section is
 * absent. With `allowed`, GET walks a create through progress to ready, one
 * step per poll; inside the demo workspace (its id selected) GET answers available false and the write routes 404, as the server does.
 */
type S = components['schemas'];

export type DemoMockOptions = {
  /** FOS_DEMO_WORKSPACE=allow. Default false. */
  allowed?: boolean;
  /** Start already on and ready. */
  ready?: boolean;
  /** The page is inside the demo workspace: GET says available false, the write routes 404, as on the server. */
  inside?: boolean;
};

export const DEMO_WORKSPACE_ID = '7e57d0c0-0000-4000-8000-00000000d3e0';

export function withDemo(demo: DemoMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, demo } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/settings/demo';
const STEPS = ['Starting', 'Adding the team and its agents', 'Adding clients, leads and deals', 'Adding videos and edits', 'Adding the Brain'];

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    headers: { ...cors(route), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export async function demoMock(page: Page, api: MockApi, opts: MockApiOptions & { demo?: DemoMockOptions }) {
  const o = opts.demo ?? {};
  let state: S['DemoStatus']['state'] = o.ready ? 'ready' : 'off';
  let polls = 0;
  const status = (): S['DemoStatus'] => {
    if (state === 'generating') {
      polls++;
      if (polls > STEPS.length) state = 'ready';
    }
    const on = state !== 'off';
    const progress = state === 'generating' ? Math.min(95, polls * 20) : state === 'ready' ? 100 : 0;
    return {
      available: !!o.allowed,
      state,
      workspace: on ? { id: DEMO_WORKSPACE_ID, name: 'Pinecrest' } : null,
      progress,
      step: state === 'generating' ? STEPS[Math.min(polls, STEPS.length - 1)]! : null,
      as_of: state === 'ready' ? '2026-11-24' : null,
      world_version: state === 'ready' ? 1 : null,
      error: null,
    };
  };
  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith(P)) return route.fallback();
    const body = req.postData() ? JSON.parse(req.postData()!) : null;
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    const inside = !!o.inside || req.headers()['x-workspace-id'] === DEMO_WORKSPACE_ID;
    if (!o.allowed || inside) {
      // The server's GET answers available false here; the write routes 404.
      if (req.method() === 'GET' && url.pathname === P) return json(route, { ...status(), available: false, state: 'off', workspace: null, progress: 0, step: null, as_of: null, world_version: null });
      return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
    }
    if (req.method() === 'GET' && url.pathname === P) return json(route, status());
    if (req.method() === 'PUT' && url.pathname === P) {
      if (body?.on) {
        if (state === 'off') {
          state = 'generating';
          polls = 0;
        }
      } else state = 'off';
      return json(route, status(), 202);
    }
    if (req.method() === 'POST' && url.pathname === `${P}/regenerate`) {
      state = 'generating';
      polls = 0;
      return json(route, status(), 202);
    }
    return json(route, { error: { code: 'not_found', message: 'Not found.', ref: 'e2e' } }, 404);
  });
}
