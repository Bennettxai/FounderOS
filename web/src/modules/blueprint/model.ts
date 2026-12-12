import type { BlueprintGraph, BlueprintGroup, BpEdge, BpNode } from './api';

/**
 * Pure helpers for the Blueprint screen (M09 §3): labels, the legend, the
 * search matcher, the focus set, paths and the suggested questions. The
 * canvas, inspector and Ask bar read these; vitest covers them.
 */
export const KINDS = ['department', 'agent', 'person', 'skill', 'connector', 'model', 'computer', 'store', 'daemon'] as const;
export type BpKind = (typeof KINDS)[number];

export const KIND_LABEL: Record<string, string> = {
  core: 'Workspace',
  department: 'Department',
  agent: 'Agent',
  person: 'Person',
  skill: 'Skill',
  connector: 'Connector',
  model: 'Model',
  computer: 'Machine',
  store: 'Store',
  daemon: 'Daemon',
  group: 'Group',
  container: 'Machine',
};

export const KIND_PLURAL: Record<BpKind, string> = {
  department: 'Departments',
  agent: 'Agents',
  person: 'People',
  skill: 'Skills',
  connector: 'Connectors',
  model: 'Models',
  computer: 'Machines',
  store: 'Stores',
  daemon: 'Daemons',
};

export const STATUSES = ['live', 'configured', 'error', 'not_set_up', 'off'] as const;
export type BpStatus = (typeof STATUSES)[number];

/** §5.1 labels: a connector's configured is Key saved, a skill's is Draft. */
export function statusLabel(kind: string, status: string): string {
  switch (status) {
    case 'live':
      return 'Live';
    case 'configured':
      return kind === 'connector' ? 'Key saved' : kind === 'skill' ? 'Draft' : 'Configured';
    case 'error':
      return 'Error';
    case 'not_set_up':
      return 'Not set up';
    case 'off':
      return 'Off';
  }
  return status;
}

export type Tone = 'ok' | 'accent' | 'err' | 'warn' | 'neutral';
export function statusTone(status: string): Tone {
  return status === 'live' ? 'ok' : status === 'configured' ? 'accent' : status === 'error' ? 'err' : status === 'not_set_up' ? 'warn' : 'neutral';
}

export const str = (d: Record<string, unknown> | undefined, k: string): string => (d && typeof d[k] === 'string' ? (d[k] as string) : '');
export function factsOf(n: BpNode): Record<string, string> {
  const f = n.data?.facts;
  return f && typeof f === 'object' ? (f as Record<string, string>) : {};
}

/** Everything a compiled payload is read through on the screen. */
export type Model = {
  payload: BlueprintGraph;
  nodes: Map<string, BpNode>;
  groups: Map<string, BlueprintGroup>;
  containers: Map<string, BlueprintGraph['meta']['containers'][number]>;
  out: Map<string, BpEdge[]>;
  into: Map<string, BpEdge[]>;
  /** node id -> the group it heads */
  heads: Map<string, string>;
  counts: Record<string, number>;
  problems: NonNullable<BlueprintGraph['meta']['problems']>;
  core: string | null;
};

export type SpineStep = { from: string; to: string[] };

export function buildModel(p: BlueprintGraph): Model {
  const m: Model = {
    payload: p,
    nodes: new Map(p.nodes.map((n) => [n.id, n])),
    groups: new Map((p.meta.groups ?? []).map((g) => [g.id, g])),
    containers: new Map(p.meta.containers.map((c) => [c.id, c])),
    out: new Map(),
    into: new Map(),
    heads: new Map(),
    counts: {},
    problems: p.meta.problems ?? [],
    core: null,
  };
  for (const e of p.edges) {
    (m.out.get(e.source) ?? m.out.set(e.source, []).get(e.source)!).push(e);
    (m.into.get(e.target) ?? m.into.set(e.target, []).get(e.target)!).push(e);
  }
  for (const g of p.meta.groups ?? []) if (g.node_id) m.heads.set(g.node_id, g.id);
  for (const n of p.nodes) {
    m.counts[n.kind] = (m.counts[n.kind] ?? 0) + 1;
    if (n.kind === 'core') m.core = n.id;
  }
  return m;
}

/** Conductor (W08-06): the agent with a pillar edge from the core, drawn as the routing diamond. A glyph rule, not a node kind. */
export function routerOf(m: Model): string | null {
  if (!m.core) return null;
  return (m.out.get(m.core) ?? []).find((e) => e.kind === 'pillar' && m.nodes.get(e.target)?.kind === 'agent')?.target ?? null;
}

/** The operator (W08-07): meta.operator_id when that person is in the graph. */
export function operatorOf(m: Model): string | null {
  const id = m.payload.meta.operator_id;
  return id && m.nodes.has(id) ? id : null;
}

/**
 * The spine (W08-07): meta.spine, top to bottom. An older compile without it
 * gets the same chain from the graph: the operator to the core, the core to
 * Conductor, Conductor (or the core) to each department.
 */
