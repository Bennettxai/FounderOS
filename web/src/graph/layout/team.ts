/**
 * The team map layout (spec/modules/M01-home.md §3.3): pure functions,
 * deterministic, unit-tested in team-layout.test.ts. Used by Home's compact
 * card; M05 may reuse the `full` mode.
 *
 * - `core` at the centre; departments on the first ring in `position`
 *   order, starting at the top (-PI/2) and going clockwise; agents on the
 *   second ring inside their department's arc, leads first. Agents with no
 *   department sit in a last "No department" arc.
 * - Each department's arc is weighted by its agent count (at least 1), and
 *   agents fill SECTOR_FILL of it, evenly spaced, so equal departments are
 *   placed symmetrically.
 * - `person` and `computer` nodes are counted, not drawn (compact); `full`
 *   draws people on a third ring.
 * - Above `maxDrawn` drawn nodes (120 compact), the largest departments'
 *   agents collapse into one chip with a count until the map fits.
 * - When agents would sit closer than MIN_GAP along the ring, they stagger
 *   into up to three rows (ROW_GAP apart, inward), so glyphs never touch.
 */
import type { GraphNode, GraphPayload, Point, Size } from '../types';

export type TeamMode = 'compact' | 'full';

export const COMPACT_MAX_DRAWN = 120;
export const FULL_MAX_DRAWN = 400;
export const SECTOR_FILL = 0.84;
/** Ring radii as fractions of the usable radius. */
export const RING_FRAC = { department: 0.44, agent: 0.86, person: 1 } as const;
export const NODE_R = { core: 14, department: 9, agent: 5.5, chip: 9, person: 4 } as const;
export const NO_DEPARTMENT = 'none';
/** The least centre distance between two agents on one row. */
export const MIN_GAP = 2 * NODE_R.agent + 2;
export const ROW_GAP = 13;
export const MAX_ROWS = 3;

const TAU = Math.PI * 2;
const START = -Math.PI / 2;
const TIER: Record<string, number> = { lead: 0, specialist: 1, worker: 2 };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const polar = (c: Point, r: number, a: number): Point => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });

export type TeamSector = {
  key: string; // department node id, or NO_DEPARTMENT
  label: string;
  start: number;
  end: number;
  centre: number;
  agents: string[]; // agent node ids, in placement order
  collapsed: boolean;
};

export type PlacedKind = 'core' | 'department' | 'agent' | 'chip' | 'person';

export type Placed = {
  id: string;
  kind: PlacedKind;
  label: string;
  status: string;
  x: number;
  y: number;
  r: number;
  angle: number;
  /** The department node id (agents, chips, people), or null. */
  sector: string | null;
  /** A chip's agent count. */
  count?: number;
  /** The node it draws (absent for a chip). */
  node?: GraphNode;
};

export type TeamCounts = { departments: number; agents: number; people: number; computers: number; running: number };

export type TeamLayout = {
  size: Size;
  centre: Point;
  radius: number;
  rings: { department: number; agent: number; person: number };
  sectors: TeamSector[];
  nodes: Placed[];
  edges: { source: string; target: string; kind: string }[];
  counts: TeamCounts;
  /** Drawn nodes, core included. */
  drawn: number;
};

export type TeamLayoutOptions = { mode?: TeamMode; maxDrawn?: number; margin?: number };

/** Counts in the payload: departments, agents, distinct people, computers, running agents. */
export function countTeam(p: GraphPayload): TeamCounts {
  const people = new Set<string>();
  const c: TeamCounts = { departments: 0, agents: 0, people: 0, computers: 0, running: 0 };
  for (const n of p.nodes) {
    if (n.kind === 'department') c.departments++;
    else if (n.kind === 'agent') {
      c.agents++;
      if (n.status === 'running') c.running++;
    } else if (n.kind === 'person') people.add(str(n.data.user_id) || n.id);
    else if (n.kind === 'computer') c.computers++;
  }
  c.people = people.size;
  return c;
}

