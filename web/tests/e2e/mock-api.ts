import type { Page, Route } from '@playwright/test';
import { WELCOME_CHECK_KEY } from '../../src/lib/welcome-check';
import { connectionsMock, type ConnectionsMockOptions } from './mocks/connections';
import { settingsMock, settingsState, type SettingsMockOptions } from './mocks/settings';
import { AGENTS_EMPTY, agentsMock } from './mocks/agents';
import { computeMock } from './mocks/compute';
import { BRAIN_EMPTY, brainMock } from './mocks/brain';
import { FUNNEL_EMPTY, funnelMock } from './mocks/funnel';
import { empty as STUDIO_EMPTY, studioMock } from './mocks/studio';
import { layoutStates as skillsStates, skillsMock } from './mocks/skills';
import { BLUEPRINT_EMPTY, blueprintMock } from './mocks/blueprint';
import { USAGE_EMPTY, usageMock } from './mocks/usage';
import { homeMock } from './mocks/home';
import { LAB_EMPTY_WORLD, labMock } from './mocks/lab';
import { w13Mock } from './mocks/w13';
import { demoMock } from './mocks/demo';
import { w14Mock } from './mocks/w14';
import { mfaMock, type MfaMockOptions } from './mocks/mfa';
import { appsMock } from './mocks/apps';
import { canvasMock } from './mocks/canvas';

/**
 * The e2e stand-in for the FounderOS API (SPEC §6.13: fakes never show as live).
 * Shapes follow docs/founderos/openapi.yaml where it exists and the module specs
 * where it doesn't yet (M10 §5.3 for connections, M12 §5.2 for settings).
 * Replace these with the Go fakes once `make fos-dev` runs under Playwright.
 *
 * M12's Settings routes (and the public invite routes) answer from
 * mocks/settings.ts, a small stateful server; `modules` still overrides the
 * module list when a test sets it. `/api/v1/fos/system` answers with no fake
 * on unless a test sets `fakes` (or null for a 404).
 */
export const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';

export type ConnectionState = 'live' | 'key_saved' | 'error' | 'not_set_up';

/** The M10 catalogue's connector slugs (spec/modules/M10-connections.md §4.3). */
export const CONNECTION_SLUGS = [
  'optimalengine',
  'miosa',
  'contentlab',
  'llm',
  'zernio',
  'apify',
  'trakyo',
  'attio',
  'gohighlevel',
  'stripe',
  'manychat',
  'gmail',
  'googlecalendar',
  'microsoft',
  'slack',
  'notion',
  'linear',
  'hubspot',
  'fathom',
  'clickup',
  'airtable',
] as const;

export const E2E_CSRF = 'e2e-csrf-token';

export type MockUser = { id: string; name: string | null; email: string; password: string };
export type MockWorkspace = { id: string; name: string; slug: string; owner_id: string };
export type MockNotification = { id: string; title: string; body?: string; created_at: string; is_read: boolean; metadata?: Record<string, unknown> };

export const E2E_USER: MockUser = { id: 'user-e2e', name: 'Ada Founder', email: 'ada@example.com', password: 'Correct-Horse-Battery' };
export const E2E_WORKSPACE_ID = 'ws-e2e';
export const E2E_SESSION_ID = 'sess-e2e';
export const E2E_WORKSPACES: MockWorkspace[] = [{ id: E2E_WORKSPACE_ID, name: 'Northwind', slug: 'northwind', owner_id: E2E_USER.id }];

export type MockApiOptions = {
  /** Every connection reports this state. Default `not_set_up`: a fresh install. */
  connections?: ConnectionState;
  /**
   * W11-22: `empty` asks each module's mock for its `empty` fixture (zero rows,
   * sources live; connections default to `live`). See EMPTY_FIXTURES.
   */
  data?: 'ready' | 'empty';
  /** Events the workspace stream sends once, as {id, topic, type, subject_id, at, data}. */
  events?: Record<string, unknown>[];
  /** The account that exists. Default E2E_USER. */
  user?: MockUser;
  /** Start signed in. Default true. */
  signedIn?: boolean;
  /** The user's workspaces. Default: Northwind (ws-e2e). */
  workspaces?: MockWorkspace[];
  /** Active fakes for GET /api/v1/fos/system (X12 `SystemStatus`); null answers 404. Default: none on. */
  fakes?: string[] | null;
  /** GET /api/v1/fos/system's `install_operator` (W01-SEC-12c). Default true: the first owner set the install up. */
  installOperator?: boolean;
  /** GET /api/v1/fos/settings/modules items; null answers 404. Default: the Settings mock (all on). */
  modules?: { module: string; enabled: boolean; locked?: boolean }[] | null;
  /** The unread count; null makes the route fail with 500. Default 0. */
  unread?: number | null;
  notifications?: MockNotification[];
  /** The Settings mock (mocks/settings.ts): shared state, viewer, session, needs. */
  settings?: SettingsMockOptions;
  /** W01-SEC-06's MFA and re-auth routes (mocks/mfa.ts). Default: MFA off, not required. */
  mfa?: MfaMockOptions;
  /** The Connections mock (mocks/connections.ts): per-slug states, fakes, what a check turns a key into. */
  connectionsOptions?: ConnectionsMockOptions;
  /**
   * The once-per-session /welcome check (M12 §3.9) has already run for this
   * page, so it lands where it navigates. Default true; set false to test the
   * first-run redirect.
   */
  welcomeChecked?: boolean;
};