export function spineOf(m: Model): SpineStep[] {
  const given = m.payload.meta.spine;
  if (given) return given.filter((s) => m.nodes.has(s.from)).map((s) => ({ from: s.from, to: s.to.filter((t) => m.nodes.has(t)) })).filter((s) => s.to.length > 0);
  if (!m.core) return [];
  const out: SpineStep[] = [];
  const op = operatorOf(m);
  if (op) out.push({ from: op, to: [m.core] });
  const router = routerOf(m);
  if (router) out.push({ from: m.core, to: [router] });
  const depts = (m.out.get(m.core) ?? []).filter((e) => e.kind === 'pillar' && m.nodes.get(e.target)?.kind === 'department').map((e) => e.target);
  if (depts.length) out.push({ from: router ?? m.core, to: depts });
  return out;
}

/** The spine as drawn: steps whose ends are both drawn (a hidden kind drops its steps; a hidden Conductor joins the core to the departments). */
export function drawnSpine(m: Model, drawn: ReadonlySet<string>): SpineStep[] {
  const steps = spineOf(m);
  const out: SpineStep[] = [];
  for (const s of steps) {
    let from = s.from;
    if (!drawn.has(from)) {
      // Climb to the nearest drawn step above it.
      const up = steps.find((p) => p.to.includes(from));
      if (!up || !drawn.has(up.from)) continue;
      from = up.from;
    }
    const to = s.to.filter((t) => drawn.has(t));
    if (to.length) out.push({ from, to });
  }
  return out;
}

/** The nodes drawn with `hidden` kinds left out (the core is never hidden), and by status when a status filter is on. */
export function visibleNodes(m: Model, hidden: ReadonlySet<string>, statuses: ReadonlySet<string> = new Set()): BpNode[] {
  return m.payload.nodes.filter((n) => n.kind === 'core' || (!hidden.has(n.kind) && (statuses.size === 0 || statuses.has(n.status) || n.kind === 'computer')));
}

/** Groups whose only kinds are hidden leave the layout too. */
export function visibleGroups(m: Model, hidden: ReadonlySet<string>): BlueprintGroup[] {
  return (m.payload.meta.groups ?? []).filter((g) => g.kind_filter.length === 0 || g.kind_filter.some((k) => !hidden.has(k)));
}

/** Edges between two drawn nodes (hiding a kind removes its edges). */
export function visibleEdges(m: Model, drawn: ReadonlySet<string>): BpEdge[] {
  return m.payload.edges.filter((e) => drawn.has(e.source) && drawn.has(e.target));
}

/** Every thing inside a group (and its child groups), heads included. */
export function thingsIn(m: Model, gid: string, depth = 0): string[] {
  const g = m.groups.get(gid);
  if (!g || depth > 8) return [];
  const out = [...g.members];
  for (const c of m.groups.values()) {
    if (c.parent_id === gid) {
      if (c.node_id) out.push(c.node_id);
      out.push(...thingsIn(m, c.id, depth + 1));
    }
  }
  return [...new Set(out)];
}

export const edgeKey = (e: BpEdge) => `${e.source}|${e.kind}|${e.target}`;

/** Focus mode (§3.4): the focused thing (or a group's things) and their direct relations keep full ink; their edges light. */
export function focusSet(m: Model, id: string | null): { nodes: Set<string>; edges: Set<string> } | null {
  if (!id) return null;
  const seeds = m.nodes.has(id) ? [id] : m.groups.has(id) ? thingsIn(m, id) : m.containers.has(id) ? containerThings(m, id) : [];
  if (seeds.length === 0 && !m.nodes.has(id)) return null;
  const nodes = new Set(seeds);
  const edges = new Set<string>();
  for (const s of seeds) {
    for (const e of m.out.get(s) ?? []) {
      nodes.add(e.target);
      edges.add(edgeKey(e));
    }
    for (const e of m.into.get(s) ?? []) {
      nodes.add(e.source);
      edges.add(edgeKey(e));
    }
  }
  return { nodes, edges };
}

function containerThings(m: Model, cid: string): string[] {
  const c = m.containers.get(cid);
  if (!c) return [];
  const out: string[] = c.node_id ? [c.node_id] : [];
  for (const g of c.members) out.push(...thingsIn(m, g));
  return out;
}

/** Search (§3.4): names, sublines and facts, case-insensitive. */
export function matches(n: BpNode, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  if (n.label.toLowerCase().includes(s) || str(n.data, 'sub').toLowerCase().includes(s)) return true;
  return Object.entries(factsOf(n)).some(([k, v]) => `${k} ${v}`.toLowerCase().includes(s));
}

export type Hit = { id: string; label: string; kind: string; status: string; path: string[] };

