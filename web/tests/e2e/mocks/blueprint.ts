import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';
import { blueprint130, buildBlueprint, type BlueprintFixture } from '../blueprint-data';
import type { LayoutState } from '../layout/harness/states';

/**
 * The e2e stand-in for M09 (docs/founderos/openapi/blueprint.yaml) and
 * GET /graph?view=blueprint: the compiled payload (blueprint-data.ts,
 * shaped like the Go compile), node detail computed from it like the Go
 * index (path, relations by edge kind, scope text, owning page, problems),
 * a deterministic Ask (503 not_configured without a model key), per-user
 * prefs and ask history. Other graph views fall back to the earlier mocks.
 */
export type BlueprintMockOptions = {
  graph?: BlueprintFixture;
  /** The compile fails with this error (500). */
  graphError?: string;
  graphDelayMs?: number;
  /** ms before an ask answers. */
  askDelayMs?: number;
  /** The ask answers 409 budget_exceeded. */
  budgetExceeded?: boolean;
};

export function withBlueprint(blueprint: BlueprintMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, blueprint } as MockApiOptions;
}

/**
 * W16 record states for `blueprint` (W08-02, W08-26): the GladOS capture's
 * counts at the Overview level, with no model key (the honest Ask state).
 */
export const layoutStates: Record<string, LayoutState> = {
  ready: { api: withBlueprint({ graph: blueprint130() }) as LayoutState['api'], path: '/blueprint?level=1' },
  everything: { api: withBlueprint({ graph: blueprint130() }) as LayoutState['api'], path: '/blueprint?level=3' },
};

/** W11-22: the Blueprint's `empty` fixture: a fresh install (the workspace, this install and its database; no agents, skills, people or computers). */
export const BLUEPRINT_EMPTY: BlueprintMockOptions = { graph: buildBlueprint({ fresh: true }) };

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/blueprint';
const NOW = '2026-11-23T09:00:00Z';

const KIND: Record<string, string> = { core: 'Workspace', department: 'Department', agent: 'Agent', person: 'Person', skill: 'Skill', connector: 'Connector', model: 'Model', computer: 'Machine', store: 'Store', daemon: 'Daemon' };
const status = (kind: string, s: string) =>
  s === 'live' ? 'Live' : s === 'configured' ? (kind === 'connector' ? 'Key saved' : kind === 'skill' ? 'Draft' : 'Configured') : s === 'error' ? 'Error' : s === 'not_set_up' ? 'Not set up' : s === 'off' ? 'Off' : s;

type G = BlueprintFixture;

