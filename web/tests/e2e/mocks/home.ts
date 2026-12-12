import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { GraphNode, GraphPayload } from '../../../src/graph/types';
import type { MockApi, MockApiOptions } from '../mock-api';
import type { LayoutState } from '../layout/harness/states';
import { burnYear } from './burn';

/**
 * The e2e stand-in for M01's routes (docs/founderos/openapi/home.yaml): GET
 * /home with ?sections and ?sample, the viewer's prefs, the team graph
 * (view=team), and the decisions Home makes through other modules' routes
 * (approve, reject, mark a step). The default is a fresh install, honest to
 * the connection state the test forces: cloud computers, credits and
 * billing are Not configured without their keys, and the quick actions say
 * why they are off.
 *
 * Tests that need a richer Home build a HomeMock (freshHome or richHome),
 * change it, and call routeHome(page, mock) after the fixture: routes added
 * later win, so the test's mock answers. With `live`, GET /events long-polls
 * the mock's `events`, so a test can push a topic event mid-test.
 */
type S = components['schemas'];
export type HomePayload = S['HomePayload'];
export type HomeSections = HomePayload['sections'];
export type SectionName = keyof HomeSections;
type Conn = 'live' | 'key_saved' | 'error' | 'not_set_up';

export type HomeMock = {
  sections: HomeSections;
  sample: HomeSections;
  workspace: HomePayload['workspace'];
  greeting: HomePayload['greeting'];
  prefs: S['HomePrefs'];
  graph: GraphPayload | 'error';
  graphDelayMs?: number;
  /** ms before GET /home answers. */
  delayMs?: number;
  /** Approvals already decided elsewhere: approve answers 409 with this reason. */
  conflicts: Record<string, string>;
  /** How many times each approval executed (a replayed key never runs again). */
  executions: Record<string, number>;
  keys: Record<string, unknown>;
  marked: string[];
  /** Every GET /home: its query. */
  gets: URLSearchParams[];
  /** Every thumbnail fetched. */
  mediaGets: string[];
  /** Every approve or reject POST, replays included. */
  decisions: { id: string; verb: string; key: string; body: unknown }[];
  /** Long-poll /events from `events` (push {topic, type} objects). */
  live?: boolean;
  events: {
    id: number;
    topic: string;
    type: string;
    subject_id?: string;
    at: string;
    data?: unknown;
  }[];
  /** Called when a step is marked (tests change sections here). */
  onMark?: (id: string, m: HomeMock) => void;
};

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const NOW = () => new Date().toISOString();
const meta = () => ({ source: 'mock', as_of: NOW() });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const setup = (slug: string) => ({ slug, href: `/connections#${slug}` });
const usable = (c: Conn) => c === 'live' || c === 'key_saved';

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
const fail = (route: Route, status: number, code: string, message: string) => json(route, { error: { code, message, ref: `fos_e2e_${code}` } }, status);

const EMPTY_GRAPH_META: GraphPayload['meta'] = {
  view: 'team',
  built_at: '2026-11-23T10:00:00Z',
  content_key: 'k',
  oe: {
    state: 'none',
    age_s: null,
    captured_at: null,
    keyword_only: false,
    degraded: [],
    warnings: [],
  },
  counts: {},
  caps_hit: { contexts: false, edges: false, entities: false },
  stats: {},
};

/** A team graph: departments with agents (statuses cycle), people and a computer. */
export function teamGraph(depts: { id: string; name: string; agents: number; running?: number }[]): GraphPayload {
  const nodes: GraphNode[] = [
    {
      id: 'core',
      kind: 'core',
      label: 'Team',
      ring: 0,
      status: 'live',
      data: {},
    },
  ];
  const edges: GraphPayload['edges'] = [];
  depts.forEach((d, i) => {
    const did = `department:${d.id}`;
    nodes.push({
      id: did,
      kind: 'department',
      label: d.name,
      ring: 1,
      status: 'live',
      data: { position: i + 1, slug: d.id, href: `/agents?dept=${d.id}` },
    });
    edges.push({ source: 'core', target: did, kind: 'pillar' });
    for (let a = 0; a < d.agents; a++) {
      const id = `agent:${d.id}-${a}`;
      nodes.push({
        id,
        kind: 'agent',
        label: `${d.name} agent ${a + 1}`,
        parent_id: did,
        ring: 2,
        status: a < (d.running ?? 0) ? 'running' : 'idle',
        data: {
          href: `/agents?agent=${d.id}-${a}`,
          tier: a === 0 ? 'lead' : 'worker',
          department: d.name,
          current_task: a < (d.running ?? 0) ? `Task for ${d.name} ${a + 1}` : null,
        },
      });
      edges.push({ source: id, target: did, kind: 'member_of' });
    }
  });
  nodes.push({
    id: 'person:u1@department:' + (depts[0]?.id ?? 'x'),
    kind: 'person',
    label: 'Ada Founder',
    parent_id: depts[0] ? `department:${depts[0].id}` : null,
    ring: 2,
    status: 'live',
    data: { user_id: 'u1' },
  });
  return {
    nodes: nodes.filter((n) => n.kind !== 'person' || n.parent_id),
    edges,
    meta: EMPTY_GRAPH_META,
  };
}

