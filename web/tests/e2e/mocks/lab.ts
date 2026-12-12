import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for M03's routes (docs/founderos/openapi/contentlab.yaml).
 * Every page, sheet, ask and setup body is the fork's own view model for a
 * fixture world (desktop/backend-go/internal/founderos/cintel/testdata/worlds,
 * written by services/content-lab/scripts/gen-fixtures.ts), including the
 * filtered `variants` the screen tests use, so the mock serves what Go relays:
 * - contentlab not live or key_saved: every fork-backed read is 503
 *   not_configured with the contentlab Set up href (Go's configured() check);
 * - apify not usable: the `blocked` world (frame mode not_configured);
 * - `?sample=1` serves the `full` world flagged sample, and writes answer 409;
 * - runs: plan is the estimate, a start without confirm is 412, one
 *   Idempotency-Key is one run; progress runs then finishes;
 * - ideas: generate keeps 10 of 24; a hand idea on an angle with fewer than 2
 *   breakouts is 422 with the grounding sentence; Send to Studio returns the
 *   same Studio idea on every call after the first;
 * - a script save on a stale base is 409 and a reload sees the newer version.
 *
 * mock-api.ts calls labMock after its own route, so these routes win.
 */
export type LabWorld = 'full' | 'thin' | 'quiet' | 'degraded' | 'fresh' | 'running' | 'blocked' | 'empty';

export type LabMockOptions = {
  /** The fixture world when both connections are usable. Default `full`. */
  world?: LabWorld;
  /** Studio is mounted on the server (studio.Service.CreateIdeaTx). Default false: Send to Studio answers 503, as Go does when Studio isn't running. */
  studio?: boolean;
  /** Breakouts on each angle, for the hand-idea grounding rule. Default 3 on every angle except how_to (1). */
  grounding?: Record<string, number>;
  /** Someone else saved the script after the sheet loaded: the server is one version ahead. */
  scriptAhead?: boolean;
  /** Every page read fails this way (e.g. 502 from the fork). */
  pageFailure?: { status: number; code: string; message: string };
  /** Polls of a run before it finishes. Default 2. */
  runPolls?: number;
  /** The service runs on its fakes (status.fakes, the frame's Fakes on chip). */
  fakes?: boolean;
  /** Runs are dry (frame.dry, the Dry chip). */
  dry?: boolean;
  /** Studio is switched off in Settings (the fork's studio_off). */
  studioOff?: boolean;
};

export function withLab(lab: LabMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, lab } as MockApiOptions;
}

/** The service (contentlab) and the Apify key set up; every other connection Not set up. */
const KEYED: MockApiOptions = { connections: 'not_set_up', connectionsOptions: { states: { contentlab: 'live', apify: 'live' } } } as MockApiOptions;

/**
 * Layout states for the W16 harness (records/lab-top.json and W10's own layout
 * specs): the full world; the fresh (empty) world; without the service (Go's
 * shell); without the Apify key (the shell over the fork's frame).
 */
export const layoutStates = {
  today: { api: withLab({}, KEYED) },
  ready: { api: withLab({}, KEYED) },
  empty: { api: withLab({ world: 'empty' }, KEYED) },
  thin: { api: withLab({ world: 'thin' }, KEYED) },
  not_set_up: { api: withLab({}, { connections: 'not_set_up' } as MockApiOptions) },
  no_apify: { api: withLab({}, { connections: 'not_set_up', connectionsOptions: { states: { contentlab: 'live' } } } as MockApiOptions) },
};

/** What the screens' tests read back from the mock. */
export type LabMockState = {
  runsStarted: number;
  studioIdeas: Set<string>;
  sendCalls: number;
  saves: number;
};

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/lab';
const SETUP = { apify: '/connections#apify', contentlab: '/connections#contentlab' } as const;
const READ_ONLY = 'Sample data is a read-only preview. Connect Apify to work on real data.';

type World = {
  pages: Record<string, Record<string, unknown>>;
  variants: Record<string, Record<string, unknown>>;
  sheets: Record<string, Record<string, Record<string, unknown>>>;
  ask: Record<string, unknown>;
  setup: Record<string, unknown>;
};

