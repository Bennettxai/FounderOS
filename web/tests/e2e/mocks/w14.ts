import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for W14's routes (docs/founderos/openapi/phone.yaml) and
 * the platform reads the phone uses that no other mock answers:
 * - GET /fos/phone/glance;
 * - GET /fos/approvals (the list) and GET /fos/approvals/{id}, and decisions
 *   on the approvals this mock owns, once per Idempotency-Key;
 * - GET /fos/notifications/{id}/target, POST /notifications/{id}/read and
 *   /read-all (upstream);
 * - POST /notifications/push/subscribe and /unsubscribe (upstream);
 * - with `ideas`, POST /fos/studio/ideas with W09-61's replay of a repeated
 *   Idempotency-Key and its 409 idea_exists for an exact duplicate.
 * Anything else falls back to the other mocks.
 */
type S = components['schemas'];
export type Glance = S['Glance'];
export type Approval = S['Approval'];

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
export const NOW = new Date().toISOString();
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

export const GLANCE_READY: Glance = {
  as_of: NOW,
  revenue: { state: 'ok', today_cents: 124_000, month_cents: 1_830_000, currency: 'USD' },
  usage: { state: 'ok', today_cost_cents: 412, today_tokens: 1_240_000, week: [800_000, 1_100_000, null, 600_000, 950_000, 1_400_000, 1_240_000] },
  needs_you: { approvals: 2, reviews: 1, failed_runs: 0 },
  compute: { state: 'ok', running: 2, burn_cents_per_hour: 84, unknown_rate_count: 1 },
};

export const GLANCE_NOT_SET_UP: Glance = {
  as_of: NOW,
  revenue: { state: 'not_set_up', today_cents: null, month_cents: null, currency: null },
  usage: { state: 'not_set_up', today_cost_cents: null, today_tokens: null, week: [null, null, null, null, null, null, null] },
  needs_you: { approvals: 0, reviews: null, failed_runs: null },
  compute: { state: 'not_set_up', running: 0, burn_cents_per_hour: null, unknown_rate_count: 0 },
};

export function approval(id: string, o: Partial<Approval> = {}): Approval {
  return {
    id,
    kind: 'studio.post',
    action_class: 'spend',
    subject_kind: 'edit',
    subject_id: 'e-1',
    summary: 'Post "Night routine" to Instagram and TikTok',
    statement: null,
    payload: {},
    estimate_cents: 42,
    requested_by: { kind: 'agent', id: 'agent-ops' },
    thread_id: null,
    min_role: 'manager',
    href: null,
    status: 'pending',
    decided_by: null,
    decided_at: null,
    reason: null,
    created_at: inMin(-30),
    expires_at: inMin(60 * 6),
    executed_at: null,
    result: null,
    exec_error: null,
    reason_required: false,
    can_decide: true,
    ...o,
  } as Approval;
}

export const APPROVALS_DEFAULT: Approval[] = [
  approval('ap-post', {}),
  approval('ap-nocost', { summary: 'Start the render Mac for tonight', kind: 'compute.start', subject_kind: 'computer', subject_id: 'c-2', estimate_cents: null, requested_by: { kind: 'user', id: 'user-bennett' } }),
  approval('ap-done', { summary: 'Send the weekly client report', status: 'approved', decided_by: 'user-e2e', decided_at: new Date(Date.now() - 60_000).toISOString() }),
];

export type W14MockOptions = {
  /** GET /fos/phone/glance; null answers 500. Default GLANCE_READY. */
  glance?: Glance | null;
  /** The approvals this mock lists and decides. Default APPROVALS_DEFAULT. */
  approvals?: Approval[];
  /** Notification id to the target href it answers (another id is 404). */
  targets?: Record<string, string>;
  /** Handle POST /fos/studio/ideas here (replay by key, 409 on an exact duplicate title). */
  ideas?: { existing?: string[] };
  /** Delay (ms) before an idea POST answers. */
  ideaDelayMs?: number;
};

export type W14State = {
  approvals: Approval[];
  decisions: { id: string; verb: string; key: string; body: unknown }[];
  executions: Record<string, number>;
  reads: string[];
  readAll: number;
  subscriptions: { endpoint: string; p256dh: string; auth: string }[];
  ideas: { id: string; title: string; key: string; captured_at: string | null }[];
  ideaPosts: { key: string; title: string }[];
};

export function withW14(w14: W14MockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, w14 } as MockApiOptions;
}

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
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fail = (route: Route, status: number, code: string, message: string, detail?: unknown) => json(route, { error: { code, message, ref: 'e2e', ...(detail ? { detail } : {}) } }, status);

/** The page's state, for tests that read what was sent. */
export const w14States = new WeakMap<Page, W14State>();