function quickActions(c: { miosa: Conn; llm: Conn }): HomeSections['quick_actions'] {
  const a = (id: 'make_computer' | 'add_agent' | 'start_edit', label: string, href: string, slug: string, ok: boolean, reason: string): S['HomeQuickAction'] =>
    ok
      ? { id, label, href, enabled: true }
      : {
          id,
          label,
          href,
          enabled: false,
          disabled_reason: reason,
          setup: setup(slug),
        };
  return {
    ...meta(),
    state: 'ready',
    data: {
      actions: [
        a('make_computer', 'Make a computer', '/compute?make=1', 'miosa', usable(c.miosa), 'Cloud computers need FounderOS Compute.'),
        a('add_agent', 'Add an agent', '/agents', 'llm', usable(c.llm), 'Agents need a model key to run.'),
        a('start_edit', 'Start an edit', '/studio', 'llm', usable(c.llm), 'The Studio chat needs a model key to run.'),
      ],
    },
  };
}

export function checklist(done: number, total = 11): HomeSections['checklist'] {
  const titles = [
    'Encryption key works',
    'Media storage works',
    'Service links are healthy',
    'Business profile confirmed',
    'At least one department',
    'Add a model key',
    'Connect cloud computers',
    'A second person joined',
    'Encryption key stored safely',
    'Backups are running',
    'OAuth apps exist',
  ];
  const slugs: Record<number, string> = { 5: 'llm', 6: 'miosa' };
  const steps = titles.slice(0, total).map((t, i): S['HomeChecklist']['steps'][number] => ({
    id: `step.${i}`,
    title: t,
    detail: `${t}.`,
    kind: i >= 8 ? 'manual' : 'auto',
    status: i < done ? 'verified' : 'open',
    required: i < 9,
    href: '/settings/setup',
    ...(slugs[i] && i >= done ? { setup: setup(slugs[i]!) } : {}),
  }));
  const open = steps.filter((s) => s.status === 'open');
  return {
    ...meta(),
    state: 'ready',
    data: {
      verified: done,
      marked: 0,
      open: open.length,
      total,
      required_open: open.filter((s) => s.required).length,
      steps,
      setup_href: '/settings/setup',
    },
  };
}

type Conns = {
  miosa: Conn;
  stripe: Conn;
  llm: Conn;
  attio?: Conn;
  optimalengine?: Conn;
  contentlab?: Conn;
};

const AV = (character: string, palette: string) => ({
  character,
  palette,
  accessory: null,
  chosen: false,
  catalog_version: 1,
});

/** W04's sections on a fresh install: business sources not set up, no burn, no runs. */
function freshW04(c: Conns): HomeSections {
  const year = burnYear({ state: 'not_configured' });
  return {
    revenue: { ...meta(), state: 'not_configured', setup: setup('attio') },
    inbound: { ...meta(), state: 'not_configured', setup: setup('attio') },
    by_category: { ...meta(), state: 'not_configured', setup: setup('attio') },
    kpis: {
      ...meta(),
      state: 'empty',
      data: {
        connections_live: 0,
        connections_total: 21,
        agents_live: 0,
        agents_total: 3,
        runs_7d: 0,
        brain_pages: null,
      },
    },
    agents: {
      ...meta(),
      state: 'empty',
      data: { runs_7d: 0, all_ok: true, rows: [] },
    },
    agents_live: {
      ...meta(),
      state: 'empty',
      data: { live: 0, total: 3, more: 0, rows: [] },
    },
    brain: usable(c.optimalengine ?? 'not_set_up')
      ? {
          ...meta(),
          state: 'empty',
          data: { fresh_pct: null, fresh: 0, aging: 0, stale: 0, pages: 0 },
        }
      : { ...meta(), state: 'not_configured', setup: setup('optimalengine') },
    audience: usable(c.contentlab ?? 'not_set_up') ? { ...meta(), state: 'empty', data: { rows: [] } } : { ...meta(), state: 'not_configured', setup: setup('contentlab') },
    usage: {
      ...meta(),
      state: 'not_configured',
      setup: { slug: 'burn', href: '/usage?raw=sources' },
      data: {
        year,
        models_month: { tokens: 0, cents: 0 },
        compute_month: usable(c.miosa) ? { state: 'ready', credits: 0 } : { state: 'not_configured', credits: null, setup: setup('miosa') },
      },
    },
  };
}

