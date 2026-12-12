import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';
import type { LayoutState } from '../layout/harness/states';
import { burnRoutes, type BurnMockOptions } from './burn';

/**
 * The e2e stand-in for M11's routes (docs/founderos/openapi/usage.yaml): a
 * small ledger. Every view is computed from the events a test seeds, so the
 * totals always equal their events; unknown costs stay null. The default is
 * a fresh install: no events, no budgets, credits and billing Not set up.
 *
 * mock-api.ts calls usageMock last, so these routes win; it also answers a
 * compute start with the 409 budget sentence once a hard-stop budget is
 * over its cap (the gate M11 plugs into M06).
 */
type S = components['schemas'];

export type MockEvent = {
  id: string;
  at?: string;
  kind: string;
  cents: number | null;
  agent?: { id: string; name: string };
  computer?: { id: string; name: string; deleted?: boolean };
  person?: { id: string; name: string };
  module?: string;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  provider?: string;
  credits?: number;
};

export type UsageMockOptions = {
  events?: MockEvent[];
  budgets?: S['UsageBudgetStatus'][];
  credits?: 'not_set_up' | 'fake' | 'error' | 'stale';
  billing?: 'not_set_up' | 'ok' | 'past_due' | 'no_customer' | 'error';
  /** The summary fails with 502 (error state). */
  summaryError?: boolean;
  /** W04: the burn routes (default not_configured, a fresh install). */
  burn?: BurnMockOptions;
};

export function withUsage(usage: UsageMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, usage } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/usage';
const NOW = new Date().toISOString();

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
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
const fail = (route: Route, status: number, code: string, message: string, detail?: unknown, setup?: string) =>
  json(
    route,
    {
      error: { code, message, detail, ref: 'e2e', ...(setup ? { setup } : {}) },
    },
    status,
  );

const KIND: Record<string, string> = {
  llm: 'Models',
  compute: 'Compute',
  apify: 'Apify',
  stt: 'Speech to text',
  storage: 'Storage',
  oe: 'OptimalEngine',
  other: 'Other',
};

function money(evs: MockEvent[]): S['UsageMoney'] {
  const known = evs.filter((e) => e.cents !== null);
  const k = known.reduce((a, e) => a + (e.cents ?? 0), 0);
  const credits = evs.some((e) => e.credits !== undefined) ? evs.reduce((a, e) => a + (e.credits ?? 0), 0) : null;
  return {
    cents: known.length ? k : null,
    known_cents: k,
    unknown_count: evs.length - known.length,
    credits,
  };
}

type Dim = 'agent' | 'computer' | 'module' | 'person' | 'kind' | 'provider' | 'model';

function keyOf(e: MockEvent, d: Dim): string | null {
  switch (d) {
    case 'agent':
      return e.agent?.id ?? null;
    case 'computer':
      return e.computer?.id ?? null;
    case 'person':
      return e.person?.id ?? null;
    case 'module':
      return e.module ?? null;
    case 'kind':
      return e.kind;
    case 'provider':
      return e.provider ?? null;
    case 'model':
      return e.model ?? null;
  }
}

function labelOf(e: MockEvent | undefined, d: Dim, key: string | null): { label: string; deleted: boolean } {
  if (key === null)
    return {
      label: {
        agent: 'No agent',
        computer: 'No computer',
        module: 'No module',
        person: 'No person',
        kind: 'Other',
        provider: 'Provider not given',
        model: 'Model not given',
      }[d],
      deleted: false,
    };
  if (d === 'agent') return { label: e?.agent?.name ?? 'Deleted agent', deleted: !e?.agent };
  if (d === 'computer') return e?.computer?.deleted ? { label: 'Deleted computer', deleted: true } : { label: e?.computer?.name ?? 'Deleted computer', deleted: false };
  if (d === 'person') return { label: e?.person?.name ?? 'Former member', deleted: false };
  if (d === 'kind') return { label: KIND[key] ?? key, deleted: false };
  return { label: key, deleted: false };
}

function period(url: URL): S['UsagePeriod'] {
  const kind = (url.searchParams.get('period') ?? 'month') as S['UsagePeriod']['kind'];
  return {
    kind,
    at: url.searchParams.get('at') ?? NOW.slice(0, 10),
    start: '2026-11-01T00:00:00Z',
    end: '2026-12-01T00:00:00Z',
    tz: 'UTC',
    label: kind === 'month' ? 'November 2026' : kind === 'week' ? '16 to 22 November 2026' : 'Sunday 22 November 2026',
  };
}