function index(g: G) {
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const groups = new Map(g.meta.groups.map((x) => [x.id, x]));
  const containers = new Map(g.meta.containers.map((c) => [c.id, c]));
  const heads = new Map<string, string>();
  for (const x of g.meta.groups) if (x.node_id) heads.set(x.node_id, x.id);
  const core = g.nodes.find((n) => n.kind === 'core')?.id ?? null;
  const path = (id: string) => {
    const up: { id: string; label: string; kind: string }[] = [];
    let gid = '';
    let cid = '';
    const n = nodes.get(id);
    if (n) {
      up.push({ id, label: n.label, kind: n.kind });
      gid = String(n.data.group_id ?? '');
      cid = String(n.data.container_id ?? '') || (heads.get(id) && !gid ? groups.get(heads.get(id)!)!.container_id : '');
    } else if (groups.has(id)) {
      const x = groups.get(id)!;
      up.push({ id, label: x.label, kind: 'group' });
      gid = x.parent_id ?? '';
      cid = x.container_id;
    } else if (containers.has(id)) cid = id;
    for (let i = 0; gid && i < 16; i++) {
      const x = groups.get(gid);
      if (!x) break;
      up.push({ id: x.id, label: x.label, kind: 'group' });
      cid = x.container_id;
      gid = x.parent_id ?? '';
    }
    const c = containers.get(cid);
    if (c && c.kind !== 'workspace' && c.node_id !== id) {
      const cn = c.node_id ? nodes.get(c.node_id) : undefined;
      up.push(cn ? { id: cn.id, label: cn.label, kind: cn.kind } : { id: c.id, label: c.label, kind: 'container' });
    }
    if (core && id !== core) up.push({ id: core, label: nodes.get(core)!.label, kind: 'core' });
    return up.reverse();
  };
  const things = (gid: string): string[] => {
    const x = groups.get(gid);
    if (!x) return [];
    const out = [...x.members];
    for (const c of g.meta.groups) if (c.parent_id === gid) out.push(...(c.node_id ? [c.node_id] : []), ...things(c.id));
    return out;
  };
  const detail = (id: string) => {
    const p = path(id);
    const n = nodes.get(id);
    const relations: Record<string, { dir: string; other_id: string; label: string; kind: string; status: string }[]> = {};
    const lines: string[] = [];
    if (n) {
      for (const e of g.edges) {
        const out = e.source === id;
        if (!out && e.target !== id) continue;
        const o = nodes.get(out ? e.target : e.source);
        if (!o) continue;
        (relations[e.kind] ??= []).push({ dir: out ? 'out' : 'in', other_id: o.id, label: o.label, kind: o.kind, status: o.status });
        lines.push(`${out ? '→' : '←'} ${e.kind.replaceAll('_', ' ')}: ${o.label} (${KIND[o.kind]}, ${status(o.kind, o.status)})`);
      }
    }
    const inside = (n ? (heads.get(id) ? things(heads.get(id)!) : []) : groups.has(id) ? things(id) : []).map((m) => nodes.get(m)).filter((x): x is NonNullable<typeof x> => !!x);
    const label = n?.label ?? groups.get(id)?.label ?? containers.get(id)?.label ?? id;
    const kind = n?.kind ?? (groups.has(id) ? 'group' : 'container');
    const facts = (n?.data.facts ?? {}) as Record<string, string>;
    const text = [
      `Scope: ${label}`,
      `Path: ${p.map((s) => s.label).join(' > ')}`,
      n ? `Item: ${label}, ${KIND[n.kind]}, ${status(n.kind, n.status)}. What: ${String(n.data.sub ?? '')}` : `Item: ${label}, Group.`,
      ...(inside.length ? [`Inside (${inside.length}):`, ...inside.map((t) => `- ${t.label} (${KIND[t.kind]}, ${status(t.kind, t.status)})`)] : []),
      ...(lines.length ? [`Relations (${lines.length}):`, ...lines] : []),
    ].join('\n');
    return {
      node: { id, name: label, kind, status: n?.status ?? null, status_reason: n ? String(n.data.status_reason ?? '') : null, what: n ? String(n.data.sub ?? '') : `A group of ${inside.length} things.`, facts },
      path: p,
      relations,
      scope_text: text,
      href: (n?.data.href as string | null) ?? null,
      problems: (g.meta.problems ?? []).filter((x) => x.node_id === id || x.edge?.source === id || x.edge?.target === id),
      inside: inside.map((t) => ({ id: t.id, name: t.label, kind: t.kind, status: t.status })),
      source: n ? String(n.data.source ?? '') : null,
    };
  };
  return { nodes, groups, containers, detail };
}