/** W04's sections with a business behind them. */
export function richW04(): HomeSections {
  const daily = Array.from({ length: 14 }, (_, i) => {
    const n = 6 + ((i * 7) % 11);
    return {
      day: new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10),
      by_channel: {
        instagram: n,
        youtube: Math.round(n / 2),
        email: Math.round(n / 3),
      },
    };
  });
  const src = [
    { source: 'organic' as const, label: 'Organic', cents: 34_710_000 },
    { source: 'ads' as const, label: 'Ads', cents: 17_350_000 },
    { source: 'crm_inbound' as const, label: 'CRM inbound', cents: 11_040_000 },
  ];
  return {
    revenue: {
      ...meta(),
      state: 'ready',
      data: {
        ytd_cents: 63_100_000,
        currency: 'USD',
        from: '2026-01-01',
        by_source: src,
        delta_pct: null,
        trakyo_cents: null,
        trakyo_window: null,
      },
    },
    inbound: {
      ...meta(),
      state: 'ready',
      data: {
        last_24h: null,
        today: 22,
        resolution: 'day',
        hourly: Array(24).fill(null),
        daily,
        channels: ['email', 'instagram', 'youtube'],
      },
    },
    by_category: { ...meta(), state: 'ready', data: { rows: src } },
    kpis: {
      ...meta(),
      state: 'ready',
      data: {
        connections_live: 17,
        connections_total: 17,
        agents_live: 14,
        agents_total: 17,
        runs_7d: 212,
        brain_pages: 286,
      },
    },
    agents: {
      ...meta(),
      state: 'ready',
      data: {
        runs_7d: 212,
        all_ok: true,
        rows: [
          {
            agent_id: 'agent-ada',
            name: 'inbound-watcher',
            avatar: AV('orbit', 'cat-3'),
            summary: 'Announced 159 inbound',
            ok: true,
            at: ago(3),
            age: '3 min',
            href: '/agents?agent=agent-ada',
          },
          {
            agent_id: 'agent-bo',
            name: 'draft-approval-bot',
            avatar: AV('juno', 'cat-5'),
            summary: '179 drafts announced to Telegram',
            ok: true,
            at: ago(20),
            age: '20 min',
            href: '/agents?agent=agent-bo',
          },
          {
            agent_id: 'agent-cy',
            name: 'conductor',
            avatar: AV('quill', 'cat-9'),
            summary: 'Fanned the directive to 12 agents',
            ok: true,
            at: ago(45),
            age: '45 min',
            href: '/agents?agent=agent-cy',
          },
          {
            agent_id: 'agent-di',
            name: 'kendrick',
            avatar: AV('orbit', 'cat-7'),
            summary: '29 items processed',
            ok: true,
            at: ago(70),
            age: '1 h',
            href: '/agents?agent=agent-di',
          },
        ],
      },
    },
    agents_live: {
      ...meta(),
      state: 'ready',
      data: {
        live: 14,
        total: 17,
        more: 10,
        rows: [
          {
            agent_id: 'agent-ada',
            name: 'Daily Briefing',
            avatar: AV('orbit', 'cat-3'),
            state: 'running',
            href: '/agents?agent=agent-ada',
          },
          {
            agent_id: 'agent-bo',
            name: 'Drake',
            avatar: AV('juno', 'cat-5'),
            state: 'idle',
            href: '/agents?agent=agent-bo',
          },
          {
            agent_id: 'agent-cy',
            name: 'Archivist',
            avatar: AV('quill', 'cat-9'),
            state: 'idle',
            href: '/agents?agent=agent-cy',
          },
          {
            agent_id: 'agent-di',
            name: 'Kanye West',
            avatar: AV('orbit', 'cat-7'),
            state: 'idle',
            href: '/agents?agent=agent-di',
          },
        ],
      },
    },
    brain: {
      ...meta(),
      state: 'ready',
      data: { fresh_pct: 100, fresh: 286, aging: 0, stale: 0, pages: 286 },
    },
    audience: {
      ...meta(),
      state: 'ready',
      data: {
        rows: [
          {
            platform: 'instagram',
            handle: '@northwind',
            followers: 48_200,
            series: Array.from({ length: 30 }, (_, i) => 46_000 + i * 73),
            delta_pct: 2.4,
          },
        ],
      },
    },
    usage: {
      ...meta(),
      state: 'ready',
      data: {
        year: burnYear({ state: 'ready' }),
        models_month: { tokens: 1_840_000, cents: 2310 },
        compute_month: { state: 'ready', credits: 1200 },
      },
    },
  };
}

