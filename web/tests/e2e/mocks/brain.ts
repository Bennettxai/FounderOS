import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';
import type { GraphNode, GraphPayload } from '../../../src/graph/types';

/**
 * The e2e stand-in for M07's routes (docs/founderos/openapi/brain.yaml): the
 * knowledge graph, the OE state, stats, nodes and files, search and read, the
 * ingest log, and Ask with its SSE stream. It mirrors the Go service:
 * - the state follows the optimalengine connection (live when it's live, or
 *   when the oe fake is on; else none) unless a test sets `state`;
 * - none and down draw the org rings only; snapshot keeps the core;
 * - search and Ask refuse with the honest error unless the brain is live;
 * - a private address is refused with url_refused; a file is indexed on the
 *   ingest log's next read.
 *
 * mock-api.ts calls brainMock after its own route, so these routes win.
 */
export type BrainMockOptions = {
  state?: 'live' | 'snapshot' | 'down' | 'none';
  keywordOnly?: boolean;
  /** The graph; default the 230-node fixture (web/tests/fixtures/graph). */
  graph?: GraphPayload;
  /** Every stats read fails (each count null). */
  statsFail?: boolean;
  /** Ask's retrieval finds nothing (the empty path: no model call). */
  ragEmpty?: boolean;
  /** No model provider: Ask is Not set up; search still works. */
  noModel?: boolean;
  /** ms before the graph answers (loading state). */
  graphDelayMs?: number;
  /** The graph route fails with 500. */
  graphError?: boolean;
  /** ms before a search answers (to see a request cancelled in flight). */
  searchDelayMs?: number;
  /** view=brain (W06): default the 530-node rest set (web/tests/fixtures/graph). */
  brainGraph?: GraphPayload;
  /** view=brain_core: default the 1,000-page dive. */
  brainCore?: GraphPayload;
  /** ms before view=brain answers. */
  brainDelayMs?: number;
  /** The engine /brain/state names (W06-22). Default the fake. */
  engineKind?: 'fake' | 'dev' | 'bundled' | 'external';
  /** /brain/learned answers with no items (an empty brain). */
  learnedEmpty?: boolean;
  /**
   * `brain.learned` events on the workspace stream (W06-41), sent when the
   * test resolves `gate` (the stream stays open until then). Each event bumps
   * view=brain's meta.core.pages_total by its total_new, as the Go refresh would.
   */
  learnedEvents?: { gate: Promise<void>; events: { items: { id: string; department_id: string | null; title: string }[]; total_new: number }[] };
};

export function withBrain(brain: BrainMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, brain } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const NOW = '2026-11-22T10:00:00Z';
const P = '/api/v1/fos/brain';