export async function usageMock(page: Page, api: MockApi, opts: MockApiOptions & { usage?: UsageMockOptions }) {
  const o = opts.usage ?? {};
  const state = {
    events: [...(o.events ?? [])],
    budgets: [...(o.budgets ?? [])],
    billing: o.billing ?? 'not_set_up',
    refreshedAt: 0,
    seq: 0,
  };
  const filtered = (url: URL) => {
    let evs = state.events;
    for (const d of ['agent', 'computer', 'module', 'person', 'kind', 'provider', 'model'] as Dim[]) {
      const v = url.searchParams.get(`filter[${d}]`);
      if (v === null) continue;
      evs = evs.filter((e) => (keyOf(e, d) ?? '') === v);
    }
    return evs;
  };
  const group = (evs: MockEvent[], d: Dim) => {
    const m = new Map<string, MockEvent[]>();
    for (const e of evs) {
      const k = keyOf(e, d) ?? '\u0000';
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()].map(([k, list]) => ({
      key: k === '\u0000' ? null : k,
      list,
    }));
  };
  const status = (b: S['UsageBudgetStatus']): S['UsageBudgetStatus'] => {
    const evs = b.scope_kind === 'workspace' ? state.events : state.events.filter((e) => keyOf(e, b.scope_kind as Dim) === b.scope_id);
    const spent = money(evs);
    const pct = spent.cents === null ? null : Math.round((spent.cents / b.cap_cents) * 10000) / 100;
    const level = spent.cents !== null && spent.cents >= b.cap_cents ? 'over' : pct !== null && pct >= b.alert_pct ? 'alert' : 'ok';
    return { ...b, spent, pct, level };
  };
  const credits = (): S['UsageCredits'] => {
    const base: S['UsageCredits'] = {
      state: 'not_set_up',
      balance_credits: null,
      approx_cents: null,
      expires_at: null,
      period: {
        start: null,
        end: null,
        compute_credits: null,
        ai_credits: null,
        total_credits: null,
      },
      hours_left: null,
      burn_cents_per_hour: null,
      by_computer: [],
      unmapped_credits: null,
      cents_per_credit: 1,
      cents_per_credit_source: '1 credit = 1 cent (read 2026-10-25)',
      polled_at: null,
      stale: false,
      shared: true,
      error: null,
      setup: '/connections#miosa',
    };
    if (!o.credits || o.credits === 'not_set_up') return base;
    if (o.credits === 'error')
      return {
        ...base,
        state: 'error',
        setup: null,
        polled_at: NOW,
        error: { message: 'HTTP 502 from the provider', request_id: 'req_e2e' },
      };
    const polled = o.credits === 'stale' ? new Date(Date.now() - 2 * 3600_000).toISOString() : new Date(Date.now() - 180_000).toISOString();
    return {
      ...base,
      state: 'fake',
      setup: null,
      balance_credits: 99310,
      approx_cents: 99310,
      polled_at: polled,
      stale: o.credits === 'stale',
      period: {
        start: '2026-11-01T00:00:00Z',
        end: '2026-11-30T23:59:59Z',
        compute_credits: 1200,
        ai_credits: 300,
        total_credits: 1500,
      },
      by_computer: [
        {
          computer_id: 'cmp1',
          label: 'Edit desk',
          deleted: false,
          credits: 640,
        },
      ],
    };
  };
  const billing = (): S['UsageBilling'] => {
    const plans: S['UsagePlanPrice'][] = (['pro', 'growth', 'business'] as const).map((p, i) => ({
      plan: p,
      label: p[0].toUpperCase() + p.slice(1),
      amount: [4900, 14900, 49900][i],
      currency: 'usd',
      interval: 'month',
    }));
    const base: S['UsageBilling'] = {
      state: 'not_set_up',
      livemode: false,
      test_mode: true,
      plan: null,
      price: null,
      status: 'none',
      current_period_end: null,
      cancel_at_period_end: false,
      has_customer: false,
      synced_at: null,
      sync_error: null,
      plans: [],
      setup: '/connections#stripe',
    };
    switch (state.billing) {
      case 'not_set_up':
        return base;
      case 'error':
        return {
          ...base,
          state: 'error',
          setup: null,
          sync_error: 'Stripe (fake) failed',
          plans,
        };
      case 'no_customer':
        return {
          ...base,
          state: 'fake',
          setup: null,
          plans,
          synced_at: new Date(Date.now() - 180_000).toISOString(),
        };
      default:
        return {
          ...base,
          state: 'fake',
          setup: null,
          plan: 'pro',
          price: plans[0],
          status: state.billing === 'past_due' ? 'past_due' : 'active',
          current_period_end: '2026-12-15T00:00:00Z',
          has_customer: true,
          synced_at: new Date(Date.now() - 180_000).toISOString(),
          plans,
        };
    }
  };

  const burn = burnRoutes(o.burn ?? {}, json, fail);
  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const m = req.method();
    const startAction = m === 'POST' && /^\/api\/v1\/fos\/compute\/computers\/[^/]+\/actions\/start$/.test(path);
    if (m === 'OPTIONS' || (!path.startsWith(P) && !startAction)) return route.fallback();
    let body: Record<string, unknown>;
    try {
      body = (req.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    if (startAction) {
      const over = state.budgets.map(status).find((b) => b.hard_stop && b.spent.cents !== null && b.spent.cents >= b.cap_cents);
      if (!over) return route.fallback();
      api.calls.push({ method: m, url, headers: req.headers(), body });
      const used = `$${((over.spent.cents ?? 0) / 100).toFixed(2)}`;
      return fail(route, 409, 'budget_exceeded', `This would pass the ${over.label.toLowerCase()}: ${used} of $${(over.cap_cents / 100).toFixed(2)} used this month.`);
    }
    api.calls.push({ method: m, url, headers: req.headers(), body });
    if (await burn(route, m, path, url, body)) return;
    if (m === 'GET' && path === `${P}/summary`) {
      if (o.summaryError) return fail(route, 502, 'upstream_failed', 'The ledger read failed: connection reset.');
      const evs = filtered(url);
      return json(route, {
        period: period(url),
        scope: 'workspace',
        total: money(evs),
        previous: money([]),
        by_kind: group(evs, 'kind').map((g) => ({
          kind: g.key ?? 'other',
          label: KIND[g.key ?? 'other'] ?? g.key,
          ...money(g.list),
          quantity: null,
          unit: null,
        })),
        budgets_at_risk: state.budgets.map(status).filter((b) => b.level !== 'ok'),
      } satisfies S['UsageSummary']);
    }
    if (m === 'GET' && path === `${P}/breakdown`) {
      const by = (url.searchParams.get('by') ?? 'agent') as Dim;
      const evs = filtered(url);
      const total = money(evs);
      const rows = group(evs, by).map((g) => {
        const mm = money(g.list);
        const { label, deleted } = labelOf(g.list[0], by, g.key);
        return {
          key: g.key,
          label,
          deleted,
          ...mm,
          share_pct: total.cents && total.known_cents > 0 ? Math.round((mm.known_cents / total.known_cents) * 10000) / 100 : null,
          quantity: null,
          unit: null,
          daily: [mm.cents],
        };
      });
      rows.sort((a, b) => b.known_cents - a.known_cents);
      return json(route, {
        period: period(url),
        scope: 'workspace',
        by,
        bucket: 'day',
        rows,
        total,
      } satisfies S['UsageBreakdown']);
    }
    if (m === 'GET' && path === `${P}/series`) {
      const evs = filtered(url);
      const keys = group(evs, 'kind').map((g) => ({
        key: g.key ?? 'other',
        label: KIND[g.key ?? 'other'] ?? 'Other',
      }));
      const values = Object.fromEntries(group(evs, 'kind').map((g) => [g.key ?? 'other', money(g.list).cents]));
      return json(route, {
        period: period(url),
        scope: 'workspace',
        by: 'kind',
        bucket: 'day',
        keys,
        buckets: evs.length ? [{ start: '2026-11-22T00:00:00Z', values }] : [],
      } satisfies S['UsageSeries']);
    }
    if (m === 'GET' && path === `${P}/events`) {
      const items: S['UsageEvent'][] = filtered(url).map((e) => ({
        id: e.id,
        at: e.at ?? NOW,
        kind: e.kind,
        quantity: 1,
        unit: 'item',
        cost_cents: e.cents,
        credits: e.credits ?? null,
        agent_id: e.agent?.id ?? null,
        computer_id: e.computer?.id ?? null,
        module: e.module ?? null,
        user_id: e.person?.id ?? null,
        job_id: null,
        provider: e.provider ?? null,
        provider_ref: `ref-${e.id}`,
        model: e.model ?? null,
        tokens_in: e.tokensIn ?? null,
        tokens_out: e.tokensOut ?? null,
        tokens_cached: null,
        labels: {
          agent: e.agent?.name ?? null,
          computer: e.computer?.name ?? null,
          person: e.person?.name ?? null,
          module: e.module ?? null,
        },
        source_href: e.computer ? `/compute/${e.computer.id}` : null,
      }));
      return json(route, {
        items,
        next_cursor: null,
      } satisfies S['UsageEventPage']);
    }
    if (m === 'GET' && path === `${P}/llm`) {
      const by = (url.searchParams.get('by') ?? 'model') as Dim;
      const evs = state.events.filter((e) => e.kind === 'llm');
      const total = money(evs);
      const rows = group(evs, by).map((g) => {
        const mm = money(g.list);
        return {
          key: g.key,
          label: labelOf(g.list[0], by, g.key).label,
          calls: g.list.length,
          tokens_in: g.list.reduce((a, e) => a + (e.tokensIn ?? 0), 0),
          tokens_out: g.list.reduce((a, e) => a + (e.tokensOut ?? 0), 0),
          tokens_cached: null,
          cents: mm.cents,
          known_cents: mm.known_cents,
          unknown_count: mm.unknown_count,
          share_pct: null,
        };
      });
      const unpriced = [...new Set(evs.filter((e) => e.cents === null && e.model).map((e) => e.model as string))];
      return json(route, {
        period: period(url),
        scope: 'workspace',
        by,
        bucket: 'day',
        rows,
        total,
        unpriced_models: unpriced,
        buckets: evs.length
          ? [
              {
                start: '2026-11-22T00:00:00Z',
                tokens_in: evs.reduce((a, e) => a + (e.tokensIn ?? 0), 0),
                tokens_out: evs.reduce((a, e) => a + (e.tokensOut ?? 0), 0),
                tokens_cached: null,
              },
            ]
          : [],
        note: "Studio workers use a Claude subscription. Their tokens aren't counted here.",
      } satisfies S['UsageLLM']);
    }
    if (m === 'GET' && path === `${P}/budgets`) return json(route, { items: state.budgets.map(status) });
    if (m === 'POST' && path === `${P}/budgets`) {
      const cap = Number(body.cap_cents);
      if (!(cap >= 100)) return fail(route, 400, 'invalid_cap', 'A cap is at least $1.00.');
      const kind = String(body.scope_kind) as S['UsageBudgetStatus']['scope_kind'];
      const id = (body.scope_id as string | null) ?? null;
      if (state.budgets.some((b) => b.scope_kind === kind && b.scope_id === id)) return fail(route, 409, 'budget_exists', 'That scope already has a budget.');
      const b: S['UsageBudgetStatus'] = {
        id: `bud-${++state.seq}`,
        scope_kind: kind,
        scope_id: id,
        label: kind === 'workspace' ? 'Workspace budget' : `Budget for ${id}`,
        cap_cents: cap,
        alert_pct: Number(body.alert_pct ?? 80),
        hard_stop: body.hard_stop !== false,
        period_start: '2026-11-01',
        spent: money([]),
        held_cents: 0,
        pct: null,
        level: 'ok',
        last_alert_at: null,
        calibration: null,
      };
      state.budgets.push(b);
      return json(route, status(b), 201);
    }
    const one = path.match(/^\/api\/v1\/fos\/usage\/budgets\/([^/]+)$/);
    if (one) {
      const b = state.budgets.find((x) => x.id === one[1]);
      if (!b) return fail(route, 404, 'not_found', 'Not found.');
      if (m === 'PATCH') {
        Object.assign(b, body);
        return json(route, status(b));
      }
      if (m === 'DELETE') {
        state.budgets = state.budgets.filter((x) => x !== b);
        return route.fulfill({ status: 204, headers: cors(route) });
      }
    }
    if (m === 'GET' && path === `${P}/credits`) return json(route, credits());
    if (m === 'POST' && path === `${P}/credits/refresh`) {
      if (!o.credits || o.credits === 'not_set_up') return fail(route, 503, 'not_configured', 'FounderOS Compute is not set up.', undefined, '/connections#miosa');
      if (Date.now() - state.refreshedAt < 60_000) return fail(route, 429, 'rate_limited', 'Credits were read under a minute ago. Try again shortly.');
      state.refreshedAt = Date.now();
      return route.fulfill({ status: 202, headers: cors(route) });
    }
    if (m === 'GET' && path === `${P}/owner`) {
      return json(route, {
        month: {
          start: '2026-11-01T00:00:00Z',
          end: '2026-12-01T00:00:00Z',
          tz: 'UTC',
          spent: money(state.events),
          last_month_to_date: money([]),
        },
        top: { agents: [], computers: [], people: [], modules: [] },
        budgets: [],
        credits: {
          state: credits().state,
          balance_credits: null,
          hours_left: null,
          expires_at: null,
        },
        billing: null,
      });
    }
    if (m === 'GET' && path === `${P}/billing`) return json(route, billing());
    if (m === 'GET' && path === `${P}/billing/invoices`) {
      if (state.billing === 'not_set_up') return fail(route, 503, 'not_configured', 'Stripe is not set up.', undefined, '/connections#stripe');
      const items: S['UsageInvoice'][] =
        state.billing === 'no_customer'
          ? []
          : [0, 1, 2].map((i) => ({
              id: `in_e2e${i}`,
              number: `FOS-000${3 - i}`,
              status: i === 0 && state.billing === 'past_due' ? 'open' : 'paid',
              amount_due: 4900,
              amount_paid: i === 0 && state.billing === 'past_due' ? 0 : 4900,
              currency: 'usd',
              created_at: `2026-${String(11 - i).padStart(2, '0')}-15T00:00:00Z`,
              hosted_invoice_url: `https://invoice.stripe.test/i/in_e2e${i}`,
              invoice_pdf: null,
            }));
      return json(route, { items, next_cursor: null });
    }
    if (m === 'POST' && path === `${P}/billing/portal`) return json(route, { url: 'https://billing.stripe.test/p/session/e2e' });
    if (m === 'POST' && path === `${P}/billing/checkout`) {
      const plan = String(body.plan);
      if (body.confirm_token !== `tok-checkout-${plan}`) {
        const lines = [
          `${plan[0].toUpperCase()}${plan.slice(1)} costs $49.00 a month, billed by Stripe.`,
          "You confirm the payment on Stripe's own page.",
          "This is Stripe's test mode: no card is charged.",
        ];
        return fail(route, 412, 'confirm_required', lines.join(' '), {
          title: `Choose ${plan}?`,
          lines,
          confirm_label: 'Continue to Stripe',
          danger: false,
          amount_cents: 4900,
          confirm_token: `tok-checkout-${plan}`,
          expires_at: '2099-01-01T00:00:00Z',
        });
      }
      return json(route, {
        url: 'https://checkout.stripe.test/c/pay/cs_test_e2e',
      });
    }
    api.unmocked.push(`${m} ${path}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  });
}

const W04_EVENTS: MockEvent[] = [
  {
    id: 'w1',
    kind: 'llm',
    cents: 1240,
    agent: { id: 'agent-ada', name: 'Ada' },
    model: 'claude-sonnet-5-5',
    tokensIn: 812_000,
    tokensOut: 96_000,
    provider: 'anthropic',
  },
  {
    id: 'w2',
    kind: 'compute',
    cents: 3120,
    computer: { id: 'cmp-1', name: 'Edit desk' },
    provider: 'miosa',
    credits: 3120,
  },
  {
    id: 'w3',
    kind: 'apify',
    cents: 460,
    agent: { id: 'agent-bo', name: 'Bo' },
    provider: 'apify',
  },
];

/**
 * W04: Usage Overview's states for the W16 record (`usageMock:ready`,
 * `usageMock:empty`), the layout-kept run and the honesty runner.
 */
export const layoutStates: Record<string, LayoutState> = {
  ready: {
    api: withUsage({ events: W04_EVENTS, credits: 'fake', burn: { state: 'ready' } }, { connections: 'live' }),
  },
  empty: {
    api: withUsage({ events: [], credits: 'fake', burn: { state: 'empty' } }, { connections: 'live' }),
  },
};

/** W11-22: Usage's empty fixture (zero rows, sources live). */
export const USAGE_EMPTY: UsageMockOptions = {
  events: [],
  credits: 'fake',
  burn: { state: 'empty' },
};