function freshSections(c: Conns): HomeSections {
  return {
    needs_you: {
      ...meta(),
      state: 'empty',
      data: { total: 0, rows: [], view_all: [] },
    },
    done_today: {
      ...meta(),
      state: 'empty',
      data: {
        count: 0,
        tasks: 0,
        runs: 0,
        renders: 0,
        failed: 0,
        since: NOW(),
        caption: '',
        rows: [],
      },
    },
    spend: {
      ...meta(),
      state: 'empty',
      data: {
        period_start: '2026-11-01T00:00:00Z',
        period_end: '2026-12-01T00:00:00Z',
        tz: 'UTC',
        known_cents: 0,
        unpriced_events: 0,
        by_kind: [],
        budget: null,
        credits: usable(c.miosa) ? { balance: null, unit: 'credits', hours_left: null } : null,
        credits_state: usable(c.miosa) ? 'ready' : 'not_configured',
        ...(usable(c.miosa) ? {} : { credits_setup: setup('miosa') }),
        billing: usable(c.stripe) ? { next_invoice_cents: null, next_invoice_at: null } : null,
        billing_state: usable(c.stripe) ? 'ready' : 'not_configured',
        ...(usable(c.stripe) ? {} : { billing_setup: setup('stripe') }),
      },
    },
    computers: usable(c.miosa)
      ? {
          ...meta(),
          state: 'empty',
          data: {
            rows: [],
            per_hour_cents: null,
            without_rate: 0,
            cloud_usable: true,
            own_mac_registered: false,
          },
        }
      : {
          ...meta(),
          state: 'not_configured',
          setup: setup('miosa'),
          data: {
            rows: [],
            per_hour_cents: null,
            without_rate: 0,
            cloud_usable: false,
            own_mac_registered: false,
          },
        },
    team: {
      ...meta(),
      state: 'empty',
      data: {
        departments: 0,
        agents: 0,
        people: 0,
        running: 0,
        graph_href: '/agents',
      },
    },
    outputs: {
      ...meta(),
      state: 'empty',
      data: { rows: [], thumbs_expire_at: null },
    },
    quick_actions: quickActions(c),
    checklist: checklist(2),
    ...freshW04(c),
  };
}

/** A fresh install, honest to the connection states. */
export function freshHome(conn: Conn | Partial<Conns> = 'not_set_up'): HomeMock {
  const c: Conns =
    typeof conn === 'string'
      ? { miosa: conn, stripe: conn, llm: conn, optimalengine: conn, contentlab: conn }
      : {
          miosa: conn.miosa ?? 'not_set_up',
          stripe: conn.stripe ?? 'not_set_up',
          llm: conn.llm ?? 'not_set_up',
          optimalengine: conn.optimalengine,
          contentlab: conn.contentlab,
        };
  return {
    sections: freshSections(c),
    sample: sampleSections(),
    workspace: {
      name: 'Northwind',
      timezone: 'Europe/London',
      timezone_source: 'profile',
      local_date: '2026-11-23',
    },
    greeting: { name: 'Ada', part_of_day: 'morning' },
    prefs: { hidden_cards: [], tour_done_at: null },
    graph: {
      nodes: [{ id: 'core', kind: 'core', label: 'Team', status: 'live', data: {} }],
      edges: [],
      meta: EMPTY_GRAPH_META,
    },
    conflicts: {},
    executions: {},
    keys: {},
    marked: [],
    gets: [],
    mediaGets: [],
    decisions: [],
    events: [],
  };
}

