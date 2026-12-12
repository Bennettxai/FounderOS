import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for M04's routes (docs/founderos/openapi/funnel.yaml). The
 * journeys, attribution and register bodies are the Go service's own
 * answers for its sample world (web/tests/fixtures/funnel, written by
 * TestWriteWebFixtures), so the mock serves exactly what the API does:
 * - a source is usable when its connection is live or key_saved; with no
 *   CRM usable the CRM reads answer 503 not_configured, Attribution the same
 *   without Trakyo; `?sample=1` always answers the badged sample world;
 * - writes with `?sample=1` answer 409; the register is stateful; a delete
 *   without confirm=1 is 412 with the loss sentence; an http link is 400.
 *
 * mock-api.ts calls funnelMock after its own route, so these routes win.
 */
export type FunnelMockOptions = {
  /** Register rows the workspace starts with. Default none. */
  magnets?: Record<string, unknown>[];
  /** Every CRM read fails this way (e.g. 429 with retry seconds, 502). */
  crmFailure?: { status: number; code: string; message: string; retry_after?: number };
  /**
   * One source erroring while the rest answer (W11-12): the Overview is
   * partial, the partial banner names it and its own cards carry the error.
   */
  sourceError?: { slug: 'gohighlevel' | 'trakyo'; message: string };
  /** W11-22: every source live with nothing in it (Go's empty answers). */
  data?: 'empty';
};

/** W11-22's empty fixture for mock-api's `data: 'empty'`: every source live, zero rows. */
export const FUNNEL_EMPTY: FunnelMockOptions = { data: 'empty' };

/** W16 record states for `funnel` (records/funnel.json): every source live, and none set up. */
export const layoutStates = {
  ready: { api: { connections: 'live' } as MockApiOptions },
  not_set_up: { api: { connections: 'not_set_up' } as MockApiOptions },
  empty: { api: { connections: 'live', funnel: FUNNEL_EMPTY } as MockApiOptions },
};

export function withFunnel(funnel: FunnelMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, funnel } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/funnel';