const cache = new Map<string, World>();
export function labWorld(name: LabWorld): World {
  // `empty` (W10-25, W11's data: 'empty' mode) is the fork's fresh world: the service and Apify set up, no sources, no posts.
  const file = name === 'empty' ? 'fresh' : name;
  let w = cache.get(file);
  if (!w) {
    w = JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../desktop/backend-go/internal/founderos/cintel/testdata/worlds/${file}.json`, import.meta.url)), 'utf8')) as World;
    cache.set(file, w);
  }
  return structuredClone(w);
}

/** The empty fixture for W11's `data: 'empty'` mode (W10-25): every Lab page of the fresh world. */
export const LAB_EMPTY_WORLD: LabWorld = 'empty';

const shells = new Map<string, Record<string, unknown>>();
/**
 * W10-21: the page shell Go answers without the service or the Apify key
 * (desktop/backend-go/internal/founderos/contentlab/testdata/shells, written by
 * TestPageShellFixtures from contentlab.PageShell). Without the Apify key Go keeps
 * the fork's frame and points every section at /connections#apify.
 */
export function labShell(page: string, setup: string = SETUP.contentlab, frame?: Record<string, unknown>): Record<string, unknown> | null {
  let sh = shells.get(page);
  if (!sh) {
    try {
      sh = JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../desktop/backend-go/internal/founderos/contentlab/testdata/shells/${page}.json`, import.meta.url)), 'utf8')) as Record<string, unknown>;
    } catch {
      return null;
    }
    shells.set(page, sh);
  }
  const v = structuredClone(sh);
  for (const sec of Object.values(v.sections as Record<string, { setup: string }>)) sec.setup = setup;
  if (frame) v.frame = { ...frame, mode: { ...(frame.mode as Record<string, unknown>), state: 'not_configured', setup } };
  else if (setup !== SETUP.contentlab) {
    const f = v.frame as { mode: Record<string, unknown> };
    f.mode = { ...f.mode, setup, provider: 'apify', banner: 'Content Lab needs an Apify key', body: 'It reads public posts from your accounts and the creators you track through Apify.' };
  }
  return v;
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  };
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function line(name: string, used: number, cap: number, kind: string) {
  return { line: name, provider_kind: kind, enabled: true, cap_cents: cap, used_cents: used, reserved_cents: 0, thin_at_pct: 80, thinned: false, capped: false, text: `${money(used)} of ${money(cap)} used this month.`, updated_at: '2026-11-20T10:00:00Z' };
}

/** `page?k=v&…` with the keys sorted, as gen-fixtures keys its variants. */
function variantKey(page: string, q: URLSearchParams): string {
  const keys = [...q.keys()].filter((k) => k !== 'sample' && k !== 'limit' && q.get(k)).sort();
  return keys.length ? `${page}?${keys.map((k) => `${k}=${q.get(k)}`).join('&')}` : page;
}