export type MockApi = {
  /** `METHOD /path` of every call the mock had no answer for. Tests fail when it isn't empty. */
  unmocked: string[];
  /** Every request the app made to the API. */
  calls: { method: string; url: URL; headers: Record<string, string>; body: unknown }[];
  /** Mutable server state. */
  state: { signedIn: boolean; workspaces: MockWorkspace[]; fakes: string[] | null; data: 'ready' | 'empty'; emptyFixtures: string[] };
};

/** The module mocks mockApi mounts, one per file in mocks/. */
export const MOCK_MODULES = ['connections', 'settings', 'agents', 'compute', 'brain', 'funnel', 'studio', 'skills', 'blueprint', 'lab', 'usage', 'home', 'w13', 'w14', 'apps'] as const;
export type MockModule = (typeof MOCK_MODULES)[number];

/**
 * W11-22: each module's `empty` fixture for `data: 'empty'`, as options its
 * mock reads (zero rows, sources live). Every module with rows of its own has
 * one; `none` is only for a module with no rows to empty, or whose default
 * world is already empty, and says why (NO_EMPTY_FIXTURE). Owners keep theirs
 * here (W11 §4.2).
 */
export const EMPTY_FIXTURES: Record<MockModule, { options: Record<string, unknown> } | { none: string }> = {
  connections: { none: 'The board lists the catalogue; it has no rows of its own to empty' },
  settings: { none: 'Settings is a form over the workspace; there are no rows to empty' },
  agents: { options: { agents: AGENTS_EMPTY } },
  compute: { none: "Compute's default mock is already empty: no computers, no sandboxes" },
  brain: { options: { brain: BRAIN_EMPTY } },
  funnel: { options: { funnel: FUNNEL_EMPTY } },
  studio: { options: STUDIO_EMPTY },
  skills: { options: { skills: (skillsStates.empty.api as { skills: unknown }).skills } },
  blueprint: { options: { blueprint: BLUEPRINT_EMPTY } },
  lab: { options: { lab: { world: LAB_EMPTY_WORLD } } },
  usage: { options: { usage: USAGE_EMPTY } },
  home: { options: { home: { world: 'fresh' } } },
  w13: { none: 'W13 (desktop, Canopy, This Mac) answers install state, not workspace rows' },
  apps: { none: "2.2 P: the registry lists the 15 module manifests and the member's pins start empty" },
  w14: { options: { w14: { approvals: [], glance: { as_of: '2026-11-25T10:00:00Z', revenue: { state: 'ok', today_cents: 0, month_cents: 0, currency: 'USD' }, usage: { state: 'ok', today_cost_cents: 0, today_tokens: 0, week: [0, 0, 0, 0, 0, 0, 0] }, needs_you: { approvals: 0, reviews: 0, failed_runs: 0 }, compute: { state: 'ok', running: 0, burn_cents_per_hour: 0, unknown_rate_count: 0 } } } } },
};

/** The modules with no empty fixture: no workspace rows of their own, or a default world that is already empty (W11-22). */
export const NO_EMPTY_FIXTURE: readonly MockModule[] = ['connections', 'settings', 'compute', 'w13', 'apps'];

/** The options with every module's empty fixture merged in (the test's own options win). */
export function withEmptyData(opts: MockApiOptions): { opts: MockApiOptions; applied: string[] } {
  const merged: Record<string, unknown> = { ...opts, connections: opts.connections ?? 'live' };
  const applied: string[] = [];
  for (const [module, f] of Object.entries(EMPTY_FIXTURES)) {
    if (!('options' in f)) continue;
    for (const [k, v] of Object.entries(f.options)) {
      const own = (opts as Record<string, unknown>)[k];
      merged[k] = own && typeof own === 'object' && v && typeof v === 'object' ? { ...(v as object), ...(own as object) } : (own ?? v);
    }
    applied.push(module);
  }
  return { opts: merged as MockApiOptions, applied };
}

type Handler = (route: Route, url: URL, body: unknown) => Promise<void>;