const needsRow = (over: Partial<S['HomeNeedsRow']> & Pick<S['HomeNeedsRow'], 'id' | 'title'>): S['HomeNeedsRow'] => ({
  kind: 'approval',
  detail: 'Waiting for a decision',
  priority: 'normal',
  waiting_since: ago(60),
  age: '1 h',
  owner: { kind: 'agent', id: 'a1', name: 'Editor' },
  estimate_cents: null,
  actions: ['approve', 'reject'],
  href: null,
  ...over,
});

const RICH_GRAPH = () =>
  teamGraph([
    { id: 'sales', name: 'Sales', agents: 4, running: 1 },
    { id: 'ops', name: 'Ops', agents: 3, running: 1 },
    { id: 'content', name: 'Content', agents: 2 },
  ]);

/** A busy workspace with every card ready (connections live). */
export function richHome(): HomeMock {
  const m = freshHome('live');
  m.sections = richSections();
  m.graph = RICH_GRAPH();
  return m;
}

function richSections(): HomeSections {
  const s = freshSections({ miosa: 'live', stripe: 'live', llm: 'live' });
  s.needs_you = {
    ...meta(),
    state: 'ready',
    data: {
      total: 7,
      rows: [
        needsRow({
          kind: 'machine',
          id: 'm-1',
          title: 'Render box',
          detail: 'Crashed: out of disk',
          priority: 'high',
          age: '2 h',
          owner: {
            kind: 'system',
            id: 'miosa_computer',
            name: 'Cloud computer',
          },
          actions: [],
          href: '/compute/m-1',
        }),
        needsRow({
          id: 'ap-1',
          title: 'Approve render v2',
          priority: 'high',
          estimate_cents: 140,
          age: '3 h',
        }),
        needsRow({ id: 'ap-2', title: 'Send the weekly update', age: '5 h' }),
        needsRow({
          kind: 'task',
          id: 't-1',
          title: 'Pick a thumbnail',
          detail: 'Blocked',
          actions: [],
          href: '/agents?tab=tasks',
          age: '6 h',
        }),
        needsRow({
          id: 'ap-3',
          title: 'Mine, an owner decides',
          actions: [],
          owner: { kind: 'user', id: 'user-e2e', name: 'Ada Founder' },
          age: '1 d',
        }),
      ],
      view_all: [
        { kind: 'approval', href: '/agents?tab=review', total: 4 },
        { kind: 'task', href: '/agents?tab=tasks', total: 2 },
        { kind: 'machine', href: '/compute', total: 1 },
      ],
    },
  };
  s.done_today = {
    ...meta(),
    state: 'ready',
    data: {
      count: 4,
      tasks: 2,
      runs: 1,
      renders: 1,
      failed: 1,
      since: ago(600),
      caption: '2 tasks · 1 run · 1 render since midnight',
      rows: [
        {
          kind: 'run',
          id: 'r-1',
          title: 'Researcher summarised 12 posts',
          ok: true,
          at: ago(10),
          age: '10 min',
          href: '/agents?agent=a2&sheet_tab=runs&run=r-1',
        },
        {
          kind: 'task',
          id: 'd-1',
          title: 'Draft the FAQ page',
          ok: true,
          at: ago(40),
          age: '40 min',
          href: '/agents?tab=tasks',
        },
        {
          kind: 'render',
          id: 'v-1',
          title: 'Launch reel v1',
          ok: false,
          at: ago(90),
          age: '1 h',
          href: '/studio/queue',
        },
      ],
    },
  };
  s.spend = {
    ...meta(),
    state: 'ready',
    data: {
      period_start: '2026-11-01T00:00:00Z',
      period_end: '2026-12-01T00:00:00Z',
      tz: 'UTC',
      known_cents: 4120,
      unpriced_events: 14,
      by_kind: [
        { kind: 'llm', label: 'Models', cents: 2650 },
        { kind: 'compute', label: 'Compute', cents: 1470 },
        { kind: 'apify', label: 'Apify', cents: null },
      ],
      budget: {
        cap_cents: 20000,
        alert_pct: 80,
        hard_stop: true,
        used_pct: 20.6,
        state: 'under',
      },
      credits: { balance: 812, unit: 'credits', hours_left: 64 },
      credits_state: 'ready',
      billing: {
        next_invoice_cents: 4900,
        next_invoice_at: '2026-12-01T00:00:00Z',
      },
      billing_state: 'ready',
    },
  };
  s.computers = {
    ...meta(),
    state: 'ready',
    data: {
      rows: [
        {
          id: 'c-1',
          name: 'Render box',
          kind: 'miosa_computer',
          size: 'Large',
          state: 'running',
          cost_per_hour_cents: 85,
          running_since: ago(120),
          assigned_to: { kind: 'agent', id: 'a1', name: 'Editor' },
          href: '/compute/c-1',
        },
        {
          id: 'c-2',
          name: 'Scratch sandbox',
          kind: 'miosa_sandbox',
          size: 'Small',
          state: 'running',
          cost_per_hour_cents: 25,
          running_since: ago(30),
          assigned_to: null,
          href: '/compute/c-2',
        },
        {
          id: 'c-3',
          name: 'Studio Mac',
          kind: 'own_machine',
          size: null,
          state: 'running',
          cost_per_hour_cents: null,
          running_since: ago(400),
          assigned_to: null,
          href: '/compute/c-3',
        },
      ],
      per_hour_cents: 110,
      without_rate: 1,
      cloud_usable: true,
      own_mac_registered: true,
    },
  };
  s.team = {
    ...meta(),
    state: 'ready',
    data: {
      departments: 3,
      agents: 9,
      people: 1,
      running: 2,
      graph_href: '/agents',
    },
  };
  s.outputs = {
    ...meta(),
    state: 'ready',
    data: {
      rows: [
        {
          kind: 'render',
          id: 'e1:3',
          title: 'Tour video v3',
          module: 'studio',
          status: 'review',
          at: ago(25),
          age: '25 min',
          thumb_url: `${API_URL}/api/v1/fos/media/tok-e1-3?sig=abc&exp=900`,
          aspect: '16:9',
          href: '/studio/videos/e1',
        },
        {
          kind: 'deliverable',
          id: 'dl-1',
          title: 'Competitor teardown',
          module: 'agents',
          status: 'pending',
          at: ago(60),
          age: '1 h',
          thumb_url: null,
          aspect: '16:9',
          href: '/agents?tab=review',
        },
        {
          kind: 'render',
          id: 'e2:2',
          title: 'Launch reel v2',
          module: 'studio',
          status: 'review',
          at: ago(180),
          age: '3 h',
          thumb_url: `${API_URL}/api/v1/fos/media/tok-e2-2?sig=def&exp=900`,
          aspect: '9:16',
          href: '/studio/videos/e2',
        },
      ],
      thumbs_expire_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
  };
  s.checklist = checklist(6);
  Object.assign(s, richW04());
  return s;
}

/** ?sample=1: every card filled, every action off. */
export function sampleSections(): HomeSections {
  const r = richSections();
  r.quick_actions = {
    ...meta(),
    state: 'ready',
    data: {
      actions: [
        {
          id: 'make_computer',
          label: 'Make a computer',
          href: '/compute?make=1',
          enabled: false,
          disabled_reason: 'Sample data',
        },
        {
          id: 'add_agent',
          label: 'Add an agent',
          href: '/agents',
          enabled: false,
          disabled_reason: 'Sample data',
        },
        {
          id: 'start_edit',
          label: 'Start an edit',
          href: '/studio',
          enabled: false,
          disabled_reason: 'Sample data',
        },
      ],
    },
  };
  for (const v of Object.values(r)) if (v) v.source = 'sample';
  return r;
}

/** Install the Home routes for m. */
export async function routeHome(page: Page, m: HomeMock) {
  const payload = (sample: boolean, only: SectionName[] | null): HomePayload => {
    const all = sample ? m.sample : m.sections;
    const sections: HomeSections = {};
    for (const [k, v] of Object.entries(all) as [SectionName, NonNullable<HomeSections[SectionName]>][]) {
      if (!v) continue;
      if (only && !only.includes(k)) continue;
      if (!sample && (m.prefs.hidden_cards as string[]).includes(k)) continue;
      (sections as Record<string, unknown>)[k] = v;
    }
    const status: string[] = [];
    const n = sections.needs_you;
    if (n?.state === 'ready' && n.data && n.data.total) status.push(n.data.total === 1 ? '1 needs you' : `${n.data.total} need you`);
    const c = sections.computers;
    if (c?.state === 'ready' && c.data?.rows.length) status.push(`${c.data.rows.length} computer${c.data.rows.length === 1 ? '' : 's'} running`);
    const sp = sections.spend;
    if (sp?.state === 'ready' && sp.data && sp.data.known_cents !== null) status.push(`$${(sp.data.known_cents / 100).toFixed(2)} this month`);
    const pills: HomePayload['status_pills'] = [];
    if (n && c && (n.state === 'ready' || n.state === 'empty')) {
      const machines = (n.data?.rows ?? []).filter((r) => r.kind === 'machine').length;
      pills.push(
        machines
          ? {
              kind: 'health',
              text: machines === 1 ? '1 needs attention' : `${machines} need attention`,
              tone: 'warn',
            }
          : { kind: 'health', text: 'All nominal', tone: 'ok' },
      );
    }
    const ib = sections.inbound;
    if (ib?.state === 'ready' && ib.data?.today != null)
      pills.push({
        kind: 'inbound',
        text: `${ib.data.today} inbound today`,
        tone: 'ok',
      });
    const al = sections.agents_live;
    if (al && (al.state === 'ready' || al.state === 'empty') && al.data && al.data.total > 0)
      pills.push({
        kind: 'agents',
        text: `${al.data.live}/${al.data.total} agents live`,
        tone: 'ok',
      });
    return {
      as_of: NOW(),
      sample,
      workspace: m.workspace,
      greeting: m.greeting,
      status_line: status,
      status_pills: pills,
      sections,
    };
  };

  await page.route(`${API_URL}/api/v1/fos/home**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    const url = new URL(req.url());
    if (url.pathname === '/api/v1/fos/home' && req.method() === 'GET') {
      m.gets.push(url.searchParams);
      if (m.delayMs) await new Promise((r) => setTimeout(r, m.delayMs));
      const only = url.searchParams.get('sections');
      return json(route, payload(url.searchParams.get('sample') === '1', only ? (only.split(',') as SectionName[]) : null));
    }
    if (url.pathname === '/api/v1/fos/home/prefs') {
      if (req.method() === 'GET') return json(route, m.prefs);
      if (req.method() === 'PUT') {
        const b = (req.postDataJSON() ?? {}) as {
          hidden_cards?: string[];
          tour_done?: boolean;
        };
        if (b.hidden_cards) {
          const bad = b.hidden_cards.find((c) => !['team', 'outputs', 'quick_actions'].includes(c));
          if (bad) return fail(route, 400, 'card_not_hideable', `The "${bad}" card can't be hidden.`);
          m.prefs = {
            ...m.prefs,
            hidden_cards: [...new Set(b.hidden_cards)].sort() as S['HomePrefs']['hidden_cards'],
          };
        }
        if (b.tour_done !== undefined)
          m.prefs = {
            ...m.prefs,
            tour_done_at: b.tour_done ? (m.prefs.tour_done_at ?? NOW()) : null,
          };
        return json(route, m.prefs);
      }
    }
    return route.fallback();
  });

  await page.route(`${API_URL}/api/v1/fos/graph*`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') !== 'team') return route.fallback();
    if (m.graphDelayMs) await new Promise((r) => setTimeout(r, m.graphDelayMs));
    if (m.graph === 'error') return fail(route, 500, 'internal', 'The team view could not be built.');
    return json(route, m.graph);
  });

  // Thumbnails are signed media links (§6.14): a tiny PNG, or 404 for a broken token.
  await page.route(`${API_URL}/api/v1/fos/media/**`, async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.includes('/tok-')) return route.fallback();
    m.mediaGets.push(url.pathname + url.search);
    if (url.pathname.includes('broken')) return route.fulfill({ status: 404, headers: cors(route), body: '' });
    return route.fulfill({
      status: 200,
      headers: { ...cors(route), 'content-type': 'image/png' },
      body: PNG,
    });
  });

  // Decisions go through the platform approval routes (X13): once per key.
  await page.route(`${API_URL}/api/v1/fos/approvals/*/*`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const [, , , , , id, verb] = url.pathname.split('/');
    const rows = m.sections.needs_you?.data?.rows ?? [];
    if (req.method() !== 'POST' || !id || !rows.some((r) => r.id === id) || (verb !== 'approve' && verb !== 'reject')) return route.fallback();
    const key = req.headers()['idempotency-key'] ?? '';
    m.decisions.push({ id, verb, key, body: req.postDataJSON() });
    if (key && m.keys[key]) return json(route, m.keys[key]);
    if (m.conflicts[id]) return fail(route, 409, 'already_decided', m.conflicts[id]!);
    const b = (req.postDataJSON() ?? {}) as { reason?: string };
    if (verb === 'reject' && !b.reason?.trim()) return fail(route, 400, 'reason_required', 'Say why you are rejecting this.');
    await new Promise((r) => setTimeout(r, 150));
    m.executions[id] = (m.executions[id] ?? 0) + 1;
    const ny = m.sections.needs_you!;
    const left = ny.data!.rows.filter((r) => r.id !== id);
    m.sections.needs_you = {
      ...ny,
      state: left.length ? 'ready' : 'empty',
      data: { ...ny.data!, rows: left, total: ny.data!.total - 1 },
    };
    const body = { id, status: verb === 'approve' ? 'approved' : 'rejected' };
    if (key) m.keys[key] = body;
    return json(route, body);
  });

  await page.route(`${API_URL}/api/v1/fos/settings/setup/steps/*/mark`, async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const id = new URL(req.url()).pathname.split('/').slice(-2)[0]!;
    // Only Home's own fixture steps; Settings' steps go on to the Settings mock.
    if (!m.sections.checklist?.data?.steps.some((st) => st.id === id)) return route.fallback();
    m.marked.push(id);
    m.onMark?.(id, m);
    return route.fulfill({ status: 204, headers: cors(route) });
  });

  if (m.live) {
    let sent = 0;
    await page.route(`${API_URL}/api/v1/fos/events**`, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
      // EventSource's own reconnects keep the first URL and Playwright may not
      // show the Last-Event-ID header, so each event is sent once, like a stream.
      const deadline = Date.now() + 1500;
      let ready = m.events.filter((e) => e.id > sent);
      while (!ready.length && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        ready = m.events.filter((e) => e.id > sent);
      }
      sent = Math.max(sent, ...ready.map((e) => e.id));
      return route
        .fulfill({
          status: 200,
          headers: { ...cors(route), 'content-type': 'text/event-stream' },
          body: `retry: 150\n\n${ready.map((e) => `id: ${e.id}\nevent: ${e.topic}\ndata: ${JSON.stringify(e)}\n\n`).join('')}: heartbeat\n\n`,
        })
        .catch(() => undefined);
    });
  }
}