const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/graph/${name}.json`, import.meta.url)), 'utf8')) as GraphPayload;
/** W06's fixtures (make-brain-fixtures.mjs): the 230 and 530 rest sets and the 1,000-page dive. */
export const BRAIN_230 = fixture('brain-230');
export const BRAIN_530 = fixture('brain-530');
export const BRAIN_1000 = fixture('brain-1000');

export const KNOWLEDGE_230: GraphPayload = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../fixtures/graph/knowledge-230.json', import.meta.url)), 'utf8'),
) as GraphPayload;

type Doc = { uri: string; title: string; abstract: string; content: string; node: string };

/**
 * `/brain/focus/{id}` as the server builds it (W06-19): up to 12 agents (the rest set's first, then
 * the ones it left out, made up here to the department's true `data.agents`), every skill they use,
 * and the department's 60 most-linked pages of the dive; `files_total` is the true count (the graph
 * meta's, as the server reads both from one source).
 */
export function brainFocusExtras(base: GraphPayload, core: GraphPayload, id: string, oe = true, filesTotal?: number | null) {
  const dn = `department:${id}`;
  const dept = base.nodes.find((n) => n.id === dn);
  const shown = base.nodes.filter((n) => n.kind === 'agent' && n.parent_id === dn);
  const total = Math.max(shown.length, Number(dept?.data.agents ?? shown.length));
  const firstSkill = base.edges.find((e) => e.kind === 'uses_skill' && shown.some((a) => a.id === e.source))?.target ?? null;
  const made: GraphNode[] = [];
  const madeEdges: GraphPayload['edges'] = [];
  for (let k = shown.length; k < Math.min(12, total); k++) {
    const aid = `agent:${id}-extra-${k + 1}`;
    const name = `${dept?.label ?? 'Team'} Associate ${k + 1 - shown.length}`;
    made.push({ id: aid, kind: 'agent', label: name, parent_id: dn, ring: 2, status: 'idle', data: { slug: name.toLowerCase().replace(/ /g, '-'), role: 'Associate', tier: 'worker', department_id: id, model: 'claude-opus-5-5' } } as GraphNode);
    madeEdges.push({ source: aid, target: dn, kind: 'member_of' });
    if (firstSkill) madeEdges.push({ source: aid, target: firstSkill, kind: 'uses_skill' });
  }
  const agents = [...shown, ...made].slice(0, 12);
  const ids = new Set(agents.map((a) => a.id));
  const edges = [...base.edges.filter((e) => (e.kind === 'member_of' || e.kind === 'uses_skill') && ids.has(e.source)), ...madeEdges];
  const skillIds = new Set(edges.filter((e) => e.kind === 'uses_skill').map((e) => e.target));
  const pages = core.nodes
    .filter((n) => n.kind === 'knowledge_page' && n.data.department_id === id)
    .sort((a, b) => Number(b.data.degree ?? 0) - Number(a.data.degree ?? 0) || String(b.data.modified_at ?? '').localeCompare(String(a.data.modified_at ?? '')) || a.id.localeCompare(b.id));
  return {
    department_id: id,
    agents,
    skills: base.nodes.filter((n) => skillIds.has(n.id)),
    files: oe ? pages.slice(0, 60) : [],
    files_total: oe ? (filesTotal ?? pages.length) : null,
    edges,
  };
}

/** The org part of a graph (what draws while the brain is down or not set up). */
export function orgOnly(g: GraphPayload): GraphPayload {
  const keep = (n: GraphNode) => n.kind !== 'knowledge_folder' && n.kind !== 'knowledge_page';
  const nodes = g.nodes.filter(keep);
  const ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: g.edges.filter((e) => ids.has(e.source) && ids.has(e.target)), meta: { ...g.meta } };
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.0\.0\.0|\[?::1\]?|\[?f[cd])/i;

export async function brainMock(page: Page, api: MockApi, opts: MockApiOptions & { brain?: BrainMockOptions }, connState: string) {
  const o = opts.brain ?? {};
  const stateNow = (): 'live' | 'snapshot' | 'down' | 'none' => o.state ?? (connState === 'live' || api.state.fakes?.includes('oe') ? 'live' : 'none');
  const base = o.graph ?? KNOWLEDGE_230;
  const brainBase = o.brainGraph ?? BRAIN_530;
  const coreBase = o.brainCore ?? BRAIN_1000;
  // Every page any view draws can be read (the Brain's file cards open them); search and Ask read the knowledge view's.
  const readable = new Map<string, GraphNode>();
  for (const n of [...base.nodes, ...brainBase.nodes, ...coreBase.nodes]) if (n.kind === 'knowledge_page' && !readable.has(String(n.data.uri))) readable.set(String(n.data.uri), n);
  const toDoc = (n: GraphNode): Doc => ({
    uri: String(n.data.uri),
    title: String(n.data.title ?? n.label),
    abstract: String(n.data.abstract ?? ''),
    content: `${String(n.data.title ?? n.label)}. ${String(n.data.abstract ?? '')}. This note covers the growth retainer, onboarding and pricing for the ${String(n.parent_id ?? '').replace('kf:', '')} team.`,
    node: String(n.parent_id ?? '').replace('kf:', ''),
  });
  const allDocs: Doc[] = [...readable.values()].map(toDoc);
  const docs: Doc[] = base.nodes
    .filter((n) => n.kind === 'knowledge_page')
    .map((n) => ({
      uri: String(n.data.uri),
      title: String(n.data.title ?? n.label),
      abstract: String(n.data.abstract ?? ''),
      content: `${String(n.data.title ?? n.label)}. ${String(n.data.abstract ?? '')}. This note covers the growth retainer, onboarding and pricing for the ${String(n.parent_id ?? '').replace('kf:', '')} team.`,
      node: String(n.parent_id ?? '').replace('kf:', ''),
    }));
  const ingests: Record<string, unknown>[] = [];
  const asks: Record<string, unknown>[] = [];
  let seq = 0;
  const stateBody = () => {
    const s = stateNow();
    return {
      state: s,
      age_s: s === 'live' ? 12 : s === 'snapshot' ? 7200 : null,
      captured_at: s === 'live' || s === 'snapshot' ? NOW : null,
      keyword_only: s === 'live' && !!o.keywordOnly,
      degraded: s === 'live' && o.keywordOnly ? ['embedder'] : [],
      warnings: [],
      release: s === 'none' ? null : { version: '0.3.14' },
      error: s === 'down' ? 'OptimalEngine failed: connection refused (127.0.0.1:4200)' : s === 'snapshot' ? 'OptimalEngine failed: connection refused' : null,
      engine: s === 'none' ? null : { kind: o.engineKind ?? 'fake', version: s === 'down' ? null : '0.3.14' },
      probe: { latency_ms_p50: s === 'live' ? 42 : s === 'snapshot' ? 1200 : null, last_at: s === 'none' ? null : NOW },
    };
  };
  const fail = (route: Route, status: number, code: string, message: string, setup?: string) =>
    json(route, { error: { code, message, ref: 'fos_e2e_ref', ...(setup ? { setup } : {}) } }, status);
  /** The honest refusal when the brain isn't live (§5: 503 none, 502 snapshot and down). */
  const refuse = (route: Route): Promise<void> | null => {
    const s = stateNow();
    if (s === 'live') return null;
    if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
    if (s === 'snapshot') return fail(route, 502, 'oe_failed', 'The brain is unreachable; showing a snapshot from 2 h ago.');
    return fail(route, 502, 'oe_failed', 'The brain is down: OptimalEngine failed: connection refused (127.0.0.1:4200)');
  };
  const graphBody = (): GraphPayload => {
    const s = stateNow();
    const g = s === 'live' || s === 'snapshot' ? base : orgOnly(base);
    const st = stateBody();
    const stats = s === 'none' || s === 'down' || o.statsFail ? Object.fromEntries(Object.keys(base.meta.stats).map((k) => [k, null])) : base.meta.stats;
    return { ...g, meta: { ...g.meta, oe: { state: s, age_s: st.age_s, captured_at: st.captured_at, keyword_only: st.keyword_only, degraded: st.degraded, warnings: [], error: st.error }, stats } };
  };
  const hits = (q: string, limit: number) => {
    const needle = q.toLowerCase();
    const found = docs.filter((d) => (d.title + ' ' + d.content).toLowerCase().includes(needle));
    return { found, shown: found.slice(0, limit) };
  };
  const ingest = (kind: string, title: string, extra: Record<string, unknown> = {}, status = 'indexed') => {
    const row = {
      id: `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`,
      kind,
      title,
      source_url: null,
      filename: null,
      mime: null,
      bytes: null,
      oe_node: null,
      oe_signal_id: status === 'indexed' ? `sig_${seq}` : null,
      status,
      error_code: null,
      error_message: null,
      created_by: 'user-e2e',
      created_at: new Date(Date.parse(NOW) + seq * 1000).toISOString(),
      finished_at: status === 'sending' ? null : NOW,
      ...extra,
    };
    ingests.unshift(row);
    return row;
  };

  // ---- W06: view=brain and brain_core, focus, learned, coverage, mapping, the learned events ----
  let bumped = 0;
  const mapping = new Map<string, { mode: 'node' | 'none'; oe_node: string | null }>();
  const metaDepts = () => ((brainBase.meta as unknown as { departments?: { id: string; oe_node: string | null; mapping: string; files_total: number | null; files_shown: number }[] }).departments ?? []);
  const deptNodes = () => brainBase.nodes.filter((n) => n.kind === 'department');
  const uuidOf = (id: string) => id.replace(/^department:/, '');
  const resolved = (id: string) => {
    const m = mapping.get(id);
    if (m?.mode === 'none') return { oe_node: null, source: 'none' as const };
    if (m?.mode === 'node') return { oe_node: m.oe_node, source: 'owner' as const };
    const d = metaDepts().find((x) => x.id === id);
    return { oe_node: d?.oe_node ?? null, source: (d?.oe_node ? 'name' : 'none') as 'name' | 'none' };
  };
  const oeRead = () => stateNow() === 'live' || stateNow() === 'snapshot';
  const brainBody = (): GraphPayload => {
    const st = stateBody();
    const s = stateNow();
    const g = oeRead() ? brainBase : orgOnly(brainBase);
    const meta = g.meta as unknown as Record<string, unknown> & { core?: { pages_total: number | null; pages_in_core: number | null } };
    const core = oeRead() && meta.core ? { ...meta.core, pages_total: meta.core.pages_total === null ? null : meta.core.pages_total + bumped } : { pages_total: null, pages_in_core: null };
    const departments = metaDepts().map((d) => {
      const r = resolved(d.id);
      return { ...d, oe_node: oeRead() ? r.oe_node : null, mapping: r.source, files_total: oeRead() && r.oe_node ? d.files_total : null };
    });
    const stats = s === 'none' || s === 'down' || o.statsFail ? Object.fromEntries(Object.keys(brainBase.meta.stats).map((k) => [k, null])) : brainBase.meta.stats;
    return { ...g, meta: { ...g.meta, oe: { state: s, age_s: st.age_s, captured_at: st.captured_at, keyword_only: st.keyword_only, degraded: st.degraded, warnings: [], error: st.error }, stats, core, departments } as GraphPayload['meta'] };
  };
  const coreBody = (): GraphPayload => {
    const g = oeRead() ? coreBase : { ...coreBase, nodes: [], edges: [] };
    return { ...g, meta: { ...g.meta, pages_total: oeRead() ? (coreBase.meta as unknown as { pages_total: number }).pages_total : null, pages_drawn: oeRead() ? g.nodes.filter((n) => n.kind === 'knowledge_page').length : 0 } as GraphPayload['meta'] };
  };
  const pages = () => brainBase.nodes.filter((n) => n.kind === 'knowledge_page');
  const learnedAll = () => {
    const engine = oeRead() && !o.learnedEmpty
      ? pages().map((n) => ({ id: n.id, title: String(n.data.title ?? n.label), uri: String(n.data.uri ?? ''), department_id: (n.data.department_id as string | null) ?? null, source: 'engine' as const, ingest_id: null, status: 'indexed' as const, error: null, learned_at: String(n.data.modified_at ?? NOW) }))
      : [];
    const mine = ingests.map((r) => ({ id: `ingest:${String(r.id)}`, title: String(r.title), uri: null, department_id: null, source: 'founderos' as const, ingest_id: String(r.id), status: r.status as 'sending' | 'indexed' | 'failed', error: (r.error_message as string | null) ?? null, learned_at: String(r.created_at) }));
    return [...mine, ...engine].sort((a, b) => (a.learned_at < b.learned_at ? 1 : a.learned_at > b.learned_at ? -1 : a.id < b.id ? -1 : 1));
  };

  if (o.learnedEvents) {
    const le = o.learnedEvents;
    await page.route(`${API_URL}/api/v1/fos/events*`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
      await le.gate;
      bumped += le.events.reduce((a, e) => a + e.total_new, 0);
      const body = le.events
        .map((e, i) => {
          const ev = { id: 900 + i, topic: 'brain', type: 'brain.learned', subject_id: null, at: NOW, data: e };
          return `id: ${ev.id}\nevent: brain\ndata: ${JSON.stringify(ev)}\n\n`;
        })
        .join('');
      return route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `retry: 3600000\n\n${body}` }).catch(() => undefined);
    });
  }

  await page.route(`${API_URL}/api/v1/fos/graph*`, async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    const view = url.searchParams.get('view');
    if (view === 'brain' || view === 'brain_core') {
      if (o.brainDelayMs && view === 'brain') await new Promise((r) => setTimeout(r, o.brainDelayMs));
      if (o.graphError) return fail(route, 500, 'internal', 'Something went wrong on our side.');
      return json(route, view === 'brain' ? brainBody() : coreBody());
    }
    if (view !== 'knowledge') return fail(route, 400, 'unknown_view', `There is no graph view "${view}".`);
    if (o.graphDelayMs) await new Promise((r) => setTimeout(r, o.graphDelayMs));
    if (o.graphError) return fail(route, 500, 'internal', 'Something went wrong on our side.');
    return json(route, graphBody());
  });

  await page.route(`${API_URL}${P}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice(P.length);
    const method = req.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    api.calls.push({ method, url, headers: req.headers(), body });
    const s = stateNow();

    if (method === 'GET' && path === '/state') return json(route, stateBody());
    const focusMatch = path.match(/^\/focus\/([^/]+)$/);
    if (method === 'GET' && focusMatch) {
      const id = decodeURIComponent(focusMatch[1]);
      const dn = `department:${id}`;
      if (!deptNodes().some((d) => d.id === dn)) return fail(route, 404, 'not_found', 'No such department.');
      return json(route, brainFocusExtras(brainBase, coreBase, id, oeRead(), metaDepts().find((x) => x.id === id)?.files_total));
    }
    if (method === 'GET' && path === '/learned') {
      if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
      const dept = url.searchParams.get('department_id');
      const limit = Math.min(50, Number(url.searchParams.get('limit') ?? 20));
      const at = Number(url.searchParams.get('cursor') || 0);
      const all = learnedAll().filter((x) => !dept || x.department_id === dept);
      const items = all.slice(at, at + limit);
      return json(route, { items, next_cursor: at + limit < all.length ? String(at + limit) : null });
    }
    if (method === 'GET' && path === '/coverage') {
      const week = Date.parse(NOW) - 7 * 86_400_000;
      const items = deptNodes().map((d) => {
        const id = uuidOf(d.id);
        const r = resolved(id);
        const m = metaDepts().find((x) => x.id === id);
        const deptPages = pages().filter((p) => p.data.department_id === id);
        const skills = brainBase.nodes.filter((n) => n.kind === 'skill' && n.parent_id === d.id);
        const reads = new Map<string, number>();
        for (const e of brainBase.edges) if (e.kind === 'reads' && skills.some((k) => k.id === e.source)) reads.set(e.target.replace(/^kf:/, ''), (reads.get(e.target.replace(/^kf:/, '')) ?? 0) + 3);
        return {
          department_id: id,
          name: d.label,
          oe_node: oeRead() ? r.oe_node : null,
          mapping: r.source,
          files_total: oeRead() && r.oe_node ? (m?.files_total ?? null) : null,
          files_recent_7d: s === 'live' && r.oe_node ? deptPages.filter((p) => Date.parse(String(p.data.modified_at)) >= week).length : null,
          agents: Number(d.data.agents ?? brainBase.nodes.filter((n) => n.kind === 'agent' && n.parent_id === d.id).length),
          skills: skills.length,
          reads: [...reads.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([oe_node, runs_30d]) => ({ oe_node, runs_30d })),
        };
      });
      return json(route, { items });
    }
    if (method === 'GET' && path === '/mapping') {
      const items = deptNodes().map((d) => {
        const id = uuidOf(d.id);
        const m = mapping.get(id);
        const r = resolved(id);
        return { department_id: id, mode: m?.mode ?? 'auto', oe_node: m?.oe_node ?? null, resolved: oeRead() ? r.oe_node : null, source: r.source };
      });
      const nodes = oeRead() ? brainBase.nodes.filter((n) => n.kind === 'knowledge_folder').map((n) => ({ slug: String(n.data.slug), name: n.label })) : [];
      return json(route, { items, nodes });
    }
    const mapMatch = path.match(/^\/mapping\/([^/]+)$/);
    if (mapMatch && (method === 'PUT' || method === 'DELETE')) {
      const id = decodeURIComponent(mapMatch[1]);
      if (method === 'DELETE') {
        mapping.delete(id);
        return route.fulfill({ status: 204, headers: cors(route) });
      }
      const b = (body ?? {}) as { mode?: 'node' | 'none'; oe_node?: string };
      if (b.mode === 'node') {
        const taken = [...mapping.entries()].find(([k, v]) => k !== id && v.oe_node === b.oe_node);
        if (taken) return fail(route, 409, 'node_taken', `${b.oe_node} is mapped to another department already.`);
        mapping.set(id, { mode: 'node', oe_node: b.oe_node ?? null });
      } else mapping.set(id, { mode: 'none', oe_node: null });
      const r = resolved(id);
      return json(route, { department_id: id, mode: mapping.get(id)!.mode, oe_node: mapping.get(id)!.oe_node, resolved: r.oe_node, source: r.source });
    }
    if (method === 'GET' && path === '/stats') {
      if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
      const st = base.meta.stats;
      const nul = s === 'down' || o.statsFail;
      return json(route, { signals: nul ? null : st.signals, contexts: nul ? null : st.contexts, entities: nul ? null : st.entities, edges: nul ? null : st.edges, memories: nul ? null : st.memories, claims_pending: nul ? null : st.claims_pending });
    }
    if (method === 'GET' && path === '/nodes') {
      const r = refuse(route);
      if (r) return r;
      const folders = base.nodes.filter((n) => n.kind === 'knowledge_folder');
      return json(route, {
        items: folders.map((f) => ({ id: f.id, slug: String(f.data.slug ?? f.id.replace('kf:', '')), name: f.label, kind: 'unit', parent_id: f.parent_id ?? null, signal_count: Number(f.data.signal_count ?? 0) })),
      });
    }
    const filesMatch = path.match(/^\/nodes\/([^/]+)\/files$/);
    if (method === 'GET' && filesMatch) {
      const r = refuse(route);
      if (r) return r;
      const slug = decodeURIComponent(filesMatch[1]);
      return json(route, { files: docs.filter((d) => d.node === slug).map((d) => ({ name: d.title, path: d.uri, is_dir: false, size: d.content.length })) });
    }
    if (method === 'GET' && path === '/search') {
      if (o.searchDelayMs) await new Promise((r) => setTimeout(r, o.searchDelayMs));
      const q = (url.searchParams.get('q') ?? '').trim();
      const limit = Number(url.searchParams.get('limit') ?? 8);
      if (!q) return json(route, { query: '', results: [], total: 0, keyword_only: s === 'live' && !!o.keywordOnly, inherited_hidden: 0 });
      const r = refuse(route);
      if (r) return r;
      const h = hits(q, limit);
      return json(route, {
        query: q,
        results: h.shown.map((d, i) => ({ uri: d.uri, title: d.title, l0_abstract: d.abstract, score: Number((0.95 - i * 0.05).toFixed(2)), workspace_id: 'default:fos-e2e', inherited: false })),
        total: h.found.length,
        keyword_only: !!o.keywordOnly,
        inherited_hidden: 0,
      });
    }
    if (method === 'GET' && path === '/read') {
      const r = refuse(route);
      if (r) return r;
      const uri = url.searchParams.get('uri') ?? '';
      const tier = url.searchParams.get('tier') ?? 'full';
      const d = docs.find((x) => x.uri === uri) ?? allDocs.find((x) => x.uri === uri);
      if (!d) return fail(route, 404, 'not_found', 'Not found in the brain.');
      return json(route, { uri, title: d.title, content: tier === 'l0' ? d.abstract : `# ${d.title}\n\n${d.content}`, served_tier: tier === 'l1' ? 'full' : tier, requested_tier: tier, genre: 'note', node: d.node, modified_at: NOW });
    }
    if (method === 'POST' && path === '/asks') {
      const r = refuse(route);
      if (r) return r;
      if (o.noModel) return fail(route, 503, 'not_configured', 'Ask needs a model provider. Search still works.', '/connections#llm');
      const q = String((body as { question?: string } | null)?.question ?? '').trim();
      const id = `00000000-0000-4000-a000-${String(++seq).padStart(12, '0')}`;
      const h = o.ragEmpty ? { shown: [] as Doc[] } : hits(q.split(/\s+/).find((w) => w.length > 3 && hits(w, 1).found.length) ?? q, 3);
      const sources = h.shown.map((d, i) => ({ n: i + 1, uri: d.uri, title: d.title, l0_abstract: d.abstract }));
      const answer = sources.length ? `The brain says the growth retainer is covered in ${sources[0].title} [1]${sources[1] ? ` and ${sources[1].title} [2]` : ''}.` : '';
      asks.unshift({ id, question: q, answer, rag_source: sources.length ? 'chunks' : 'empty', sources, used: { used: sources.length ? (sources[1] ? [1, 2] : [1]) : [], dropped: [] }, model: sources.length ? 'stub' : null, status: sources.length ? 'done' : 'empty', error_code: null, error_message: null, usage_event_id: null, elapsed_ms: 40, created_at: NOW, stream: `${P}/asks/${id}/stream` });
      return json(route, { ask_id: id, stream: `${P}/asks/${id}/stream` }, 201);
    }
    if (method === 'GET' && path === '/asks') return json(route, { items: asks, next_cursor: null });
    const askMatch = path.match(/^\/asks\/([^/]+)(\/stream|\/cancel)?$/);
    if (askMatch) {
      const a = asks.find((x) => x.id === askMatch[1]);
      if (!a) return fail(route, 404, 'not_found', 'Not found.');
      if (method === 'GET' && !askMatch[2]) return json(route, a);
      if (method === 'POST' && askMatch[2] === '/cancel') return fail(route, 409, 'ask_finished', 'That ask has already finished.');
      if (method === 'GET' && askMatch[2] === '/stream') return stream(route, askEvents(a));
    }
    if (method === 'POST' && path === '/ingest/text') {
      if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
      const b = (body ?? {}) as { title?: string; text?: string };
      if (!b.title?.trim()) return fail(route, 400, 'invalid_title', 'Give it a title of 1 to 300 characters.');
      if (!b.text?.trim()) return fail(route, 400, 'text_required', 'Paste some text to add.');
      if (s === 'down') {
        const row = ingest('text', b.title, { error_code: 'oe_failed', error_message: 'OptimalEngine failed: connection refused (127.0.0.1:4200)' }, 'failed');
        return json(route, { error: { code: 'oe_failed', message: 'OptimalEngine failed: connection refused (127.0.0.1:4200)', detail: { ingest: row }, ref: 'fos_e2e_ref' } }, 502);
      }
      return json(route, ingest('text', b.title, { bytes: b.text.length, mime: 'text/plain' }), 201);
    }
    if (method === 'POST' && path === '/ingest/url') {
      if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
      const raw = String((body as { url?: string } | null)?.url ?? '');
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        return fail(route, 400, 'url_refused', 'That is not a web address.');
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail(route, 400, 'url_refused', 'Only http and https pages can be added.');
      if (PRIVATE_HOST.test(u.hostname)) return fail(route, 400, 'url_refused', 'That address is on a private network; only public web pages can be added.');
      return json(route, ingest('url', u.hostname, { source_url: u.toString(), mime: 'text/html' }), 201);
    }
    if (method === 'POST' && path === '/ingest/file') {
      if (s === 'none') return fail(route, 503, 'not_configured', 'The brain (OptimalEngine) is not set up.', '/connections#optimalengine');
      const raw = req.postDataBuffer()?.toString('latin1') ?? '';
      const names = [...raw.matchAll(/filename="([^"]+)"/g)].map((m) => m[1]);
      for (const n of names) {
        if (!/\.(md|txt|csv|json|html|pdf|mp3|m4a|wav|png|jpe?g|webp)$/i.test(n)) return fail(route, 415, 'unsupported_media_type', `${n} isn't a type the brain takes.`);
      }
      const items = names.map((n) => ingest('file', n.replace(/\.[^.]+$/, ''), { filename: n, mime: n.endsWith('.pdf') ? 'application/pdf' : 'text/plain' }, 'sending'));
      return json(route, { items }, 201);
    }
    if (method === 'GET' && path === '/ingests') {
      const out = ingests.map((r) => ({ ...r }));
      // A file is indexed by the next read of the log (the Go worker's real outcome).
      for (const r of ingests) if (r.status === 'sending') Object.assign(r, { status: 'indexed', oe_signal_id: `sig_${r.id}`, finished_at: NOW });
      return json(route, { items: out, next_cursor: null });
    }
    const retry = path.match(/^\/ingests\/([^/]+)\/retry$/);
    if (method === 'POST' && retry) {
      const r = ingests.find((x) => x.id === retry[1]);
      if (!r) return fail(route, 404, 'not_found', 'Not found.');
      if (r.status !== 'failed') return fail(route, 409, 'not_failed', 'Only a failed ingest can be retried.');
      Object.assign(r, { status: 'sending', error_code: null, error_message: null });
      return json(route, r, 202);
    }
    api.unmocked.push(`${method} ${url.pathname}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  });
}

function askEvents(a: Record<string, unknown>): string {
  const evs: [string, unknown][] = [];
  const sources = a.sources as { n: number }[];
  evs.push(['retrieval', { stage: 'intent', data: { intent_type: 'lookup' } }]);
  evs.push(['retrieval', { stage: 'chunks', data: [] }]);
  evs.push(['retrieval', { stage: 'composing', data: {} }]);
  if (a.status === 'empty') {
    evs.push(['empty', { message: 'Nothing in the brain matches that yet.' }]);
  } else {
    evs.push(['sources', { sources }]);
    for (const w of String(a.answer).split(/(?<= )/)) evs.push(['token', { text: w }]);
    evs.push(['citations', a.used]);
    evs.push(['done', { ask_id: a.id, elapsed_ms: 40, rag_source: 'chunks', usage: { tokens_in: 120, tokens_out: 24, cost_cents: null } }]);
  }
  return evs.map(([e, d], i) => `id: ${i + 1}\nevent: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
}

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