function agentOrder(a: GraphNode, b: GraphNode): number {
  return (TIER[str(a.data.tier)] ?? 3) - (TIER[str(b.data.tier)] ?? 3) || cmp(a.label, b.label) || cmp(a.id, b.id);
}

/** The departments in position order (label, then id, break ties). */
export function departmentsInOrder(p: GraphPayload): GraphNode[] {
  return p.nodes
    .filter((n) => n.kind === 'department')
    .sort((a, b) => num(a.data.position, 1e9) - num(b.data.position, 1e9) || cmp(a.label, b.label) || cmp(a.id, b.id));
}

export function layoutTeam(p: GraphPayload, size: Size, opts: TeamLayoutOptions = {}): TeamLayout {
  const mode = opts.mode ?? 'compact';
  const maxDrawn = opts.maxDrawn ?? (mode === 'compact' ? COMPACT_MAX_DRAWN : FULL_MAX_DRAWN);
  const margin = opts.margin ?? 34;
  const centre = { x: size.w / 2, y: size.h / 2 };
  const radius = Math.max(40, Math.min(size.w, size.h) / 2 - margin);
  const rings = {
    department: radius * RING_FRAC.department * (mode === 'full' ? 0.8 : 1),
    agent: radius * RING_FRAC.agent * (mode === 'full' ? 0.8 : 1),
    person: radius * RING_FRAC.person,
  };

  const depts = departmentsInOrder(p);
  const deptIds = new Set(depts.map((d) => d.id));
  const byDept = new Map<string, GraphNode[]>();
  for (const n of p.nodes) {
    if (n.kind !== 'agent') continue;
    const k = n.parent_id && deptIds.has(n.parent_id) ? n.parent_id : NO_DEPARTMENT;
    byDept.set(k, [...(byDept.get(k) ?? []), n]);
  }
  for (const list of byDept.values()) list.sort(agentOrder);
  const people = mode === 'full' ? p.nodes.filter((n) => n.kind === 'person' && n.parent_id && deptIds.has(n.parent_id)) : [];

  const keys = [...depts.map((d) => d.id), ...(byDept.has(NO_DEPARTMENT) ? [NO_DEPARTMENT] : [])];
  const label = (k: string) => (k === NO_DEPARTMENT ? 'No department' : (depts.find((d) => d.id === k)?.label ?? k));

  // Collapse the largest departments' agents until the map fits.
  const collapsed = new Set<string>();
  let drawn = 1 + depts.length + [...byDept.values()].reduce((s, l) => s + l.length, 0) + people.length;
  const bySize = [...keys].sort((a, b) => (byDept.get(b)?.length ?? 0) - (byDept.get(a)?.length ?? 0) || cmp(a, b));
  for (const k of bySize) {
    if (drawn <= maxDrawn) break;
    const n = byDept.get(k)?.length ?? 0;
    if (n <= 1) continue;
    collapsed.add(k);
    drawn -= n - 1;
  }

  const weights = keys.map((k) => Math.max(1, collapsed.has(k) ? 1 : (byDept.get(k)?.length ?? 0)));
  const total = weights.reduce((s, w) => s + w, 0) || 1;
  const sectors: TeamSector[] = [];
  let a0 = START;
  keys.forEach((k, i) => {
    const span = (TAU * weights[i]!) / total;
    sectors.push({ key: k, label: label(k), start: a0, end: a0 + span, centre: a0 + span / 2, agents: (byDept.get(k) ?? []).map((n) => n.id), collapsed: collapsed.has(k) });
    a0 += span;
  });

  // Rows: stagger agents inward when the ring is too crowded for one row.
  const drawnAgents = keys.reduce((n, k) => n + (collapsed.has(k) ? 0 : (byDept.get(k)?.length ?? 0)), 0);
  const arcPerAgent = drawnAgents ? (rings.agent * TAU * SECTOR_FILL * (drawnAgents / Math.max(1, weights.reduce((x, y) => x + y, 0)))) / drawnAgents : Infinity;
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.ceil(MIN_GAP / arcPerAgent)));

  const nodes: Placed[] = [];
  const edges: TeamLayout['edges'] = [];
  const core = p.nodes.find((n) => n.kind === 'core');
  nodes.push({ id: core?.id ?? 'core', kind: 'core', label: core?.label ?? 'Team', status: core?.status ?? 'live', ...centre, r: NODE_R.core, angle: 0, sector: null, node: core });

  for (const s of sectors) {
    if (s.key !== NO_DEPARTMENT) {
      const d = depts.find((x) => x.id === s.key)!;
      const pt = polar(centre, rings.department, s.centre);
      nodes.push({ id: d.id, kind: 'department', label: d.label, status: d.status, ...pt, r: NODE_R.department, angle: s.centre, sector: d.id, node: d });
      if (core) edges.push({ source: core.id, target: d.id, kind: 'pillar' });
    }
    const list = byDept.get(s.key) ?? [];
    const span = s.end - s.start;
    if (s.collapsed) {
      const pt = polar(centre, rings.agent, s.centre);
      const running = list.filter((n) => n.status === 'running').length;
      nodes.push({ id: `chip:${s.key}`, kind: 'chip', label: `${list.length} agents`, status: running ? 'running' : 'idle', ...pt, r: NODE_R.chip, angle: s.centre, sector: s.key === NO_DEPARTMENT ? null : s.key, count: list.length });
      if (s.key !== NO_DEPARTMENT) edges.push({ source: `chip:${s.key}`, target: s.key, kind: 'member_of' });
      continue;
    }
    list.forEach((n, i) => {
      const a = list.length === 1 ? s.centre : s.centre - (span * SECTOR_FILL) / 2 + ((span * SECTOR_FILL) * (i + 0.5)) / list.length;
      const pt = polar(centre, rings.agent - (i % rows) * ROW_GAP, a);
      nodes.push({ id: n.id, kind: 'agent', label: n.label, status: n.status, ...pt, r: NODE_R.agent, angle: a, sector: s.key === NO_DEPARTMENT ? null : s.key, node: n });
      if (s.key !== NO_DEPARTMENT) edges.push({ source: n.id, target: s.key, kind: 'member_of' });
    });
    if (mode === 'full' && s.key !== NO_DEPARTMENT) {
      const ps = people.filter((n) => n.parent_id === s.key).sort((x, y) => cmp(x.label, y.label) || cmp(x.id, y.id));
      ps.forEach((n, i) => {
        const a = ps.length === 1 ? s.centre : s.centre - (span * SECTOR_FILL) / 2 + ((span * SECTOR_FILL) * (i + 0.5)) / ps.length;
        const pt = polar(centre, rings.person, a);
        nodes.push({ id: n.id, kind: 'person', label: n.label, status: n.status, ...pt, r: NODE_R.person, angle: a, sector: s.key, node: n });
        edges.push({ source: n.id, target: s.key, kind: 'member_of' });
      });
    }
  }
  return { size, centre, radius, rings, sectors, nodes, edges, counts: countTeam(p), drawn: nodes.length };
}

/** Keyboard order: core, then clockwise from the top by angle, departments before their agents. */
export function focusOrder(l: TeamLayout): string[] {
  const norm = (a: number) => (((a - START) % TAU) + TAU) % TAU;
  const rank: Record<PlacedKind, number> = { core: 0, department: 1, chip: 2, agent: 2, person: 3 };
  return [...l.nodes]
    .sort((a, b) => (a.kind === 'core' ? -1 : b.kind === 'core' ? 1 : norm(a.angle) - norm(b.angle) || rank[a.kind] - rank[b.kind] || cmp(a.id, b.id)))
    .map((n) => n.id);
}
