import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';
import type { GraphEdge, GraphNode, GraphPayload } from '../../../src/graph/types';

/**
 * The e2e stand-in for M08's routes (docs/founderos/openapi/skills.yaml) and
 * GET /graph?view=skills. A small stateful server that mirrors the Go
 * service: propose writes nothing; create makes a draft; PUT body needs
 * If-Match and answers 409 stale_version on an old sha; links and
 * dependencies (a cycle is 409 dependency_cycle with its path); a folder
 * import with a dry run report and an idempotent commit; the skills graph
 * built from the same state (sectors, depth by dependency, one node per skill
 * per sector, an Unassigned sector).
 *
 * mock-api.ts calls skillsMock after the other module mocks, so these routes
 * win; other graph views fall back to the brain mock.
 */
export type SeedSkill = {
  slug: string;
  name?: string;
  description?: string;
  group?: string; // Domain/Group
  status?: 'draft' | 'live' | 'archived';
  body?: string;
  files?: Record<string, string>;
  runs?: number;
};

export type SkillsMockOptions = {
  departments?: { id: string; name: string; position?: number; colour_token?: string }[];
  /** Agents the skills view draws (pass the same ids to the agents mock for the sheet). */
  agents?: { id: string; name: string; slug?: string; department_id?: string | null; tier?: string }[];
  skills?: SeedSkill[];
  /** [agent id, slug, pinned sha?] */
  links?: [string, string, string?][];
  /** [skill, builds_on] */
  deps?: [string, string][];
  /** The brain: live indexes skills; none leaves them not_configured. Default from the optimalengine connection. */
  oe?: 'live' | 'none';
  /** Serve this payload for view=skills (the perf fixture). */
  graph?: GraphPayload;
  /** W07: serve a seeded tree fixture (tests/fixtures/skills/skills-tree-N.json) for view=skills and its timeline. */
  fixture?: 79 | 200 | 400;
  /** W07: live growth. The graph route serves `live.payload`; each push sends its events on the stream. */
  live?: SkillsLive;
  /** W07: the timeline (GET /skills/timeline); built from the skills when absent. */
  timeline?: { items: unknown[]; first_at: string | null; now: string; truncated: boolean };
  graphDelayMs?: number;
  /**
   * Chromium leaves the bodies of files picked from disk out of an
   * intercepted request, so the import mock reads each path under this
   * folder (the parent of the folder the test picks) when a part is empty.
   */
  importRoot?: string;
};

export function withSkills(skills: SkillsMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, skills } as MockApiOptions;
}