export async function mockApi(page: Page, given: MockApiOptions = {}): Promise<MockApi> {
  const empty = given.data === 'empty' ? withEmptyData(given) : { opts: given, applied: [] };
  const opts = empty.opts;
  const connState = opts.connections ?? 'not_set_up';
  const user = opts.user ?? E2E_USER;
  const api: MockApi = {
    unmocked: [],
    calls: [],
    state: {
      signedIn: opts.signedIn ?? true,
      workspaces: [...(opts.workspaces ?? E2E_WORKSPACES)],
      fakes: opts.fakes === undefined ? [] : opts.fakes,
      data: opts.data ?? 'ready',
      emptyFixtures: empty.applied,
    },
  };

  const connections = connectionsMock({ state: connState, ...opts.connectionsOptions });

  const settingsUser = opts.settings?.user ?? { id: user.id, name: user.name, email: user.email };
  const settingsShared = opts.settings?.state ?? settingsState({ owner: settingsUser });
  const settings = settingsMock({ user: settingsUser, isSignedIn: () => api.state.signedIn, connectionState: connState, ...opts.settings, state: settingsShared });
  /** Upstream lists workspaces by membership: once an invite makes this user a member, the workspace is theirs too. */
  const syncMembership = () => {
    const w = settingsShared.workspace;
    if (!settingsShared.members.some((m) => m.user_id === settingsUser.id) || api.state.workspaces.some((x) => x.id === w.id)) return;
    const owner = settingsShared.members.find((m) => m.role === 'owner')?.user_id ?? '';
    api.state.workspaces.push({ id: w.id, name: w.name, slug: w.slug, owner_id: owner });
  };
  const publicUser = { id: user.id, name: user.name, email: user.email, emailVerified: true, image: null };
  const authed = (h: Handler): Handler => (route, url, body) => (api.state.signedIn ? h(route, url, body) : json(route, { error: 'Not authenticated' }, 401));
  const csrf = (h: Handler): Handler => (route, url, body) =>
    route.request().headers()['x-csrf-token'] === E2E_CSRF ? h(route, url, body) : json(route, { error: 'CSRF token missing in header', code: 'csrf_header_missing' }, 403);
  const stream = (route: Route, events: string) =>
    // `retry` keeps the browser from reconnecting while the test runs.
    route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `retry: 3600000\n\n: heartbeat\n\n${events}` });

  const handlers: Record<string, Handler> = {
    'GET /api/v1/auth/csrf': (route) => json(route, { csrf_token: E2E_CSRF }),
    // The specs sign in with accounts: the install runs with FOS_SIGN_IN=1.
    'GET /api/v1/auth/config': (route) => json(route, { sign_in: true }),
    'GET /api/v1/auth/session': (route) =>
      json(
        route,
        api.state.signedIn
          ? { user: publicUser, session: { id: E2E_SESSION_ID, userId: user.id, expiresAt: '2099-01-01T00:00:00Z' } }
          : { user: null, session: null },
      ),
    'POST /api/v1/auth/sign-in/email': csrf((route, _url, body) => {
      const b = (body ?? {}) as { email?: string; password?: string };
      if (b.email !== user.email || b.password !== user.password) return json(route, { error: 'Invalid email or password' }, 401);
      api.state.signedIn = true;
      return json(route, { user: { id: user.id, email: user.email, name: user.name ?? '' } });
    }),
    'POST /api/v1/auth/sign-up/email': csrf((route, _url, body) => {
      const b = (body ?? {}) as { email?: string; password?: string; name?: string };
      if (!b.email || !b.password || !b.name) return json(route, { error: 'Invalid request' }, 400);
      if (b.email === user.email) return json(route, { error: 'User already exists' }, 409);
      api.state.signedIn = true;
      return json(route, { user: { id: user.id, email: b.email, name: b.name }, message: 'Account created successfully' }, 201);
    }),
    'POST /api/v1/auth/sign-out': csrf((route) => {
      api.state.signedIn = false;
      return json(route, { message: 'Logged out' });
    }),
    'GET /api/v1/workspaces': authed((route) => json(route, { workspaces: api.state.workspaces })),
    'POST /api/v1/workspaces': authed(
      csrf((route, _url, body) => {
        const name = String((body as { name?: string } | null)?.name ?? '').trim();
        if (!name) return json(route, { error: 'name is required' }, 400);
        const w: MockWorkspace = { id: `ws-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`, name, slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), owner_id: user.id };
        api.state.workspaces.push(w);
        return json(route, w, 201);
      }),
    ),
    'GET /api/v1/notifications/unread-count': authed((route) =>
      opts.unread === null ? json(route, { error: 'notifications unavailable' }, 500) : json(route, { count: opts.unread ?? 0 }),
    ),
    'GET /api/v1/notifications': authed((route) =>
      json(route, {
        data: (opts.notifications ?? []).map((n) => ({ user_id: user.id, type: 'system', priority: 'normal', ...n })),
        pagination: { page: 1, page_size: 50, total: (opts.notifications ?? []).length },
      }),
    ),
    'GET /api/v1/notifications/stream': authed((route) => stream(route, 'event: connected\ndata: {}\n\n')),
    'GET /api/v1/fos/system': authed((route) => {
      const f = api.state.fakes;
      if (!f) return notLanded(route);
      // Every fake answers as key_saved, never live (§6.13).
      const services = f.map((name) => ({ service: name, label: name, state: 'key_saved', fake: true, scenario: 'ok', checked_at: '2026-11-22T10:00:00Z' }));
      return json(route, { fakes_on: f.length > 0, fakes: f, live_spend: { allowed: false, cap_usd: 0, used_usd: 0 }, services, install_operator: opts.installOperator ?? true });
    }),
    ...(opts.modules !== undefined
      ? { 'GET /api/v1/fos/settings/modules': authed((route) => (opts.modules ? json(route, { items: opts.modules }) : notLanded(route))) }
      : {}),
    // 2.2 T: a fresh install's Terminals lists (Go answers [] for each). mockTerminals (mocks/terminals.ts) routes
    // /api/v1/fos/terminals/** after this and wins for a spec that seeds projects, workspaces or sessions.
    'GET /api/v1/fos/terminals/projects': authed((route) => json(route, [])),
    'GET /api/v1/fos/terminals/workspaces': authed((route) => json(route, [])),
    'GET /api/v1/fos/terminals/sessions': authed((route) => json(route, [])),
    'GET /api/v1/fos/events': (route) =>
      stream(route, (opts.events ?? []).map((e) => `id: ${String(e.id)}\nevent: ${String(e.topic)}\ndata: ${JSON.stringify(e)}\n\n`).join('')),
  };

  if (opts.welcomeChecked ?? true) {
    await page.addInitScript(
      ([key, sid]) => {
        // Top frame only: a sandboxed embed has no storage.
        if (window === window.top) localStorage.setItem(key, sid);
      },
      [WELCOME_CHECK_KEY, E2E_SESSION_ID] as const,
    );
  }

  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    const handler = handlers[`${req.method()} ${url.pathname}`];
    const explicitModules = opts.modules !== undefined && req.method() === 'GET' && url.pathname === '/api/v1/fos/settings/modules';
    if (!explicitModules && (await settings({ method: req.method(), url, body, route }))) {
      if (url.pathname === '/api/v1/fos/invites/redeem') syncMembership();
      return;
    }
    if (await connections({ method: req.method(), url, body, route })) return;
    if (handler) return handler(route, url, body);
    // A terminal workspace's layout: Go answers the empty layout when none is stored (mocks/terminals.ts does the same).
    if (req.method() === 'GET' && /^\/api\/v1\/fos\/terminals\/workspaces\/[^/]+\/layout$/.test(url.pathname))
      return authed((r) => json(r, { version: 1, tabs: [], activeTabId: null }))(route, url, body);
    api.unmocked.push(`${req.method()} ${url.pathname}`);
    return json(route, { error: { code: 'e2e_unmocked', message: 'This call has no e2e mock' } }, 501);
  });
  await agentsMock(page, api, opts, connState);
  await computeMock(page, api, opts);
  await brainMock(page, api, opts, opts.connectionsOptions?.states?.optimalengine ?? connState);
  await funnelMock(page, api, opts, connState);
  await studioMock(page, api, opts, connState);
  await skillsMock(page, api, opts, opts.connectionsOptions?.states?.optimalengine ?? connState);
  await blueprintMock(page, api, opts, opts.connectionsOptions?.states?.llm ?? connState);
  await labMock(page, api, opts, connState);
  await usageMock(page, api, opts);
  await w13Mock(page, api, opts);
  await demoMock(page, api, opts);
  // 2.2 P: the module registry and the Apps drawer's state and pins.
  await appsMock(page, api, opts, connState);
  await canvasMock(page, api, opts); // 2.2 C: /fos/canvas (C's mock, web/tests/e2e/mocks/canvas.ts)
  // M01 Home last: its view=team graph route and approval decisions win; it falls back for everything else.
  await homeMock(page, api, opts, connState);
  // W14 after Home: the phone's glance, approvals list, notification targets and push; it falls back for the rest.
  await w14Mock(page, api, opts);
  // W01-SEC-06 last: MFA state, enrolment, re-auth and the sign-in challenge (it falls back for the rest).
  await mfaMock(page, api, opts, user);

  return api;
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    // W13-17: the editor reads the files ETag cross-origin.
    'access-control-expose-headers': 'etag',
    vary: 'Origin',
  };
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** A route the Go side hasn't registered yet. */
function notLanded(route: Route) {
  return json(route, { error: 'page not found' }, 404);
}