const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/funnel/${name}.json`, import.meta.url)), 'utf8'));

const FX = {
  overview90: fixture('overview-90d'),
  overviewAll: fixture('overview-all'),
  journeys: fixture('journeys'),
  archive: fixture('archive'),
  statusSample: fixture('status-sample'),
  statusEmpty: fixture('status-empty'),
  attention: { push: fixture('attention-push'), save: fixture('attention-save') } as Record<string, Record<string, unknown>>,
  attentionNC: fixture('attention-not-configured'),
  overviewNC: fixture('overview-not-configured'),
  overviewCRMOnly: fixture('overview-crm-only'),
  overviewEmpty: fixture('overview-empty'),
  journeysNC: fixture('journeys-not-configured'),
  journeysEmpty: fixture('journeys-empty'),
  archiveNC: fixture('archive-not-configured'),
  archiveEmpty: fixture('archive-empty'),
  attributionNC: fixture('attribution-not-configured'),
  attributionEmpty: fixture('attribution-empty'),
  leads: fixture('leads'),
  events: fixture('events') as Record<string, unknown[]>,
  magnets: fixture('lead-magnets'),
  charts: fixture('lead-magnet-charts'),
  attribution: Object.fromEntries(
    ['7d', '30d', '90d'].flatMap((p) => ['first', 'last'].map((t) => [`${p}-${t}`, fixture(`attribution-${p}-${t}`)])),
  ) as Record<string, Record<string, unknown>>,
};

type Journey = { id: string; stage: string; state: string; lane: string; source: string; name: string; person: string | null; email: string | null; trakyo_lead_id: string | null; days_quiet: number };
type Meta = { state: string; setup: string | null; error: string | null };
type Cards = Record<string, { meta: Meta } & Record<string, unknown>>;
const QUIET: Record<string, [number, number]> = { '0-7': [0, 7], '8-21': [8, 21], '22-45': [22, 45], '46-90': [46, 90] };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const NAMES: Record<string, string> = { attio: 'Attio', gohighlevel: 'GoHighLevel', trakyo: 'Trakyo' };

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  };
}

export async function funnelMock(page: Page, api: MockApi, opts: MockApiOptions & { funnel?: FunnelMockOptions }, connState: string) {
  const o = opts.funnel ?? {};
  const states = (opts as { connectionsOptions?: { states?: Record<string, string> } }).connectionsOptions?.states ?? {};
  const stateOf = (slug: string) => states[slug] ?? connState;
  const usable = (slug: string) => ['live', 'key_saved'].includes(stateOf(slug));
  const sources = () =>
    ['attio', 'gohighlevel', 'trakyo'].map((slug) => ({
      slug,
      name: NAMES[slug],
      state: stateOf(slug),
      fake: false,
      checked_at: null,
      setup: `/connections#${slug}`,
      usable: usable(slug),
      truncated: false,
    }));
  const crm = () => usable('attio') || usable('gohighlevel');
  const magnets: Record<string, unknown>[] = (o.magnets ?? []).map((m) => ({ ...m }));
  let seq = 0;

  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (route: Route, status: number, code: string, message: string, extra: { setup?: string; detail?: unknown } = {}) =>
    json(route, { error: { code, message, ref: 'fos_e2e_ref', ...extra } }, status);
  const notConfiguredCRM = (route: Route) =>
    fail(route, 503, 'not_configured', 'Connect Attio or GoHighLevel to see your journeys.', { setup: '/connections#attio', detail: { sources: sources() } });
  const crmGate = (route: Route, sample: boolean): Promise<void> | null => {
    if (sample) return null;
    if (!crm()) return notConfiguredCRM(route);
    if (o.crmFailure) {
      const f = o.crmFailure;
      return fail(route, f.status, f.code, f.message, { detail: { sources: sources(), ...(f.retry_after !== undefined ? { retry_after: f.retry_after } : {}) } });
    }
    return null;
  };
  const live = (body: Record<string, unknown>, sample: boolean) => ({ ...body, sample, sources: sources() });
  const captures = (m: Record<string, unknown>) => {
    if (!usable('trakyo')) return { state: 'not_tracked', setup: '/connections#trakyo', reason: 'Captures come from Trakyo. Connect it to count leads per page.' };
    if (m.status !== 'live') return { state: 'not_tracked', reason: 'Captures are counted for live pages.' };
    if (!m.live_url) return { state: 'not_tracked', reason: 'This page has no live link to match.' };
    return { state: 'tracked', count: 0, period: '30d' };
  };
  const view = (m: Record<string, unknown>) => ({ ...m, captures: captures(m) });
  const httpsOK = (u: unknown) => {
    if (u === null || u === undefined || u === '') return true;
    if (typeof u !== 'string' || !/^https:\/\//i.test(u)) return false;
    const authority = u.slice(8).split(/[/?#]/)[0] ?? '';
    return authority !== '' && !authority.includes('@');
  };
  const charts = () => {
    const now = new Date('2026-11-23T12:00:00Z');
    const monday = new Date(now);
    monday.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    const weeks = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(monday);
      d.setUTCDate(monday.getUTCDate() - 7 * (11 - i));
      return { week_start: d.toISOString().slice(0, 10), count: 0 };
    });
    const live = magnets.filter((m) => m.status === 'live');
    return {
      went_live_by_week: weeks,
      lands: { email: live.filter((m) => m.destination === 'email').length, booking: live.filter((m) => m.destination === 'booking').length },
      volume: Object.fromEntries(['draft', 'live', 'paused', 'archived'].map((s) => [s, magnets.filter((m) => m.status === s).length])),
      sample: false,
    };
  };

  await page.route(`${API_URL}${P}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    const url = new URL(req.url());
    const path = url.pathname.slice(P.length);
    const m = req.method();
    const sample = url.searchParams.get('sample') === '1';
    const body = ((): Record<string, unknown> => {
      try {
        return (req.postDataJSON() as Record<string, unknown>) ?? {};
      } catch {
        return {};
      }
    })();
    api.calls.push({ method: m, url, headers: req.headers(), body });
    if (m !== 'GET' && sample) return fail(route, 409, 'sample_read_only', 'Sample data is read-only. Leave the preview to make changes.');

    if (m === 'GET' && path === '/status') {
      const nulls = { push_now: null, save_now: null, journeys: null, archive: null };
      const counts = sample ? FX.statusSample.counts : !crm() || o.crmFailure ? nulls : o.data === 'empty' ? FX.statusEmpty.counts : FX.statusSample.counts;
      return json(route, { sources: sources(), counts, sample_available: true, sample });
    }
    if (m === 'POST' && path === '/refresh') return json(route, { refreshed: true }, 202);

    if (m === 'GET' && path === '/overview') {
      if (!sample && !crm()) {
        // W11-16: no CRM keyed is 200 with every card in place and its own Set up.
        const nc = clone(FX.overviewNC) as Record<string, unknown> & { cards: Cards };
        if (usable('trakyo')) Object.assign(nc.cards, { links: FX.overview90.cards.links, channels: FX.overview90.cards.channels });
        return json(route, live({ ...nc, period: url.searchParams.get('period') ?? nc.period, grain: url.searchParams.get('grain') ?? nc.grain }, sample));
      }
      const g = crmGate(route, sample);
      if (g) return g;
      const base = clone(!sample && o.data === 'empty' ? FX.overviewEmpty : url.searchParams.get('period') === 'all' ? FX.overviewAll : FX.overview90) as Record<string, unknown> & { cards: Cards; partial: unknown[] };
      if (!sample && o.data !== 'empty' && !usable('trakyo')) Object.assign(base.cards, { links: FX.overviewCRMOnly.cards.links, channels: FX.overviewCRMOnly.cards.channels });
      if (!sample && o.sourceError) {
        const { slug, message } = o.sourceError;
        base.state = 'partial';
        base.partial = [{ slug, code: 'upstream_failed', message }];
        const keys = slug === 'trakyo' ? ['links', 'channels'] : ['touches', 'new_leads', 'converted', 'revenue', 'pipeline', 'insight'];
        for (const k of keys) base.cards[k]!.meta = { state: slug === 'trakyo' ? 'error' : 'partial', setup: null, error: message };
      }
      const grain = url.searchParams.get('grain');
      if (grain) (base.cards.touches as Record<string, unknown>).grain = grain;
      return json(route, live({ ...base, period: url.searchParams.get('period') ?? base.period, grain: grain ?? base.grain, lane: url.searchParams.get('lane') ?? 'all' }, sample));
    }
    if (m === 'GET' && path === '/attention') {
      const kind = url.searchParams.get('kind') ?? 'push';
      if (!sample && !crm()) return json(route, live({ ...FX.attentionNC, kind }, sample));
      const g = crmGate(route, sample);
      if (g) return g;
      if (!sample && o.data === 'empty') return json(route, live({ kind, items: [], next_cursor: null, total: 0, meta: { state: 'empty', setup: null, error: null }, partial: [] }, sample));
      const all = (FX.attention[kind] ?? FX.attention.push) as { items: unknown[] };
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const off = Number(url.searchParams.get('cursor') ?? 0);
      const items = all.items.slice(off, off + limit);
      const next = off + limit < all.items.length ? String(off + limit) : null;
      return json(route, live({ ...all, items, next_cursor: next }, sample));
    }
    if (m === 'GET' && path === '/journeys') {
      if (!sample && !crm()) return json(route, live(FX.journeysNC, sample));
      const g = crmGate(route, sample);
      if (g) return g;
      if (!sample && o.data === 'empty') return json(route, live(FX.journeysEmpty, sample));
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const f = (k: string) => url.searchParams.get(k);
      const items = (FX.journeys.items as Journey[]).filter(
        (j) =>
          (!f('stage') || j.stage === f('stage')) &&
          (!f('state') || j.state === f('state')) &&
          (!f('source') || j.source === f('source')) &&
          (!f('lane') || f('lane') === 'all' || j.lane === f('lane')) &&
          (!f('quiet') || (j.days_quiet >= (QUIET[f('quiet')!]?.[0] ?? 0) && j.days_quiet <= (QUIET[f('quiet')!]?.[1] ?? 90))) &&
          (!q || `${j.name} ${j.person ?? ''} ${j.email ?? ''}`.toLowerCase().includes(q)),
      );
      const meta = { state: items.length ? 'ready' : 'empty', setup: null, error: null };
      return json(route, live({ meta, decay_map: FX.journeys.decay_map, items, next_cursor: null, total: items.length, partial: [] }, sample));
    }
    if (m === 'GET' && path.startsWith('/journeys/')) {
      const id = decodeURIComponent(path.slice('/journeys/'.length));
      if (!sample && !crm()) return fail(route, 404, 'not_found', 'Not found.');
      const j = [...(FX.journeys.items as Journey[]), ...(FX.archive.items as Journey[])].find((x) => x.id === id);
      if (!j) return fail(route, 404, 'not_found', 'Not found.');
      const events = j.trakyo_lead_id ? (FX.events[j.trakyo_lead_id] ?? []) : [];
      return json(route, { ...j, events });
    }
    if (m === 'GET' && path === '/archive') {
      if (!sample && !crm()) return json(route, live(FX.archiveNC, sample));
      const g = crmGate(route, sample);
      if (g) return g;
      if (!sample && o.data === 'empty') return json(route, live(FX.archiveEmpty, sample));
      return json(route, live(FX.archive, sample));
    }
    if (m === 'GET' && path === '/attribution') {
      if (!sample && !usable('trakyo')) {
        const per = url.searchParams.get('period') ?? '30d';
        return json(route, { ...FX.attributionNC, period: per, touch: url.searchParams.get('touch') ?? 'first', sample: false, sources: sources().filter((x) => x.slug === 'trakyo') });
      }
      if (!sample && o.data === 'empty') return json(route, { ...FX.attributionEmpty, sources: sources().filter((x) => x.slug === 'trakyo') });
      const key = `${url.searchParams.get('period') ?? '30d'}-${url.searchParams.get('touch') ?? 'first'}`;
      return json(route, live(FX.attribution[key] ?? FX.attribution['30d-first'], sample));
    }
    if (m === 'GET' && path === '/attribution/leads' && !sample && o.data === 'empty' && usable('trakyo')) return json(route, { items: [], next_cursor: null, sample: false });
    if (m === 'GET' && path === '/attribution/leads') {
      if (!sample && !usable('trakyo')) return fail(route, 503, 'not_configured', 'Key Trakyo to see which content makes the money.', { setup: '/connections#trakyo' });
      return json(route, { ...FX.leads, sample });
    }
    const ev = /^\/attribution\/leads\/([^/]+)\/events$/.exec(path);
    if (m === 'GET' && ev) {
      const events = FX.events[decodeURIComponent(ev[1] ?? '')];
      if (!events || (!sample && !usable('trakyo'))) return fail(route, 404, 'not_found', 'Not found.');
      return json(route, { events, sample });
    }

    if (m === 'GET' && path === '/lead-magnets') {
      if (sample) return json(route, FX.magnets);
      const st = url.searchParams.get('status');
      return json(route, { items: magnets.filter((x) => !st || x.status === st).map(view), next_cursor: null, sample: false });
    }
    if (m === 'GET' && path === '/lead-magnets/charts') return json(route, sample ? FX.charts : charts());
    if (m === 'POST' && path === '/lead-magnets') {
      if (!httpsOK(body.live_url)) return fail(route, 400, 'invalid_url', 'Use an https link with no username or password in it.');
      const name = String(body.name ?? '').trim();
      if (name.length < 1 || name.length > 120) return fail(route, 400, 'invalid_name', 'Give it a name of 1 to 120 characters.');
      const now = new Date(Date.parse('2026-11-23T12:00:00Z') + ++seq * 1000).toISOString();
      const status = String(body.status ?? 'draft');
      const row = {
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        name,
        offer: String(body.offer ?? ''),
        live_url: (body.live_url as string | null | undefined) || null,
        destination: body.destination ?? 'email',
        campaign: (body.campaign as string | null | undefined) || null,
        status,
        went_live_at: status === 'live' ? now : null,
        notes: (body.notes as string | null | undefined) || null,
        created_by: 'user-e2e',
        created_at: now,
        updated_at: now,
      };
      magnets.unshift(row);
      return json(route, view(row), 201);
    }
    const one = /^\/lead-magnets\/([^/]+)$/.exec(path);
    if (one) {
      const row = magnets.find((x) => x.id === one[1]);
      if (!row) return fail(route, 404, 'not_found', 'Not found.');
      if (m === 'PATCH') {
        if ('live_url' in body && !httpsOK(body.live_url)) return fail(route, 400, 'invalid_url', 'Use an https link with no username or password in it.');
        Object.assign(row, body, { updated_at: new Date().toISOString() });
        if (row.status === 'live' && !row.went_live_at) row.went_live_at = new Date('2026-11-23T12:00:00Z').toISOString();
        return json(route, view(row));
      }
      if (m === 'DELETE') {
        if (url.searchParams.get('confirm') !== '1') return fail(route, 412, 'confirm_required', 'Deletes the register entry. The page itself is not touched.');
        magnets.splice(magnets.indexOf(row), 1);
        return route.fulfill({ status: 204, headers: cors(route) });
      }
    }
    api.unmocked.push(`${m} ${url.pathname}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  });
}