type TreeFixture = { payload: GraphPayload; timeline: { items: unknown[]; first_at: string | null; now: string; truncated: boolean } };
const fixtureCache = new Map<number, TreeFixture>();
/** W07-04's fixtures, as the mock serves them. */
export function skillsTreeFixture(n: 79 | 200 | 400): TreeFixture {
  if (!fixtureCache.has(n)) fixtureCache.set(n, JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/skills/skills-tree-${n}.json`, import.meta.url)), 'utf8')) as TreeFixture);
  return structuredClone(fixtureCache.get(n)!);
}

/**
 * Live growth for the tree specs: `push(events, payload)` makes the next
 * graph fetch serve `payload` and sends `events` on the workspace stream
 * (the stream reconnects 50 ms after each batch, then waits for the next).
 */
export type SkillsLive = {
  payload: GraphPayload;
  queue: Record<string, unknown>[][];
  wake: (() => void) | null;
  push(events: { type: string; data: Record<string, unknown> }[], payload: GraphPayload): void;
};
export function skillsLive(payload: GraphPayload): SkillsLive {
  let id = 5000;
  const live: SkillsLive = {
    payload,
    queue: [],
    wake: null,
    push(events, next) {
      live.payload = next;
      live.queue.push(events.map((e) => ({ id: ++id, topic: 'skills', type: e.type, subject_id: null, at: '2026-11-22T10:00:00Z', data: e.data })));
      live.wake?.();
    },
  };
  return live;
}

/** A payload with one more skill in a domain and group (a copy in the Unassigned sector, as Go places an unlinked skill). */
export function withExtraSkill(p: GraphPayload, slug: string, domain: string, group: string, appeared = '2026-11-21T09:00:00Z'): GraphPayload {
  const next = structuredClone(p);
  next.nodes.push({
    id: `skill:${slug}@unassigned`,
    kind: 'skill',
    label: slug,
    parent_id: null,
    ring: 2,
    status: 'live',
    data: { skill_id: `00000000-0000-4000-8000-${slug.length.toString().padStart(12, '0')}`, slug, name: slug, description: `${slug} grew in.`, domain, group_name: group, group: `${domain}/${group}`, status: 'live', version: 'abcdefabcdef', agents_count: 0, runs_30d: 0, last_run_at: null, oe_state: 'indexed', depth: 0, sector: 'unassigned', used_by: [], builds_on: [], appeared_at: appeared, approx: false },
  } as GraphNode);
  next.meta = { ...next.meta, content_key: `${next.meta.content_key}+${slug}` };
  return next;
}

/** Layout states for the W16 harness (records/skills.json). */
export const layoutStates = {
  ready: { api: withSkills({ fixture: 79 }, { connections: 'live' }) },
  empty: { api: withSkills({ skills: [] }, { connections: 'live' }) },
  not_set_up: { api: withSkills({ fixture: 79, oe: 'none' }, { connections: 'not_set_up' }) },
};

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const NOW = '2026-11-22T10:00:00Z';
const P = '/api/v1/fos/skills';

type File = { path: string; content: string };
type Version = { sha: string; body: string; files: File[]; created_at: string };
type MSkill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  domain: string;
  group: string;
  status: string;
  versions: Version[];
  oe_state: string;
  runs: number;
  source: string;
};

function hex(s: string): string {
  let out = '';
  for (let k = 0; out.length < 64; k++) {
    let h = 0x811c9dc5 ^ k;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}

function shaOf(files: File[]): string {
  return hex(
    [...files]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((f) => `${f.path}\0${hex(f.content)}\n`)
      .join(''),
  );
}

export function kebab(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

const STOP = new Set(
  `a an and are as at be been but by can could did do does for from had has have how i if in into is it its itself me my of on or our ours so than that the their them then there these they this those to too us was we were what when where which while who whom why will with would you your yours about after again all also any because before being below between both down during each few further here just more most no nor not now off once only other out over own same should some such through under until up very skill skills use uses using used make makes help helps new get gets want wants need needs`.split(
    ' ',
  ),
); // the Go list (skills/parse.go)

function deriveName(desc: string): string {
  const words = kebab(desc.replace(/-/g, ' ')).split('-').filter((w) => w && !STOP.has(w)).slice(0, 5);
  return kebab(words.join(' ')).slice(0, 40).replace(/-+$/g, '') || 'draft-skill';
}

/** The frontmatter fields the mock reads (name, description, builds_on, group). */
function frontmatter(doc: string): { name?: string; description?: string; builds_on: string[]; group?: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(doc);
  if (!m) return null;
  const get = (k: string) => {
    const x = new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1]);
    if (!x) return undefined;
    let v = x[1].trim();
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v) as string;
      } catch {
        v = v.slice(1, -1);
      }
    } else if (v.startsWith("'")) v = v.slice(1, -1);
    return v;
  };
  const bo = get('builds_on');
  const list = bo ? bo.replace(/^\[|\]$/g, '').split(',').map((x) => kebab(x.trim())).filter(Boolean) : [];
  return { name: get('name'), description: get('description'), builds_on: list, group: get('group') };
}

function draftDoc(slug: string, desc: string): string {
  return `---\nname: ${slug}\ndescription: ${JSON.stringify(desc)}\n---\n\n${desc}\n\nDraft: flesh this out before first use.\n`;
}

export async function skillsMock(page: Page, api: MockApi, opts: MockApiOptions & { skills?: SkillsMockOptions }, oeConn: string) {
  const o = opts.skills ?? {};
  const oe = o.oe ?? (oeConn === 'live' || api.state.fakes?.includes('oe') ? 'live' : 'none');
  const fx = o.fixture ? skillsTreeFixture(o.fixture) : null;
  const noOe = (p: GraphPayload): GraphPayload => ({
    ...p,
    nodes: p.nodes.map((n) => (n.kind === 'skill' ? { ...n, data: { ...n.data, oe_state: 'not_configured' } } : n)),
    meta: { ...p.meta, oe: { ...p.meta.oe, state: 'none' } },
  });
  // W07-14: the caller's own view prefs.
  let viewPrefs: Record<string, string> = { layout: 'auto', group_by: 'domain' };
  let ids = 0;
  const nid = (p: string) => `${p}-${String(++ids).padStart(4, '0')}`;
  const departments = (o.departments ?? []).map((d, i) => ({ position: i + 1, ...d }));
  const agents = [{ id: 'agent-conductor', name: 'Conductor', slug: 'conductor', department_id: null as string | null, tier: 'lead' }, ...(o.agents ?? []).map((a) => ({ slug: kebab(a.name), department_id: null, tier: 'worker', ...a }))];
  const skills = new Map<string, MSkill>();
  const links: { agent: string; slug: string; pinned: string | null }[] = [];
  const deps: { skill: string; on: string; source: string }[] = [];
  const imports = new Map<string, { rows: Json[]; stored: Map<string, File[]>; expires: number; result?: Json }>();
  type Json = Record<string, unknown>;

  const addSkill = (s: SeedSkill, source = 'api') => {
    const [domain, group] = (s.group ?? 'General/Uncategorised').split('/');
    const desc = s.description ?? `${s.slug} skill.`;
    const files: File[] = [{ path: 'SKILL.md', content: s.body ?? `---\nname: ${s.slug}\ndescription: ${desc}\n---\n\nBody of ${s.slug}.\n` }, { path: 'GROUP', content: `${domain}/${group}\n` }];
    for (const [p, c] of Object.entries(s.files ?? {})) files.push({ path: p, content: c });
    const sk: MSkill = {
      id: `00000000-0000-4000-8000-${String(skills.size + 1).padStart(12, '0')}`,
      slug: s.slug,
      name: s.name ?? s.slug,
      description: desc,
      domain,
      group,
      status: s.status ?? 'live',
      versions: [{ sha: shaOf(files), body: files[0].content, files, created_at: NOW }],
      oe_state: oe === 'live' ? 'indexed' : 'not_configured',
      runs: s.runs ?? 0,
      source,
    };
    skills.set(sk.slug, sk);
    return sk;
  };
  for (const s of o.skills ?? []) addSkill(s);
  // W07: a tree fixture's skills, agents and links also back the skill routes (the reader, the list).
  if (fx) {
    const seen = new Set<string>();
    for (const n of fx.payload.nodes) {
      if (n.kind === 'agent' && !agents.some((a) => a.id === String(n.data.agent_id))) agents.push({ id: String(n.data.agent_id), name: n.label, slug: String(n.data.slug ?? kebab(n.label)), department_id: (n.data.department_id as string | null) ?? null, tier: 'worker' });
      if (n.kind !== 'skill' || seen.has(String(n.data.slug))) continue;
      seen.add(String(n.data.slug));
      const sk = addSkill({ slug: String(n.data.slug), name: String(n.data.name ?? n.label), description: String(n.data.description ?? ''), group: String(n.data.group), status: n.status as 'live' | 'draft', runs: Number(n.data.runs_30d ?? 0) });
      if (oe === 'live') sk.oe_state = String(n.data.oe_state ?? sk.oe_state);
    }
    const slugOf = new Map(fx.payload.nodes.filter((n) => n.kind === 'skill').map((n) => [n.id, String(n.data.slug)]));
    for (const e of fx.payload.edges) {
      if (e.kind !== 'uses_skill') continue;
      const agent = e.source.replace(/^agent:/, '');
      const slug = slugOf.get(e.target);
      if (slug && !links.some((l) => l.agent === agent && l.slug === slug)) links.push({ agent, slug, pinned: null });
    }
  }
  for (const [agent, slug, pin] of o.links ?? []) links.push({ agent, slug, pinned: pin ?? null });
  for (const [skill, on] of o.deps ?? []) deps.push({ skill, on, source: 'manual' });

  const cur = (s: MSkill) => s.versions[s.versions.length - 1];
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  const usedBy = (s: MSkill) => links.filter((l) => l.slug === s.slug && agents.some((a) => a.id === l.agent));
  const summary = (s: MSkill) => ({
    slug: s.slug,
    name: s.name,
    description: s.description,
    domain: s.domain,
    group: s.group,
    status: s.status,
    version: cur(s).sha.slice(0, 12),
    agents_count: usedBy(s).length,
    runs_30d: s.runs,
    last_run_at: s.runs ? NOW : null,
    oe_state: s.oe_state,
  });
  const full = (s: MSkill) => ({
    ...summary(s),
    id: s.id,
    current_sha: cur(s).sha,
    body: cur(s).body,
    frontmatter: { name: s.slug, description: s.description },
    files: cur(s).files.map((f) => ({ path: f.path, size: f.content.length, sha256: hex(f.content) })),
    used_by: usedBy(s).map((l) => ({ agent_id: l.agent, name: agentName(l.agent), slug: agents.find((a) => a.id === l.agent)?.slug ?? '', pinned_sha: l.pinned })),
    builds_on: deps.filter((d) => d.skill === s.slug).map((d) => d.on).sort(),
    used_in: deps.filter((d) => d.on === s.slug).map((d) => d.skill).sort(),
    reads: [],
    warnings: [],
    oe: { state: s.oe_state, indexed_sha: s.oe_state === 'indexed' ? cur(s).sha : null, signal_id: s.oe_state === 'indexed' ? 'sig_0001' : null, error: null, attempts: 0, retry_at: null },
    source: s.source,
    created_by: 'user-e2e',
    created_at: NOW,
    updated_at: NOW,
  });

  // A path from a to b along builds_on, or null.
  const path = (a: string, b: string): string[] | null => {
    const prev = new Map<string, string>();
    const q = [a];
    const seen = new Set([a]);
    while (q.length) {
      const n = q.shift()!;
      if (n === b) {
        const out = [b];
        for (let c = b; c !== a; c = prev.get(c)!) out.unshift(prev.get(c)!);
        return out;
      }
      for (const d of deps.filter((x) => x.skill === n)) {
        if (!seen.has(d.on)) {
          seen.add(d.on);
          prev.set(d.on, n);
          q.push(d.on);
        }
      }
    }
    return null;
  };

  const graph = (): GraphPayload => {
    const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: 'Skills', ring: 0, status: 'idle', data: { skills: skills.size } }];
    const edges: GraphEdge[] = [];
    const live = [...skills.values()].filter((s) => s.status !== 'archived');
    const bySlug = new Map(live.map((s) => [s.slug, s]));
    const placed = new Set<string>();
    const sectorOf = (a: (typeof agents)[number]) => (a.department_id && departments.some((d) => d.id === a.department_id) ? a.department_id : 'support');
    const sectors = [...departments.map((d) => d.id), 'support'];
    const skillNode = (s: MSkill, sector: string, depth: number, used: string[]) => {
      placed.add(s.slug);
      const parent = sector === 'support' || sector === 'unassigned' ? null : `department:${sector}`;
      nodes.push({
        id: `skill:${s.slug}@${sector}`,
        kind: 'skill',
        label: s.name,
        parent_id: parent,
        ring: 2 + Math.min(depth, 2),
        status: s.status,
        data: {
          skill_id: s.id, slug: s.slug, name: s.name, description: s.description, domain: s.domain, group_name: s.group, group: `${s.domain}/${s.group}`, status: s.status,
          version: cur(s).sha.slice(0, 12), agents_count: usedBy(s).length, runs_30d: s.runs, runs_daily: Array.from({ length: 30 }, (_, i) => (i === 29 ? s.runs : 0)), last_run_at: null,
          oe_state: s.oe_state, depth, sector, ...(parent ? { department_id: sector } : {}), used_by: used, builds_on: deps.filter((d) => d.skill === s.slug).map((d) => d.on),
          appeared_at: NOW, approx: s.source === 'import',
        },
      });
      for (const a of used) edges.push({ source: a, target: `skill:${s.slug}@${sector}`, kind: 'uses_skill' });
    };
    const fill = (sector: string, roots: Map<string, string[]>) => {
      const depth = new Map<string, number>();
      const q: string[] = [];
      for (const r of roots.keys()) {
        depth.set(r, 0);
        q.push(r);
      }
      while (q.length) {
        const n = q.shift()!;
        for (const d of deps.filter((x) => x.skill === n && bySlug.has(x.on))) {
          if (!depth.has(d.on) || depth.get(n)! + 1 < depth.get(d.on)!) {
            depth.set(d.on, depth.get(n)! + 1);
            q.push(d.on);
          }
        }
      }
      for (const [slug, dp] of [...depth.entries()].sort()) skillNode(bySlug.get(slug)!, sector, dp, roots.get(slug) ?? []);
      for (const slug of depth.keys()) for (const d of deps.filter((x) => x.skill === slug && depth.has(x.on))) edges.push({ source: `skill:${slug}@${sector}`, target: `skill:${d.on}@${sector}`, kind: 'depends_on' });
    };
    for (const key of sectors) {
      const members = agents.filter((a) => sectorOf(a) === key);
      if (!members.length) continue;
      const dept = departments.find((d) => d.id === key);
      if (dept) {
        nodes.push({ id: `department:${dept.id}`, kind: 'department', label: dept.name, ring: 1, status: 'idle', data: { department_id: dept.id, position: dept.position, colour_token: dept.colour_token ?? null, sector: key, agents: members.length } });
        edges.push({ source: 'core', target: `department:${dept.id}`, kind: 'pillar' });
      }
      const roots = new Map<string, string[]>();
      for (const a of members) {
        const mine = links.filter((l) => l.agent === a.id && bySlug.has(l.slug));
        nodes.push({
          id: `agent:${a.id}`, kind: 'agent', label: a.name, parent_id: dept ? `department:${dept.id}` : null, ring: 1, status: 'idle',
          data: { agent_id: a.id, slug: a.slug, tier: a.tier, department_id: dept ? dept.id : null, support: !dept, sector: key, skills: mine.map((l) => l.slug), skill_pins: mine.map((l) => ({ slug: l.slug, pinned_sha: l.pinned ? l.pinned.slice(0, 12) : null })) },
        });
        if (dept) edges.push({ source: `agent:${a.id}`, target: `department:${dept.id}`, kind: 'member_of' });
        for (const l of mine) roots.set(l.slug, [...(roots.get(l.slug) ?? []), `agent:${a.id}`]);
      }
      fill(key, roots);
    }
    const rest = live.filter((s) => !placed.has(s.slug));
    if (rest.length) {
      const inRest = new Set(rest.map((s) => s.slug));
      const dependedOn = new Set(deps.filter((d) => inRest.has(d.skill) && inRest.has(d.on)).map((d) => d.on));
      fill('unassigned', new Map(rest.filter((s) => !dependedOn.has(s.slug)).map((s) => [s.slug, []])));
    }
    const linked = live.filter((s) => usedBy(s).length > 0).length;
    return {
      nodes,
      edges,
      meta: {
        view: 'skills',
        built_at: NOW,
        content_key: hex(JSON.stringify([nodes.map((n) => [n.id, n.ring]), edges])).slice(0, 20),
        oe: { state: oe === 'live' ? 'live' : 'none', age_s: oe === 'live' ? 0 : null, captured_at: null, keyword_only: false, degraded: [], warnings: [], error: null },
        counts: {},
        caps_hit: { contexts: false, edges: false, entities: false },
        stats: { skills: live.length, linked, unused: live.length - linked, drafts: live.filter((s) => s.status === 'draft').length, runs_30d: live.reduce((a, s) => a + s.runs, 0), brain_skills: oe === 'live' ? live.length : null },
        containers: [],
        empty_departments: departments.filter((d) => !agents.some((a) => a.department_id === d.id)).map((d) => ({ id: `department:${d.id}`, label: d.name })),
      },
    };
  };

  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (route: Route, status: number, code: string, message: string, detail?: unknown) => json(route, { error: { code, message, ...(detail ? { detail } : {}), ref: 'e2e' } }, status);
  const body = (route: Route): Json => {
    try {
      return (route.request().postDataJSON() as Json) ?? {};
    } catch {
      return {};
    }
  };

  await page.route(`${API_URL}/api/v1/fos/graph*`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') !== 'skills') return route.fallback();
    if (o.graphDelayMs) await new Promise((r) => setTimeout(r, o.graphDelayMs));
    if (o.live) return json(route, o.live.payload);
    if (fx) return json(route, oe === 'none' ? noOe(fx.payload) : fx.payload);
    return json(route, o.graph ?? graph());
  });

  // W07: the live stream for growth specs.
  if (o.live) {
    const live = o.live;
    await page.route(`${API_URL}/api/v1/fos/events*`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      while (!live.queue.length) await new Promise<void>((r) => (live.wake = r));
      const batch = live.queue.shift()!;
      const body = batch.map((e) => `id: ${String(e.id)}\nevent: skills\ndata: ${JSON.stringify(e)}\n\n`).join('');
      return route
        .fulfill({ status: 200, headers: { 'access-control-allow-origin': route.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `retry: 50\n\n${body}` })
        .catch(() => undefined);
    });
  }

  const handle = async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const m = req.method();
    if (m === 'OPTIONS') return route.fallback();
    const rest = url.pathname.slice(P.length).split('/').filter(Boolean).map(decodeURIComponent);
    // W07-12: GET /skills/timeline
    if (m === 'GET' && rest.length === 1 && rest[0] === 'timeline') {
      if (o.timeline) return json(route, o.timeline);
      if (fx) return json(route, fx.timeline);
      const items = [...skills.values()]
        .map((s2, i) => ({ slug: s2.slug, name: s2.name, domain: s2.domain, group: s2.group, appeared_at: new Date(Date.parse(NOW) - (skills.size - i) * 86400000 * 9).toISOString(), approx: s2.source === 'import', archived_at: s2.status === 'archived' ? NOW : null }))
        .sort((a, b) => (a.appeared_at < b.appeared_at ? -1 : 1));
      return json(route, { items, first_at: items[0]?.appeared_at ?? null, now: NOW, truncated: false });
    }
    // W07-14: GET and PUT /skills/view-prefs
    if (rest.length === 1 && rest[0] === 'view-prefs') {
      if (m === 'GET') return json(route, viewPrefs);
      if (m === 'PUT') {
        const b = body(route);
        if (b.layout !== undefined && !['auto', 'radial', 'columns'].includes(String(b.layout))) return fail(route, 400, 'invalid_layout', 'Layout is auto, radial or columns.');
        if (b.group_by !== undefined && !['domain', 'department', 'agent'].includes(String(b.group_by))) return fail(route, 400, 'invalid_group_by', 'Group by is domain, department or agent.');
        viewPrefs = { ...viewPrefs, ...(b.layout ? { layout: String(b.layout) } : {}), ...(b.group_by ? { group_by: String(b.group_by) } : {}) };
        return json(route, viewPrefs);
      }
    }
    // GET /skills
    if (m === 'GET' && rest.length === 0) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const status = url.searchParams.get('status') ?? '';
      const agent = url.searchParams.get('agent_id');
      const unused = url.searchParams.get('unused') === 'true';
      const items = [...skills.values()]
        .filter((s) => (status === 'all' ? true : status ? s.status === status : s.status !== 'archived'))
        .filter((s) => !q || `${s.slug} ${s.name} ${s.description}`.toLowerCase().includes(q))
        .filter((s) => !agent || links.some((l) => l.agent === agent && l.slug === s.slug))
        .filter((s) => !unused || usedBy(s).length === 0)
        .sort((a, b) => (a.slug < b.slug ? -1 : 1))
        .map(summary);
      return json(route, { items, next_cursor: null });
    }
    if (m === 'GET' && rest[0] === 'groups') {
      const g = new Map<string, number>();
      for (const s of skills.values()) if (s.status !== 'archived') g.set(`${s.domain}/${s.group}`, (g.get(`${s.domain}/${s.group}`) ?? 0) + 1);
      return json(route, { items: [...g.entries()].sort().map(([k, count]) => ({ domain: k.split('/')[0], group: k.split('/')[1], count })) });
    }
    if (m === 'POST' && rest[0] === 'propose') {
      const desc = String(body(route).description ?? '').trim();
      if (!desc) return fail(route, 400, 'description_required', 'Describe the new skill first.');
      const want = new Set(kebab(desc).split('-').filter((w) => w.length > 2 && !STOP.has(w)));
      const groups = new Map<string, Set<string>>();
      for (const s of skills.values()) {
        if (s.status === 'archived') continue;
        const k = `${s.domain}/${s.group}`;
        const c = groups.get(k) ?? new Set(kebab(`${s.domain} ${s.group}`).split('-'));
        for (const w of kebab(`${s.slug} ${s.name} ${s.description}`).split('-')) c.add(w);
        groups.set(k, c);
      }
      const ranked = [...groups.entries()].map(([k, c]) => ({ k, n: [...want].filter((w) => c.has(w)).length })).sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1));
      const out: string[] = [];
      if (!ranked.length || ranked[0].n === 0) out.push('General/Uncategorised');
      for (const r of ranked) if (out.length < 3 && !out.includes(r.k)) out.push(r.k);
      const name = deriveName(desc);
      const place = (k: string) => ({ domain: k.split('/')[0], group: k.split('/')[1], path: `${k}/${name}` });
      let suggestion: string | undefined;
      if (skills.has(name)) for (let n = 2; n < 100 && !suggestion; n++) if (!skills.has(`${name}-${n}`)) suggestion = `${name}-${n}`;
      return json(route, { proposed: place(out[0]), alternates: out.slice(1).map(place), name, collision: skills.has(name), ...(suggestion ? { suggestion } : {}) });
    }
    if (m === 'POST' && rest[0] === 'import' && rest.length === 1) return importDryRun(route);
    if (m === 'POST' && rest[0] === 'import' && rest[2] === 'commit') return importCommit(route, rest[1]);
    if (m === 'POST' && rest.length === 0) {
      const b = body(route);
      const slug = kebab(String(b.name ?? ''));
      if (!slug) return fail(route, 400, 'invalid_name', 'Give the skill a name with letters or numbers.');
      if (!String(b.description ?? '').trim()) return fail(route, 400, 'description_required', 'Describe what the skill does.');
      if (!String(b.domain ?? '').trim() || !String(b.group ?? '').trim()) return fail(route, 400, 'placement_required', 'Choose a Domain and a Group for the skill.');
      if (skills.has(slug)) return fail(route, 409, 'skill_exists', `a skill named "${slug}" already exists`);
      const desc = String(b.description).trim();
      const s = addSkill({ slug, description: desc, group: `${String(b.domain).trim()}/${String(b.group).trim()}`, status: 'draft', body: draftDoc(slug, desc) }, 'builder');
      return json(route, full(s), 201);
    }
    const s = rest[0] ? skills.get(rest[0]) : undefined;
    if (!s) return fail(route, 404, 'not_found', 'Not found.');
    if (m === 'GET' && rest.length === 1) return json(route, full(s));
    if (m === 'GET' && rest[1] === 'files' && rest[2] === 'content') {
      const f = cur(s).files.find((x) => x.path === url.searchParams.get('path'));
      return f ? json(route, { path: f.path, content: f.content }) : fail(route, 404, 'not_found', 'Not found.');
    }
    if (m === 'GET' && rest[1] === 'files') return json(route, { files: full(s).files });
    if (m === 'GET' && rest[1] === 'versions' && rest.length === 2) {
      return json(route, { items: [...s.versions].reverse().map((v) => ({ sha: v.sha, created_at: v.created_at, created_by: 'user-e2e', files: v.files.map((f) => ({ path: f.path, size: f.content.length, sha256: hex(f.content) })) })) });
    }
    if (m === 'GET' && rest[1] === 'versions') {
      const v = s.versions.find((x) => x.sha.startsWith(rest[2]));
      return v ? json(route, { sha: v.sha, body: v.body, frontmatter: {}, files: v.files.map((f) => ({ path: f.path, size: f.content.length, sha256: hex(f.content) })), created_at: v.created_at, created_by: 'user-e2e' }) : fail(route, 404, 'not_found', 'Not found.');
    }
    if (m === 'GET' && rest[1] === 'runs') {
      return json(route, { items: [], next_cursor: null, stats: { d7: Math.min(s.runs, 3), d30: s.runs, total: s.runs, last_at: s.runs ? NOW : null, daily: Array.from({ length: 30 }, (_, i) => (i === 29 ? s.runs : 0)) } });
    }
    if (m === 'PATCH' && rest.length === 1) {
      const b = body(route);
      if (typeof b.status === 'string') s.status = b.status;
      if (typeof b.description === 'string') s.description = b.description;
      return json(route, full(s));
    }
    if (m === 'PUT' && rest[1] === 'body') {
      const ifMatch = (req.headers()['if-match'] ?? '').replace(/"/g, '');
      if (!ifMatch) return fail(route, 400, 'if_match_required', 'Send If-Match with the version you edited.');
      if (ifMatch !== cur(s).sha) return fail(route, 409, 'stale_version', 'Someone saved a newer version; reload to see it.');
      const doc = String(body(route).body ?? '');
      const fm = frontmatter(doc);
      if (!fm || !fm.name || !fm.description) return fail(route, 400, 'invalid_frontmatter', 'Frontmatter name and description are required.');
      if (kebab(fm.name) !== s.slug) return fail(route, 400, 'invalid_frontmatter', `The frontmatter name must stay ${s.slug} (a skill's slug can't change; a rename is a new skill).`);
      const files = [{ path: 'SKILL.md', content: doc }, ...cur(s).files.filter((f) => f.path !== 'SKILL.md')];
      const sha = shaOf(files);
      if (sha !== cur(s).sha) s.versions.push({ sha, body: doc, files, created_at: NOW });
      s.description = fm.description;
      return json(route, full(s));
    }
    if (m === 'POST' && rest[1] === 'agents') {
      const b = body(route);
      const agent = String(b.agent_id ?? '');
      if (!agents.some((a) => a.id === agent)) return fail(route, 404, 'not_found', 'Not found.');
      if (links.some((l) => l.agent === agent && l.slug === s.slug)) return fail(route, 409, 'already_linked', `${agentName(agent)} already uses ${s.slug}.`);
      links.push({ agent, slug: s.slug, pinned: typeof b.pinned_sha === 'string' ? b.pinned_sha : null });
      return json(route, { agent_id: agent, skill: s.slug, pinned_sha: null }, 201);
    }
    if (m === 'DELETE' && rest[1] === 'agents') {
      const i = links.findIndex((l) => l.agent === rest[2] && l.slug === s.slug);
      if (i >= 0) links.splice(i, 1);
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': req.headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true' } });
    }
    if (m === 'POST' && rest[1] === 'deps') {
      const on = kebab(String(body(route).builds_on ?? ''));
      if (!skills.has(on)) return fail(route, 400, 'unknown_skill', `There is no skill "${on}" to build on.`);
      if (on === s.slug) return fail(route, 400, 'self_dependency', "A skill can't build on itself.");
      const p = path(on, s.slug);
      if (p) {
        const names = [s.slug, ...p].join(' → ');
        return fail(route, 409, 'dependency_cycle', `That would make a cycle: ${names}.`, { cycle: names });
      }
      if (deps.some((d) => d.skill === s.slug && d.on === on)) return fail(route, 409, 'dependency_exists', `${s.slug} already builds on ${on}.`);
      deps.push({ skill: s.slug, on, source: 'manual' });
      return json(route, { skill: s.slug, builds_on: on, source: 'manual' }, 201);
    }
    if (m === 'DELETE' && rest[1] === 'deps') {
      const i = deps.findIndex((d) => d.skill === s.slug && d.on === rest[2]);
      if (i >= 0) deps.splice(i, 1);
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': req.headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true' } });
    }
    if (m === 'POST' && rest[1] === 'reindex') {
      if (oe !== 'live') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.');
      return json(route, { state: 'pending' }, 202);
    }
    api.unmocked.push(`${m} ${url.pathname}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  };

  // ---- import: the dry run and the commit (§6.7) ----

  function multipart(buf: Buffer, contentType: string): { name: string; data: string }[] {
    const b = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
    if (!b) return [];
    const boundary = `--${b[1] ?? b[2]}`;
    const text = buf.toString('utf8');
    return text
      .split(boundary)
      .slice(1, -1)
      .map((part) => {
        const [head, ...bodyParts] = part.replace(/^\r\n/, '').split('\r\n\r\n');
        const name = /name="([^"]+)"/.exec(head)?.[1] ?? '';
        return { name, data: bodyParts.join('\r\n\r\n').replace(/\r\n$/, '') };
      });
  }

  async function importDryRun(route: Route) {
    const req = route.request();
    const parts = multipart(req.postDataBuffer() ?? Buffer.from(''), req.headers()['content-type'] ?? '');
    const datas = parts.filter((p) => p.name === 'files').map((p) => p.data);
    const paths = parts.filter((p) => p.name === 'paths').map((p) => p.data);
    if (!datas.length) return fail(route, 400, 'nothing_to_import', 'No SKILL.md was found in that folder.');
    const read = (p: string, d: string) => (!d && o.importRoot && existsSync(join(o.importRoot, p)) ? readFileSync(join(o.importRoot, p), 'utf8') : d);
    const files = paths.map((p, i) => ({ path: p, content: read(p, datas[i] ?? '') })).filter((f) => !/(^|\/)(\.git|node_modules)(\/|$)|\.DS_Store$/.test(f.path));
    const dirs = [...new Set(files.filter((f) => f.path.split('/').pop() === 'SKILL.md').map((f) => f.path.split('/').slice(0, -1).join('/')))].sort();
    if (!dirs.length) return fail(route, 400, 'nothing_to_import', 'No SKILL.md was found in that folder.');
    const owner = (p: string) => dirs.filter((d) => p.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0];
    const stored = new Map<string, File[]>();
    const rows: Json[] = [];
    const inSet = new Map<string, string[]>();
    for (const d of dirs) {
      const own = files.filter((f) => owner(f.path) === d).map((f) => ({ path: f.path.slice(d.length + 1), content: f.content }));
      const slug = kebab(d.split('/').pop() ?? '');
      const skillMd = own.find((f) => f.path === 'SKILL.md')!;
      const fm = frontmatter(skillMd.content);
      const groupFile = own.find((f) => f.path === 'GROUP')?.content.trim();
      const group = groupFile || fm?.group || 'General/Uncategorised';
      const row: Json = { slug, name: fm?.name ?? '', group, dir: d, result: '', reason: null, files: own.length, size: own.reduce((a, f) => a + f.content.length, 0), sha: '', builds_on: [], warnings: [] };
      if (!fm) Object.assign(row, { result: 'invalid', reason: 'SKILL.md needs YAML frontmatter between a first line --- and a closing ---' });
      else if (!fm.name) Object.assign(row, { result: 'invalid', reason: 'frontmatter name is required' });
      else if (!fm.description) Object.assign(row, { result: 'invalid', reason: 'frontmatter description is required' });
      else {
        const sha = shaOf(own);
        const existing = skills.get(slug);
        row.sha = sha;
        row.result = !existing ? 'new' : existing.status === 'archived' ? 'skipped' : cur(existing).sha === sha ? 'unchanged' : 'update';
        inSet.set(slug, fm.builds_on);
        stored.set(slug, own);
      }
      rows.push(row);
    }
    // builds_on across the set: drop an edge that would close a cycle.
    const g = new Map<string, string[]>();
    const reach = (a: string, b: string): string[] | null => {
      const prev = new Map<string, string>();
      const q = [a];
      const seen = new Set([a]);
      while (q.length) {
        const n = q.shift()!;
        if (n === b) {
          const out = [b];
          for (let c = b; c !== a; c = prev.get(c)!) out.unshift(prev.get(c)!);
          return out;
        }
        for (const x of g.get(n) ?? []) {
          if (seen.has(x)) continue;
          seen.add(x);
          prev.set(x, n);
          q.push(x);
        }
      }
      return null;
    };
    for (const row of rows) {
      const slug = row.slug as string;
      if (!inSet.has(slug)) continue;
      const keep: string[] = [];
      for (const b of inSet.get(slug)!) {
        if (!inSet.has(b) && !skills.has(b)) {
          (row.warnings as string[]).push(`builds_on names ${b}, which isn't in this folder or the registry`);
          continue;
        }
        const p = reach(b, slug);
        if (p) {
          (row.warnings as string[]).push(`dropped builds_on ${b}: it would close the cycle ${[slug, ...p].join(' → ')}`);
          continue;
        }
        g.set(slug, [...(g.get(slug) ?? []), b]);
        keep.push(b);
      }
      row.builds_on = keep;
    }
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.result as string] = (counts[r.result as string] ?? 0) + 1;
    const id = `00000000-0000-4000-9000-${String(imports.size + 1).padStart(12, '0')}`;
    imports.set(id, { rows, stored, expires: Date.now() + 3600_000 });
    return json(route, { import_id: id, report: { skills: rows, counts, total_files: files.length, total_size: files.reduce((a, f) => a + f.content.length, 0), ignored_files: paths.length - files.length, limits: {} }, expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
  }

  async function importCommit(route: Route, id: string) {
    const im = imports.get(id);
    if (!im) return fail(route, 404, 'not_found', 'Not found.');
    if (im.result) return json(route, im.result);
    if (Date.now() > im.expires) return fail(route, 410, 'import_expired', "This import's report expired after 1 h. Run the import again.");
    const b = body(route);
    const skip = new Set((b.skip as string[] | undefined) ?? []);
    const res = { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: [] as { slug: string; reason: string }[] };
    for (const r of im.rows) {
      const slug = r.slug as string;
      if (r.result === 'invalid') res.failed.push({ slug, reason: String(r.reason) });
      else if (r.result === 'unchanged') res.unchanged++;
      else if (r.result === 'skipped' || skip.has(slug) || (r.result === 'update' && !b.update_changed)) res.skipped++;
      else {
        const files = im.stored.get(slug)!;
        const md = files.find((f) => f.path === 'SKILL.md')!.content;
        const fm = frontmatter(md)!;
        if (r.result === 'new') {
          addSkill({ slug, name: fm.name, description: fm.description, group: String(r.group), body: md, files: Object.fromEntries(files.filter((f) => f.path !== 'SKILL.md' && f.path !== 'GROUP').map((f) => [f.path, f.content])) }, 'import');
          res.created++;
        } else {
          const s = skills.get(slug)!;
          s.versions.push({ sha: shaOf(files), body: md, files, created_at: NOW });
          s.description = fm.description ?? s.description;
          res.updated++;
        }
        for (const on of r.builds_on as string[]) deps.push({ skill: slug, on, source: 'frontmatter' });
      }
    }
    im.result = res;
    return json(route, res);
  }

  await page.route(`${API_URL}${P}`, handle);
  await page.route(`${API_URL}${P}/**`, handle);
  await page.route(`${API_URL}${P}?**`, handle);
  void nid;
}
