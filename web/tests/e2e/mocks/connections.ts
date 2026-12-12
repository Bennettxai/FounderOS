import type { Route } from '@playwright/test';
import { CATALOGUE, CONNECTION_ALIASES, type CatalogueEntry } from '../../../src/api/catalog.gen';
import type { components } from '../../../src/api/schema';

/**
 * The M10 Connections stand-in (docs/founderos/openapi/connections.yaml):
 * every §5.3 route, honest by construction. A fake is never Live, a saved key
 * reads Key saved until a check runs, and no response ever holds a value.
 */
type S = components['schemas'];
type Entry = S['ConnectionEntry'];
type Detail = S['ConnectionDetail'];
export type MockConnState = 'live' | 'key_saved' | 'error' | 'not_set_up';

export type ConnectionsMockOptions = {
  /** Every connectable entry starts in this state (mock-api's `connections`). */
  state?: MockConnState;
  /** Per-slug starting states. */
  states?: Record<string, MockConnState>;
  /** Slugs a fake answers for (capped at Key saved). */
  fakes?: string[];
  /** What a check turns a saved key into. Default live. */
  afterCheck?: 'live' | 'error';
  /** Whether the install has the OAuth apps. Default true. */
  oauthApps?: boolean;
};

type FieldState = { set: boolean; last4: string | null; source: 'workspace' | 'install' | null };
type Slot = { state: MockConnState; fields: Record<string, FieldState>; checkedAt: string | null; error: string | null; flipAt: number | null; connectedForMe: boolean };

const NOW = '2026-11-22T10:00:00Z';
const LOSS: Record<string, string> = { zernio: 'Studio stops posting through Zernio.', gmail: 'Gmail and Google Calendar disconnect for you, and agents stop reading your email.' };
let refN = 0;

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
const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fail = (route: Route, status: number, code: string, message: string, detail?: unknown) =>
  reply(route, { error: { code, message, ref: `e2e_conn_${++refN}`, ...(detail ? { detail } : {}) } }, status);

const LABEL: Record<MockConnState, [string, 'ok' | 'warn' | 'err' | 'off']> = {
  live: ['Live', 'ok'],
  key_saved: ['Key saved', 'warn'],
  error: ['Error', 'err'],
  not_set_up: ['Not set up', 'off'],
};