export async function w14Mock(page: Page, api: MockApi, opts: MockApiOptions & { w14?: W14MockOptions }) {
  const o = opts.w14 ?? {};
  const st: W14State = {
    approvals: (o.approvals ?? APPROVALS_DEFAULT).map((a) => ({ ...a })),
    decisions: [],
    executions: {},
    reads: [],
    readAll: 0,
    subscriptions: [],
    ideas: (o.ideas?.existing ?? []).map((t, i) => ({ id: `idea-x${i}`, title: t, key: `seed-${i}`, captured_at: null })),
    ideaPosts: [],
  };
  w14States.set(page, st);
  const replay = new Map<string, { status: number; body: unknown }>();

  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fallback();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    const seg = p.split('/').filter(Boolean); // api v1 fos ...
    const record = () => {
      let body: unknown;
      try {
        body = req.postDataJSON();
      } catch {
        body = req.postData();
      }
      api.calls.push({ method: m, url, headers: req.headers(), body });
      return body;
    };

    if (m === 'GET' && p === '/api/v1/fos/phone/glance') {
      record();
      return o.glance === null ? fail(route, 500, 'internal', 'Home could not load.') : json(route, o.glance ?? GLANCE_READY);
    }
    if (m === 'GET' && p === '/api/v1/fos/approvals') {
      record();
      const status = url.searchParams.get('status') ?? 'pending';
      const items = status === 'all' ? st.approvals : st.approvals.filter((a) => a.status === status);
      return json(route, { items, next_cursor: null });
    }
    if (seg[2] === 'fos' && seg[3] === 'approvals' && seg[4]) {
      const a = st.approvals.find((x) => x.id === seg[4]);
      if (!a) return route.fallback();
      if (m === 'GET' && seg.length === 5) {
        record();
        return json(route, a);
      }
      if (m === 'POST' && (seg[5] === 'approve' || seg[5] === 'reject')) {
        const body = record() as { reason?: string } | null;
        const key = req.headers()['idempotency-key'] ?? '';
        st.decisions.push({ id: a.id, verb: seg[5], key, body });
        const hit = key ? replay.get(`ap:${key}`) : undefined;
        if (hit) return json(route, hit.body, hit.status);
        if (a.status !== 'pending') return fail(route, 409, 'already_decided', 'Someone already decided this.');
        if (seg[5] === 'reject' && a.reason_required && !body?.reason?.trim()) return fail(route, 400, 'reason_required', 'Say why you are rejecting this.');
        st.executions[a.id] = (st.executions[a.id] ?? 0) + 1;
        a.status = seg[5] === 'approve' ? 'approved' : 'rejected';
        a.decided_by = 'user-e2e';
        a.decided_at = new Date().toISOString();
        a.reason = body?.reason ?? null;
        a.can_decide = false;
        if (key) replay.set(`ap:${key}`, { status: 200, body: { ...a } });
        return json(route, a);
      }
      return route.fallback();
    }
    if (m === 'GET' && seg[3] === 'notifications' && seg[5] === 'target') {
      record();
      const href = o.targets?.[seg[4]!];
      if (!href) return fail(route, 404, 'not_found', 'Not found.');
      st.reads.push(seg[4]!);
      return json(route, { href });
    }
    if (m === 'POST' && p === '/api/v1/notifications/read-all') {
      record();
      st.readAll++;
      return json(route, { success: true });
    }
    if (m === 'POST' && seg[2] === 'notifications' && seg[4] === 'read' && seg.length === 5) {
      record();
      st.reads.push(seg[3]!);
      return json(route, { success: true });
    }
    if (m === 'POST' && p === '/api/v1/notifications/push/subscribe') {
      const b = record() as W14State['subscriptions'][number];
      st.subscriptions.push(b);
      return json(route, { success: true });
    }
    if (m === 'POST' && p === '/api/v1/notifications/push/unsubscribe') {
      const b = record() as { endpoint: string };
      st.subscriptions = st.subscriptions.filter((s) => s.endpoint !== b.endpoint);
      return json(route, { success: true });
    }
    if (o.ideas && m === 'POST' && p === '/api/v1/fos/studio/ideas') {
      const b = (record() ?? {}) as { title?: string; captured_at?: string | null };
      const key = req.headers()['idempotency-key'] ?? '';
      st.ideaPosts.push({ key, title: String(b.title ?? '') });
      if (o.ideaDelayMs) await new Promise((r) => setTimeout(r, o.ideaDelayMs));
      const hit = key ? replay.get(`idea:${key}`) : undefined;
      if (hit) return json(route, hit.body, hit.status);
      const title = String(b.title ?? '').trim();
      if (!title) return fail(route, 400, 'invalid_title', 'An idea needs a title (1 to 200 characters).');
      const dup = st.ideas.find((x) => x.title.toLowerCase() === title.toLowerCase());
      if (dup) {
        const out = { error: { code: 'idea_exists', message: 'You already have this one.', ref: 'e2e', detail: { idea: { id: dup.id, title: dup.title } } } };
        if (key) replay.set(`idea:${key}`, { status: 409, body: out });
        return json(route, out, 409);
      }
      const it = { id: `idea-${st.ideas.length + 1}`, title, key, captured_at: b.captured_at ?? null };
      st.ideas.push(it);
      const out = { idea: { id: it.id, title, created_at: b.captured_at ?? new Date().toISOString() }, looks_like: [] };
      if (key) replay.set(`idea:${key}`, { status: 201, body: out });
      return json(route, out, 201);
    }
    return route.fallback();
  });
}