export async function labMock(page: Page, api: MockApi, opts: MockApiOptions & { lab?: LabMockOptions }, connState: string): Promise<LabMockState> {
  const o = opts.lab ?? {};
  const states = (opts as { connectionsOptions?: { states?: Record<string, string> } }).connectionsOptions?.states ?? {};
  const stateOf = (slug: string) => states[slug] ?? connState;
  const usable = (slug: string) => ['live', 'key_saved'].includes(stateOf(slug));
  const worldName = (): LabWorld => (!usable('apify') ? 'blocked' : (o.world ?? 'full'));
  const real = labWorld(worldName());
  const sampleWorld = labWorld('full');
  const st: LabMockState = { runsStarted: 0, studioIdeas: new Set(), sendCalls: 0, saves: 0 };
  const runs = new Map<string, { key: string; polls: number; stopped: boolean }>();
  const byKey = new Map<string, string>();
  const sentTo = new Map<string, string>();
  const grounding = { first_look: 3, real_examples: 3, hours_spent: 3, comparison: 3, how_to: 1, money: 3, drama: 3, other: 3, ...o.grounding };
  const spend = { lines: [line('apify.scrape', 120, 500, 'apify'), line('llm.generation', 40, 500, 'llm'), line('stt.transcribe', 0, 300, 'stt')], live: false, live_text: 'Live spend is off for this install, so only fakes run.', run_max_text: 'Each run is capped at $3.00 on Apify (maxTotalChargeUsd).' };
  let seq = 0;
  const nextId = (kind: number) => `00000000-0000-4000-8e0${kind}-${String(++seq).padStart(12, '0')}`;

  // Scripts: the server's current version. With scriptAhead someone else saved
  // after the sheet loaded, so the first read is one version behind the server.
  const scriptVer = new Map<string, number>();
  for (const [id, s] of Object.entries(real.sheets.script ?? {})) scriptVer.set(id, Number(s.version) + (o.scriptAhead ? 1 : 0));
  const served = new Set<string>();
  const scriptSheet = (s: Record<string, unknown>, id: string) => {
    const base = Number(s.version);
    const v = o.scriptAhead && !served.has(id) ? base : (scriptVer.get(id) ?? base);
    served.add(id);
    if (v === base) return s;
    const versions = [...(s.versions as Record<string, unknown>[])];
    for (let n = base + 1; n <= v; n++) versions.push({ version: n, created_at: '2026-11-20T11:30:00.000Z', created_by: 'user', model: null });
    return { ...s, version: v, versions };
  };

  // A generated idea's row: the shape of the world's own rows.
  const ideaRow = ((real.pages.ideas?.groups as { items: Record<string, unknown>[] }[] | undefined) ?? []).flatMap((g) => g.items)[0] ?? {};

  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (route: Route, status: number, code: string, message: string, extra: { setup?: string; detail?: unknown } = {}) => json(route, { error: { code, message, ref: 'fos_e2e_ref', ...extra } }, status);
  const notConfigured = (route: Route) => fail(route, 503, 'not_configured', 'Content Lab is not set up: CINTEL_URL and CINTEL_INTERNAL_KEY are empty.', { setup: SETUP.contentlab });
  const capabilities = () => ({ apify: stateOf('apify') === 'live' ? 'live' : usable('apify') ? 'key_saved' : 'not_set_up', gemini: 'not_set_up', stt: 'not_set_up' });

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
    if (m !== 'GET' && sample) return fail(route, 409, 'sample_read_only', READ_ONLY);
    const seg = path.split('/').filter(Boolean);

    if (m === 'GET' && path === '/status') {
      if (sample) return json(route, { service: { state: 'fake', version: '', source_sha: '' }, capabilities: { apify: 'not_set_up', gemini: 'not_set_up', stt: 'not_set_up' }, mode: 'sample', fakes: true, links_ok: false });
      if (!usable('contentlab')) return json(route, { service: { state: 'not_set_up', version: '', source_sha: '' }, capabilities: capabilities(), mode: 'not_configured', fakes: false, links_ok: false, setup: SETUP.contentlab, detail: 'Content Lab is not set up: CINTEL_URL and CINTEL_INTERNAL_KEY are empty.' });
      return json(route, { service: { state: 'live', version: '0.1.0', source_sha: '1b6e146' }, capabilities: capabilities(), mode: usable('apify') ? 'live' : 'not_configured', fakes: Boolean(o.fakes), links_ok: true, ...(usable('apify') ? {} : { setup: SETUP.apify }) });
    }
    if (m === 'GET' && path === '/spend') return json(route, spend);
    if (m === 'GET' && path === '/runs') return json(route, { items: [] });

    // Pages keep their layout without the service (W10-21): Go answers the shell, 200.
    if (m === 'GET' && seg[0] === 'pages' && seg.length === 2 && !sample && !usable('contentlab')) {
      const sh = labShell(seg[1]);
      return sh ? json(route, sh) : fail(route, 404, 'not_found', 'Not found.');
    }
    // Everything below reads or writes through the fork.
    if (!sample && !usable('contentlab')) return notConfigured(route);
    const w = sample ? sampleWorld : real;
    const flag = (v: Record<string, unknown>) => (sample ? { ...v, sample: true } : v);

    if (m === 'GET' && seg[0] === 'pages' && seg.length === 2) {
      if (o.pageFailure && !sample) return fail(route, o.pageFailure.status, o.pageFailure.code, o.pageFailure.message);
      const name = seg[1];
      const base = w.pages[name];
      if (!base) return fail(route, 404, 'not_found', 'Not found.');
      const v = { ...(w.variants?.[variantKey(name, url.searchParams)] ?? base) };
      // The fork answers without an Apify key; Go turns that page into the shell (W10-21).
      const mode = (v.frame as { mode?: { state?: string } } | undefined)?.mode;
      if (!sample && mode?.state === 'not_configured') return json(route, labShell(name, SETUP.apify, v.frame as Record<string, unknown>));
      if (o.dry && !sample) v.frame = { ...(v.frame as Record<string, unknown>), dry: true };
      // Go overlays its Send to Studio state on Today's Next to make too (W10-12).
      if (name === 'today' && Array.isArray(v.next_to_make)) {
        v.next_to_make = (v.next_to_make as { idea_id: string; studio: Record<string, unknown> }[]).map((r) =>
          o.studioOff
            ? { ...r, studio: { state: 'studio_off', studio_idea_id: null, text: 'Studio is switched off in Settings.' } }
            : sentTo.has(r.idea_id)
              ? { ...r, studio: { state: 'sent', studio_idea_id: sentTo.get(r.idea_id)!, text: 'Sent to Studio' } }
              : r,
        );
      }
      if (name === 'ideas' && sentTo.size) {
        for (const g of v.groups as { items: { idea_id: string; sent_to_studio: boolean }[] }[]) for (const i of g.items) if (sentTo.has(i.idea_id)) i.sent_to_studio = true;
        const sel = v.selected as { idea_id: string; studio: { studio_idea_id: string | null } } | null;
        if (sel && sentTo.has(sel.idea_id)) sel.studio = { ...sel.studio, studio_idea_id: sentTo.get(sel.idea_id)! };
      }
      return json(route, flag(v));
    }
    if (m === 'GET' && seg[0] === 'sheets' && seg.length === 3) {
      const found = w.sheets[seg[1]]?.[seg[2]];
      if (!found) return fail(route, 404, 'not_found', 'Not found.');
      return json(route, flag(seg[1] === 'script' && w === real ? scriptSheet(found, seg[2]) : found));
    }
    if (m === 'GET' && path === '/ask') return json(route, flag({ ...w.ask, q: url.searchParams.get('q') ?? '' }));
    if (m === 'GET' && path === '/setup') return json(route, { view: flag(w.setup), spend, capabilities: capabilities(), setup: SETUP });
    if (m === 'GET' && path === '/schedule') return json(route, { items: (w.setup.schedule as unknown[]) ?? [] });

    if (m === 'POST' && path === '/runs/plan') {
      const kind = String(body.kind ?? 'sync');
      return json(route, {
        kind,
        line: 'apify.scrape',
        items: 120,
        est_usd: { low: 0.12, point: 0.18, high: 0.3 },
        calibration: 1,
        statement: 'This run reads about 120 posts for $0.12 to $0.30.',
        month_use_text: spend.lines[0].text,
        line_used_cents: spend.lines[0].used_cents,
        line_cap_cents: spend.lines[0].cap_cents,
        price_source: 'Apify actor price, checked 2026-11-20',
        run_max_usd: 3,
        skipped: [],
        thinned: false,
      });
    }
    if (m === 'POST' && path === '/runs') {
      if (!usable('apify')) return fail(route, 409, 'not_configured', 'Add an Apify key in Connections first.', { setup: SETUP.apify });
      if (body.confirm !== true) return fail(route, 412, 'confirm_required', 'This run reads about 120 posts for $0.12 to $0.30. Confirm to start it.', { detail: { statement: 'This run reads about 120 posts for $0.12 to $0.30.' } });
      const key = req.headers()['idempotency-key'] ?? '';
      const prior = key ? byKey.get(key) : undefined;
      if (prior) return json(route, { run_id: prior, state: 'queued' }, 202);
      const id = nextId(9);
      runs.set(id, { key, polls: 0, stopped: false });
      if (key) byKey.set(key, id);
      st.runsStarted++;
      return json(route, { run_id: id, state: 'queued' }, 202);
    }
    if (m === 'GET' && seg[0] === 'runs' && seg.length === 2) {
      const r = runs.get(seg[1]) ?? { key: '', polls: 0, stopped: false };
      if (!runs.has(seg[1])) runs.set(seg[1], r);
      r.polls++;
      const done = !r.stopped && r.polls > (o.runPolls ?? 2);
      const state = r.stopped ? 'stopped' : done ? 'done' : 'running';
      const n = Math.min(r.polls, 3);
      return json(route, {
        run_id: seg[1],
        kind: 'sync',
        line: 'apify.scrape',
        state,
        rows: [
          { platform: 'instagram', state: done ? 'done' : 'reading', done: done ? 60 : n * 15, total: 60 },
          { platform: 'tiktok', state: done ? 'done' : 'queued', done: done ? 60 : 0, total: 60 },
        ],
        estimate_cents: 30,
        cost_so_far_cents: done ? 18 : null,
        cost_unknown: false,
        settled_cents: done ? 18 : null,
        error: null,
        started_at: '2026-11-20T12:00:00Z',
        finished_at: done ? '2026-11-20T12:03:00Z' : null,
      });
    }
    if (m === 'POST' && seg[0] === 'runs' && seg[2] === 'stop') {
      const r = runs.get(seg[1]);
      if (r) r.stopped = true;
      return json(route, { state: 'stopped' });
    }

    if (m === 'POST' && path === '/ideas') {
      const action = String(body.action ?? '');
      if (action === 'generate') {
        if (body.confirm !== true) return fail(route, 412, 'confirm_required', 'Generate makes 3 model calls, about $0.03. Confirm to start it.');
        const kept = Array.from({ length: 10 }, () => nextId(3));
        // The ten kept ideas land in "No window", as the fork files them.
        const g = (real.pages.ideas.groups as { id: string; items: Record<string, unknown>[] }[]).find((x) => x.id === 'no_window');
        for (const [i, id] of kept.entries()) g?.items.push({ ...ideaRow, idea_id: id, title: `Generated idea ${String.fromCharCode(65 + i)}`, group: 'no_window', window_text: null, sent_to_studio: false, state: 'open' });
        return json(route, { run_id: nextId(9), candidates: 24, kept, dropped: [], spread_pct: 8 }, 201);
      }
      if (action === 'create') {
        const angle = String(body.angle ?? 'other');
        const g = grounding[angle as keyof typeof grounding] ?? 0;
        if (g < 2) return fail(route, 422, 'not_grounded', `Found ${g} ${g === 1 ? 'breakout' : 'breakouts'} on this angle. An idea needs 2 to be grounded.`);
        return json(route, { idea_id: nextId(3), existing: false }, 201);
      }
      if (action === 'from_event') return json(route, { idea_id: Object.keys(real.sheets.idea ?? {})[0] ?? nextId(3), existing: false }, 201);
      return fail(route, 400, 'invalid', 'Unknown idea action.');
    }
    if (m === 'POST' && seg[0] === 'ideas' && seg[2] === 'state') return json(route, { idea_id: seg[1], state: String(body.state ?? 'open') });
    if (m === 'POST' && seg[0] === 'ideas' && seg[2] === 'send-to-studio') {
      st.sendCalls++;
      if (!o.studio) return fail(route, 503, 'not_configured', "Studio isn't running on this server, so the idea can't be sent.");
      const prior = sentTo.get(seg[1]);
      if (prior) return json(route, { studio_idea_id: prior, existing: true }, 201);
      const sid = nextId(4);
      sentTo.set(seg[1], sid);
      st.studioIdeas.add(sid);
      return json(route, { studio_idea_id: sid, existing: false }, 201);
    }

    if (m === 'PATCH' && seg[0] === 'scripts' && seg.length === 2) {
      const cur = scriptVer.get(seg[1]);
      if (cur === undefined) return fail(route, 404, 'not_found', 'Not found.');
      if (Number(body.base_version) !== cur) return fail(route, 409, 'stale', `This script changed since you opened it (now version ${cur}). Reload to see it.`);
      scriptVer.set(seg[1], cur + 1);
      st.saves++;
      return json(route, { version: cur + 1 });
    }
    if (m === 'POST' && path === '/predictions') return json(route, { prediction_id: nextId(8), frozen: true }, 201);
    if (m === 'POST' && seg[0] === 'predictions' && seg[2] === 'void') {
      if (!String(body.reason ?? '').trim()) return fail(route, 400, 'invalid', 'A reason is required.');
      return json(route, { prediction_id: seg[1], voided: true });
    }
    if (m === 'POST' && seg[0] === 'posts' && seg[2] === 'exogenous') return json(route, { post_id: seg[1], reason: String(body.reason ?? 'other') });
    if (m === 'POST' && path === '/tests') return json(route, { test_id: nextId(6) }, 201);
    if (m === 'POST' && path === '/sources') return json(route, { id: nextId(1), platform: body.platform, handle: body.handle, kind: body.kind, label: null, paused: false, posts: 0, follower_count: null, created_at: '2026-11-20T12:00:00Z' }, 201);

    api.unmocked.push(`${m} ${url.pathname}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  });
  return st;
}