export function connectionsMock(opts: ConnectionsMockOptions = {}) {
  const fakes = new Set(opts.fakes ?? []);
  const slots = new Map<string, Slot>();
  for (const c of CATALOGUE) {
    let st: MockConnState = c.kind === 'catalogue' ? 'not_set_up' : (opts.states?.[c.slug] ?? opts.state ?? 'not_set_up');
    if (fakes.has(c.slug) && st === 'live') st = 'key_saved';
    const has = st !== 'not_set_up';
    const fields: Record<string, FieldState> = {};
    for (const f of c.fields) fields[f.name] = { set: has && (f.required || c.slug === 'llm') && (c.slug !== 'llm' || f.name === 'ANTHROPIC_API_KEY'), last4: null, source: has ? 'install' : null };
    slots.set(c.slug, { state: st, fields, checkedAt: st === 'live' || st === 'error' ? NOW : null, error: st === 'error' ? 'The provider refused the key (HTTP 401).' : null, flipAt: null, connectedForMe: has && c.kind === 'oauth' });
  }
  const resolve = (s: string) => (s in CONNECTION_ALIASES ? CONNECTION_ALIASES[s as keyof typeof CONNECTION_ALIASES] : s);
  const entryOf = (slug: string) => CATALOGUE.find((c) => c.slug === slug);

  const flip = (slot: Slot, slug: string) => {
    if (slot.flipAt !== null && Date.now() >= slot.flipAt) check(slot, slug);
  };
  const check = (slot: Slot, slug: string) => {
    slot.flipAt = null;
    if (slot.state === 'not_set_up') return;
    const to = fakes.has(slug) ? 'key_saved' : (opts.afterCheck ?? 'live');
    slot.state = to;
    slot.checkedAt = new Date().toISOString();
    slot.error = to === 'error' ? 'The provider refused the key (HTTP 401).' : null;
  };

  const view = (c: CatalogueEntry): Entry => {
    const slot = slots.get(c.slug)!;
    flip(slot, c.slug);
    const [label, tone] = LABEL[slot.state];
    const has = slot.state !== 'not_set_up';
    const fake = fakes.has(c.slug);
    const source = !has ? null : c.kind === 'oauth' ? 'user' : Object.values(slot.fields).some((f) => f.source === 'workspace') ? 'workspace' : 'install';
    const detail =
      c.kind === 'catalogue'
        ? 'No connector in FounderOS yet.'
        : slot.state === 'error'
          ? slot.error!
          : slot.state === 'live'
            ? 'Checked just now.'
            : slot.state === 'key_saved'
              ? fake
                ? "A fake is answering; the real service isn't called."
                : 'Not checked yet.'
              : c.kind === 'oauth' && opts.oauthApps === false
                ? `This install has no ${c.slug === 'gmail' || c.slug === 'googlecalendar' ? 'Google' : c.name} OAuth app.`
                : 'Not set up.';
    return {
      slug: c.slug, name: c.name, tagline: c.tagline, category: c.category, kind: c.kind, scope: c.scope, popular: c.popular,
      state: slot.state, label: label as Entry['label'], tone, usable: fake || slot.state === 'live' || slot.state === 'key_saved', fake, detail,
      checked_at: has ? slot.checkedAt : null, source: source as Entry['source'],
      capabilities: c.capabilities.map((k) => ({ id: k.id, label: k.label, state: slot.state, detail })),
      ...(c.kind === 'oauth' ? { connected_members: slot.connectedForMe ? 1 : 0 } : {}),
      setup_href: `/connections#${c.slug}`,
    };
  };

  const detailOf = (c: CatalogueEntry): Detail => {
    const v = view(c);
    const slot = slots.get(c.slug)!;
    return {
      ...v,
      fields: c.fields.map((f) => {
        const fs = slot.fields[f.name]!;
        return { name: f.name, label: f.label, secret: f.secret, required: f.required, set: fs.set, last4: fs.last4, source: fs.set ? fs.source : null, managed: false, updated_at: fs.set ? NOW : null, updated_by_name: fs.source === 'workspace' ? 'Ada Founder' : null };
      }),
      last_check:
        slot.checkedAt && v.state !== 'not_set_up'
          ? { ok: slot.state === 'live', at: slot.checkedAt, latency_ms: 184, http_status: slot.state === 'live' ? 200 : 401, error_code: slot.state === 'error' ? 'unauthorized' : null, detail: slot.error, degraded: false, warnings: [], test_mode: false }
          : null,
      ...(c.kind === 'oauth' ? { oauth: { connected_for_me: slot.connectedForMe, account_hint: slot.connectedForMe ? 'a***@example.com' : null, scopes: [], app_configured: opts.oauthApps !== false } } : {}),
      docs: `SETUP.md#connections-${c.slug}`,
      check_call: c.kind === 'catalogue' ? '' : 'a free read call',
      env: c.fields.map((f) => f.name),
      loss: LOSS[c.slug] ?? `${c.name} stops working in FounderOS until it's set up again.`,
    };
  };

  const summary = () => {
    const s = { live: 0, key_saved: 0, error: 0, not_set_up: 0, connectable: 0, fakes: [...fakes] };
    for (const c of CATALOGUE) {
      const st = view(c).state;
      s[st]++;
      if (c.kind !== 'catalogue') s.connectable++;
    }
    return s;
  };

  const P = '/api/v1/fos/connections';
  return async ({ method, url, body, route }: { method: string; url: URL; body: unknown; route: Route }): Promise<boolean> => {
    const p = url.pathname;
    if (p !== P && !p.startsWith(P + '/')) return false;
    const rest = p.slice(P.length + 1).split('/').filter(Boolean);
    const b = (body && typeof body === 'object' ? body : {}) as { values?: Record<string, string>; confirm?: boolean; return_to?: string };

    if (method === 'GET' && rest.length === 0) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const items = CATALOGUE.map(view).filter(
        (e) =>
          (!url.searchParams.get('state') || e.state === url.searchParams.get('state')) &&
          (!url.searchParams.get('category') || e.category === url.searchParams.get('category')) &&
          (!url.searchParams.get('kind') || e.kind === url.searchParams.get('kind')) &&
          (!q || `${e.slug} ${e.name} ${e.tagline}`.toLowerCase().includes(q)),
      );
      await reply(route, { items, summary: summary(), next_cursor: null });
      return true;
    }
    if (method === 'GET' && rest[0] === 'summary' && rest.length === 1) {
      await reply(route, summary());
      return true;
    }
    if (method === 'POST' && rest[0] === 'optimalengine' && rest[1] === 'repair') {
      await reply(route, { queued: true }, 202);
      return true;
    }
    const slug = resolve(rest[0] ?? '');
    const c = entryOf(slug);
    if (!c) {
      await fail(route, 404, 'not_found', 'Not found.');
      return true;
    }
    const slot = slots.get(c.slug)!;
    const sub = rest.slice(1).join('/');

    if (method === 'GET' && sub === '') {
      await reply(route, detailOf(c));
      return true;
    }
    if (method === 'PUT' && sub === 'secrets') {
      if (c.kind === 'catalogue') return fail(route, 400, 'catalogue_only', 'No connector in FounderOS yet, so there is nothing to connect.').then(() => true);
      if (c.scope === 'install') return fail(route, 409, 'install_scope', "Set in the install's .env.").then(() => true);
      for (const [name, v] of Object.entries(b.values ?? {})) {
        const f = c.fields.find((x) => x.name === name);
        if (!f || !f.secret) return fail(route, 400, 'unknown_field', `${name} is not a secret field of ${c.name}.`).then(() => true);
        if (!v) return fail(route, 400, 'invalid_value', `${f.label} must be 1 to 4,096 characters.`).then(() => true);
        slot.fields[name] = { set: true, last4: v.length >= 12 ? v.slice(-4) : null, source: 'workspace' };
      }
      slot.state = 'key_saved';
      slot.checkedAt = null;
      slot.error = null;
      slot.flipAt = Date.now() + 700; // the queued check lands shortly after
      await reply(route, { ...detailOf(c), check: 'queued' });
      return true;
    }
    if (method === 'PUT' && sub === 'config') {
      for (const [name, v] of Object.entries(b.values ?? {})) {
        const f = c.fields.find((x) => x.name === name);
        if (!f) return fail(route, 400, 'unknown_field', `${name} is not a field of ${c.name}.`).then(() => true);
        if (f.secret) return fail(route, 400, 'secret_field', `${f.label} is a secret; save it through the secrets route.`).then(() => true);
        slot.fields[name] = v ? { set: true, last4: null, source: 'workspace' } : { set: false, last4: null, source: null };
      }
      await reply(route, detailOf(c));
      return true;
    }
    if (method === 'DELETE' && rest[1] === 'secrets' && rest[2]) {
      const fs = slot.fields[rest[2]];
      if (!fs?.set || fs.source !== 'workspace') return fail(route, 404, 'not_found', 'Not found.').then(() => true);
      const loss = detailOf(c).loss;
      if (!b.confirm) return fail(route, 412, 'confirm_required', `${loss} Remove the key?`, { loss, slug: c.slug, field: rest[2] }).then(() => true);
      slot.fields[rest[2]] = { set: false, last4: null, source: null };
      if (!Object.values(slot.fields).some((f) => f.set)) {
        slot.state = 'not_set_up';
        slot.checkedAt = null;
      }
      await route.fulfill({ status: 204, headers: cors(route), body: '' });
      return true;
    }
    if (method === 'POST' && sub === 'test') {
      check(slot, c.slug);
      const v = view(c);
      await reply(route, { state: v.state, ok: v.state === 'live', latency_ms: v.state === 'not_set_up' ? null : 184, detail: v.state === 'not_set_up' ? 'Nothing to check: no key is saved.' : v.detail, checked_at: slot.checkedAt, capabilities: v.capabilities });
      return true;
    }
    if (method === 'POST' && sub === 'oauth/start') {
      if (c.kind !== 'oauth') return fail(route, 404, 'not_found', 'Not found.').then(() => true);
      if (opts.oauthApps === false) return fail(route, 409, 'no_oauth_app', 'This install has no OAuth app.').then(() => true);
      await reply(route, { auth_url: `https://oauth.invalid/authorize?slug=${c.slug}&return=${encodeURIComponent(b.return_to ?? '')}` });
      return true;
    }
    if (method === 'DELETE' && sub === 'oauth') {
      if (!slot.connectedForMe) return fail(route, 404, 'not_found', 'Not found.').then(() => true);
      const loss = detailOf(c).loss;
      if (!b.confirm) return fail(route, 412, 'confirm_required', `${loss} Disconnect?`, { loss, slug: c.slug }).then(() => true);
      slot.connectedForMe = false;
      slot.state = 'not_set_up';
      await route.fulfill({ status: 204, headers: cors(route), body: '' });
      return true;
    }
    return false;
  };
}