/** Push one topic event onto a live mock. */
export function pushEvent(m: HomeMock, topic: string, type: string) {
  const id = (m.events.at(-1)?.id ?? 0) + 1;
  m.events.push({ id, topic, type, at: NOW(), data: {} });
}

/** Registered by mock-api.ts: a fresh install honest to the forced connection states. */
export async function homeMock(page: Page, _api: MockApi, opts: MockApiOptions, connState: string) {
  const states = opts.connectionsOptions?.states ?? {};
  const c = (slug: string) => (states as Record<string, Conn | undefined>)[slug] ?? (connState as Conn);
  const o = (opts as { home?: HomeMockOptions }).home;
  const m =
    o?.world === 'rich'
      ? richHome()
      : freshHome({
          miosa: c('miosa'),
          stripe: c('stripe'),
          llm: c('llm'),
          optimalengine: c('optimalengine'),
          contentlab: c('contentlab'),
        });
  // The agents mock's team, when a test seeds one, is Home's Agents live (W05-15 audits its avatars).
  const seeds = (opts as { agents?: { agents?: { id: string; name: string; state?: string }[] } }).agents?.agents ?? [];
  if (seeds.length && o?.world !== 'rich') {
    const live = seeds.filter((a) => a.state !== 'paused' && a.state !== 'archived');
    m.sections.agents_live = {
      ...meta(),
      state: live.length ? 'ready' : 'empty',
      data: {
        live: live.length,
        total: seeds.length,
        more: Math.max(0, live.length - 4),
        rows: live
          .slice(0, 4)
          .map((a, i) => ({ agent_id: a.id, name: a.name, avatar: AV(['orbit', 'juno', 'quill'][i % 3]!, `cat-${(i % 9) + 1}`), state: 'idle', href: `/agents?agent=${a.id}` })),
      },
    };
  }
  await routeHome(page, m);
}

/** mockApi options for Home: the world it answers (default a fresh install honest to the connections). */
export type HomeMockOptions = { world?: 'fresh' | 'rich' };

/**
 * W04: Home's states for the W16 record (`homeMock:ready`,
 * `homeMock:not_set_up`) and the layout-kept run.
 */
export const layoutStates: Record<string, LayoutState> = {
  ready: {
    api: { connections: 'live', home: { world: 'rich' } } as MockApiOptions,
  },
  not_set_up: { api: { connections: 'not_set_up' } },
};