function json(route: Route, body: unknown, status = 200) {
  // The page may have aborted the request meanwhile (a cancelled type-ahead).
  return route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
}

function stream(route: Route, events: string) {
  return route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `retry: 3600000\n\n${events}` });
}

/**
 * W11-22: the Brain's `empty` fixture (zero rows, sources live). The org part
 * stays (departments and agents are other modules' rows, and the eight seats
 * are the page's structure); the engine holds no pages: no knowledge in the
 * rest set, the dive or the knowledge view, nothing learned, no files, every
 * count 0, and Ask finds nothing.
 */
const ZERO_STATS = { signals: 0, contexts: 0, entities: 0, edges: 0, memories: 0, claims_pending: 0 };
const emptied = (g: GraphPayload, meta: Record<string, unknown> = {}): GraphPayload => {
  const o = orgOnly(g);
  const counts = { ...((o.meta as unknown as { counts?: Record<string, number> }).counts ?? {}), knowledge_folder: 0, knowledge_page: 0 };
  return { ...o, meta: { ...o.meta, stats: ZERO_STATS, counts, ...meta } as GraphPayload['meta'] };
};
export const BRAIN_EMPTY: BrainMockOptions = {
  brainGraph: emptied(BRAIN_530, {
    core: { pages_total: 0, pages_in_core: 0, dots_at_rest: 0 },
    departments: ((BRAIN_530.meta as unknown as { departments: Record<string, unknown>[] }).departments ?? []).map((d) => ({ ...d, files_total: 0, files_shown: 0 })),
  }),
  brainCore: { nodes: [], edges: [], meta: { ...BRAIN_1000.meta, stats: ZERO_STATS, counts: { knowledge_folder: 0, knowledge_page: 0 }, pages_total: 0, pages_drawn: 0 } as GraphPayload['meta'] },
  graph: emptied(KNOWLEDGE_230),
  learnedEmpty: true,
  ragEmpty: true,
};

/** W16 layout states for the brain parity record (records/brain.src.json). */
export const layoutStates = {
  ready: { api: withBrain({}, { connections: 'live' }) },
  not_set_up: { api: withBrain({ state: 'none' }) },
};