export async function blueprintMock(page: Page, api: MockApi, opts: MockApiOptions & { blueprint?: BlueprintMockOptions }, llmConn: string) {
  const o = opts.blueprint ?? {};
  const graph = o.graph ?? buildBlueprint();
  const x = index(graph);
  let prefs = { level: 2, hidden_kinds: [] as string[], inspector_open: true, updated_at: NOW };
  const asks: { id: string; question: string; scope_id: string | null; scope_label: string; answer: string; model: string; created_at: string }[] = [];
  const json = (route: Route, body: unknown, statusCode = 200) =>
    route.fulfill({
      status: statusCode,
      headers: {
        'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
        'access-control-allow-credentials': 'true',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const err = (route: Route, statusCode: number, code: string, message: string, setup?: string) => json(route, { error: { code, message, ref: 'e2e-ref', ...(setup ? { setup } : {}) } }, statusCode);

  await page.route(`${API_URL}/api/v1/fos/graph*`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('view') !== 'blueprint' || route.request().method() !== 'GET') return route.fallback();
    api.calls.push({ method: 'GET', url, headers: route.request().headers(), body: undefined });
    if (o.graphDelayMs) await new Promise((r) => setTimeout(r, o.graphDelayMs));
    if (o.graphError) return err(route, 500, 'invalid_graph', o.graphError);
    return json(route, graph);
  });

  const handle = async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const m = req.method();
    if (m === 'OPTIONS') return route.fallback();
    let body: Record<string, unknown>;
    try {
      body = (req.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    api.calls.push({ method: m, url, headers: req.headers(), body });
    const path = url.pathname.slice(P.length);
    if (m === 'GET' && path === '/summary') {
      const c = graph.meta.counts;
      return json(route, { components: graph.nodes.length - 1, agents: c.agent ?? 0, daemons: c.daemon ?? 0, machines: c.computer ?? 0, problems: (graph.meta.problems ?? []).length, failing: graph.meta.sources.filter((s) => s.state !== 'ok').length, compiled_at: NOW });
    }
    if (m === 'GET' && path.startsWith('/nodes/')) {
      const id = decodeURIComponent(path.slice('/nodes/'.length));
      if (!x.nodes.has(id) && !x.groups.has(id) && !x.containers.has(id)) return err(route, 404, 'not_found', 'Not found.');
      return json(route, x.detail(id));
    }
    if (m === 'POST' && path === '/recompile') return json(route, { recompiling: true }, 202);
    if (m === 'POST' && path === '/ask') {
      const q = String(body.question ?? '').trim();
      if (q.length < 3) return err(route, 400, 'invalid_question', 'Ask a question of 3 to 600 characters.');
      if (llmConn !== 'live' && llmConn !== 'key_saved') return err(route, 503, 'not_configured', 'Ask needs a model key.', '/connections#llm');
      if (o.budgetExceeded) return err(route, 409, 'budget_exceeded', 'This would pass the LLM budget: $0.00 of $0.00 used this month.');
      const sel = typeof body.selected === 'string' ? body.selected : null;
      const scope = sel ? (x.nodes.get(sel)?.label ?? x.groups.get(sel)?.label ?? x.containers.get(sel)?.label) : 'the whole system';
      if (!scope) return err(route, 404, 'not_found', 'Not found.');
      if (o.askDelayMs) await new Promise((r) => setTimeout(r, o.askDelayMs));
      const a = { id: `00000000-0000-4000-9000-${String(asks.length + 1).padStart(12, '0')}`, question: q, scope_id: sel, scope_label: scope, answer: `stub reply: Question about ${scope}: ${q}`, model: 'claude-sonnet-5-5', created_at: NOW };
      asks.unshift(a);
      return json(route, { text: a.answer, scope, model: a.model, ask_id: a.id });
    }
    if (m === 'GET' && path === '/asks') return json(route, { items: asks.slice(0, Number(url.searchParams.get('limit') ?? 50)), next_cursor: null });
    if (m === 'GET' && path === '/prefs') return json(route, prefs);
    if (m === 'PUT' && path === '/prefs') {
      prefs = { ...prefs, ...(body as Partial<typeof prefs>), updated_at: NOW };
      return json(route, prefs);
    }
    api.unmocked.push(`${m} ${url.pathname}`);
    return err(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  };
  await page.route(`${API_URL}${P}/**`, handle);
  await page.route(`${API_URL}${P}?**`, handle);
}