/** At most 16 hits, exact names first, then prefixes, then the rest, each with its path. */
export function searchHits(m: Model, q: string, drawn?: ReadonlySet<string>, max = 16): Hit[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const rank = (n: BpNode) => {
    const l = n.label.toLowerCase();
    return l === s ? 0 : l.startsWith(s) ? 1 : l.includes(s) ? 2 : 3;
  };
  return m.payload.nodes
    .filter((n) => (!drawn || drawn.has(n.id)) && matches(n, s))
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
    .slice(0, max)
    .map((n) => ({ id: n.id, label: n.label, kind: n.kind, status: n.status, path: pathOf(m, n.id).map((p) => p.label) }));
}

export type Step = { id: string; label: string; kind: string };

/** The chain from the workspace down to id: workspace, container, groups, thing (§3.4 Trace to the top). */
export function pathOf(m: Model, id: string): Step[] {
  const up: Step[] = [];
  let groupId = '';
  let container = '';
  const n = m.nodes.get(id);
  if (n) {
    up.push({ id: n.id, label: n.label, kind: n.kind });
    groupId = str(n.data, 'group_id');
    const head = m.heads.get(id);
    if (head && !groupId) container = m.groups.get(head)?.container_id ?? '';
    container = str(n.data, 'container_id') || container;
  } else if (m.groups.has(id)) {
    const g = m.groups.get(id)!;
    up.push({ id: g.id, label: g.label, kind: 'group' });
    groupId = g.parent_id ?? '';
    container = g.container_id;
  } else if (m.containers.has(id)) {
    container = id;
  }
  for (let i = 0; groupId && i < 16; i++) {
    const g = m.groups.get(groupId);
    if (!g) break;
    up.push({ id: g.id, label: g.label, kind: 'group' });
    container = g.container_id;
    groupId = g.parent_id ?? '';
  }
  const c = m.containers.get(container);
  if (c && c.kind !== 'workspace' && c.node_id !== id) {
    const cn = c.node_id ? m.nodes.get(c.node_id) : undefined;
    up.push(cn ? { id: cn.id, label: cn.label, kind: cn.kind } : { id: c.id, label: c.label, kind: 'container' });
  }
  if (m.core && id !== m.core) up.push({ id: m.core, label: m.nodes.get(m.core)!.label, kind: 'core' });
  return up.reverse();
}

/** The scope kind for suggested questions (§6.5). */
export function scopeKind(m: Model, id: string | null): string {
  if (!id) return 'whole';
  const n = m.nodes.get(id);
  if (n) {
    if (n.kind === 'computer' || n.kind === 'core') return n.kind === 'core' ? 'whole' : 'machine';
    return n.kind;
  }
  if (m.containers.has(id)) return m.containers.get(id)!.kind === 'machine' ? 'machine' : 'group';
  if (m.groups.has(id)) return 'group';
  return 'other';
}

export function scopeName(m: Model, id: string | null): string {
  if (!id) return 'the whole system';
  return m.nodes.get(id)?.label ?? m.groups.get(id)?.label ?? m.containers.get(id)?.label ?? id;
}

const SUGGEST: Record<string, string[]> = {
  whole: ['What is not wired yet?', 'Which agents actually run, and on what?', 'Where does the OS depend on one thing?'],
  agent: ['What does {n} do, and is it wired?', 'Which connectors and models does {n} depend on?', 'Why is {n} marked the way it is?'],
  daemon: ['What breaks if {n} stops?', 'What does {n} read and write?'],
  skill: ['Which agents load {n}?', 'What would improve {n}?'],
  connector: ['Is {n} configured here?', 'Which agents use {n}?', 'What would it take to make {n} live?'],
  model: ['What routes to {n}?', 'Is {n} the only path, or is there a fallback?'],
  store: ['Who reads and writes {n}?'],
  department: ['Which agents in {n} actually run?', 'What is missing in {n}?'],
  machine: ['Summarise what runs on {n}.', 'What is the biggest risk on {n}?'],
  person: ['What does {n} own?', 'Which agents work beside {n}?'],
  group: ['Summarise {n} in three lines.', 'What in {n} is not configured?'],
  other: ['What is {n} and what is it connected to?', 'What is wrong with {n}?'],
};

/** Suggested questions for the selected scope's kind (§6.5). */
export function suggestions(kind: string, name: string): string[] {
  return (SUGGEST[kind] ?? SUGGEST.other).map((q) => q.replaceAll('{n}', name));
}

/** Problems on one node (or an edge touching it). */
export function problemsOn(m: Model, id: string) {
  return m.problems.filter((p) => p.node_id === id || p.edge?.source === id || p.edge?.target === id);
}

/** URL search params (§3.1). */
export type BlueprintSearch = { level?: number; focus?: string; q?: string; hide?: string; inspector?: number };

export function parseHide(hide: string | undefined): Set<string> {
  return new Set((hide ?? '').split(',').filter((k) => (KINDS as readonly string[]).includes(k)));
}
