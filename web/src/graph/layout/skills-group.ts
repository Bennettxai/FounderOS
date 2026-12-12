/**
 * The Skills tree's hierarchy (W07 §5.3): core, seats, groups, leaves, built
 * from a `view=skills` payload in one of three groupings. Pure: no DOM.
 *
 * | Mode | Seats | Groups | Leaves |
 * |---|---|---|---|
 * | domain (default) | domains, from `Domain/Group` | groups | skills, once each |
 * | department | departments by `position`, then Support and Unassigned | agents in the department | skills those agents use, once per department (M08's `skill:<slug>@<sector>`) |
 * | agent | the 16 agents with the most skills, then "Other agents" and "No agent" | domains | the agent's skills |
 *
 * Ids are stable across payloads in one mode, so a refetch can be diffed:
 * `seat:<key>`, `group:<seat key>/<group key>`, and leaves `leaf:<slug>` in
 * domain mode, `leaf:<slug>@<seat key>` otherwise.
 */
import type { GraphNode, GraphPayload } from '../types';

export type GroupBy = 'domain' | 'department' | 'agent';
export type SeatKind = 'domain' | 'department' | 'support' | 'unassigned' | 'agent' | 'other';

export type TreeLeaf = {
  id: string;
  slug: string;
  name: string;
  status: string;
  /** Dependency depth (M08), capped at 2: each level pushes the leaf a ring outward. */
  depth: number;
  /** The payload node this leaf draws (a sector copy). */
  nodeId: string;
  domain: string;
  group: string;
  /** "Needs setup" (outline glyph), when the payload says so. */
  setup: boolean;
};
export type TreeGroup = { id: string; key: string; name: string; leaves: TreeLeaf[]; ref: string | null };
export type TreeSeat = { id: string; key: string; name: string; kind: SeatKind; groups: TreeGroup[]; count: number; ref: string | null; colour: string | null };
export type SkillsHierarchy = {
  by: GroupBy;
  seats: TreeSeat[];
  /** Distinct skills drawn. */
  skills: number;
  /** Leaves drawn (a skill linked in two departments counts twice). */
  leaves: number;
  /** The core caption: "79 skills · 9 domains", "84 links · 6 departments", "120 links · 17 agents". */
  caption: string;
  /** builds_on pairs, leaf id to the leaf id it builds on (same seat, or global in domain mode). */
  deps: [string, string][];
};

/** Agents with seats in agent mode; the rest share "Other agents". */
export const AGENT_SEATS = 16;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const cmp = (a: string, b: string) => a.localeCompare(b, 'en');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Domain/Group" to its two levels; a bare label is its own domain and group. */
export function splitGroup(path: string): [string, string] {
  const i = path.indexOf('/');
  return i === -1 ? [path || 'General', path || 'General'] : [path.slice(0, i) || 'General', path.slice(i + 1) || 'General'];
}

export function domainOf(n: GraphNode): string {
  return str(n.data.domain) || splitGroup(str(n.data.group))[0];
}
export function groupNameOf(n: GraphNode): string {
  return str(n.data.group_name) || splitGroup(str(n.data.group))[1];
}

function leafOf(n: GraphNode, id: string): TreeLeaf {
  const slug = str(n.data.slug) || n.label;
  const d = Number(n.data.depth ?? 0);
  return {
    id,
    slug,
    name: str(n.data.name) || n.label,
    status: n.status,
    depth: Math.min(2, Math.max(0, Number.isFinite(d) ? d : 0)),
    nodeId: n.id,
    domain: domainOf(n),
    group: groupNameOf(n),
    setup: n.data.needs_setup === true,
  };
}

const byLeaf = (a: TreeLeaf, b: TreeLeaf) => a.depth - b.depth || cmp(a.slug, b.slug);
const countOf = (s: { groups: TreeGroup[] }) => s.groups.reduce((t, g) => t + g.leaves.length, 0);
const byCount = <T extends { name: string }>(size: (x: T) => number) => (a: T, b: T) => size(b) - size(a) || cmp(a.name, b.name);

/** The skill nodes of the payload, one per slug (a skill's sector copies merge; depth is the smallest). */
export function uniqueSkills(p: Pick<GraphPayload, 'nodes'>): GraphNode[] {
  const out = new Map<string, GraphNode>();
  for (const n of p.nodes) {
    if (n.kind !== 'skill' || n.status === 'archived') continue;
    const slug = str(n.data.slug) || n.label;
    const cur = out.get(slug);
    if (!cur || Number(n.data.depth ?? 0) < Number(cur.data.depth ?? 0)) out.set(slug, n);
  }
  return [...out.values()];
}

/** Group leaves under named groups, then sort groups and leaves. */
function groupsFrom(seatKey: string, leaves: { leaf: TreeLeaf; group: string; ref?: string | null }[]): TreeGroup[] {
  const m = new Map<string, TreeGroup>();
  for (const { leaf, group, ref } of leaves) {
    let g = m.get(group);
    if (!g) {
      g = { id: `group:${seatKey}/${group}`, key: group, name: group, leaves: [], ref: ref ?? null };
      m.set(group, g);
    }
    g.leaves.push(leaf);
  }
  const out = [...m.values()];
  for (const g of out) g.leaves.sort(byLeaf);
  return out.sort(byCount((g: TreeGroup) => g.leaves.length));
}

function finish(by: GroupBy, seats: TreeSeat[], skills: number, deps: [string, string][], seatWord: [string, string]): SkillsHierarchy {
  const leaves = seats.reduce((t, s) => t + s.count, 0);
  const lead = by === 'domain' ? plural(skills, 'skill', 'skills') : plural(leaves, 'link', 'links');
  return { by, seats, skills, leaves, caption: `${lead} · ${plural(seats.length, seatWord[0], seatWord[1])}`, deps };
}

/** Domain mode: seats are domains sorted by count then name; each skill once. */
function byDomain(p: Pick<GraphPayload, 'nodes'>): SkillsHierarchy {
  const skills = uniqueSkills(p);
  const domains = new Map<string, { leaf: TreeLeaf; group: string }[]>();
  for (const n of skills) {
    const leaf = leafOf(n, `leaf:${str(n.data.slug) || n.label}`);
    const list = domains.get(leaf.domain) ?? [];
    list.push({ leaf, group: leaf.group });
    domains.set(leaf.domain, list);
  }
  const seats: TreeSeat[] = [...domains.entries()].map(([name, list]) => {
    const groups = groupsFrom(name, list);
    return { id: `seat:${name}`, key: name, name, kind: 'domain' as const, groups, count: list.length, ref: null, colour: null };
  });
  seats.sort(byCount((s: TreeSeat) => s.count));
  const bySlug = new Map<string, string>();
  for (const s of seats) for (const g of s.groups) for (const l of g.leaves) bySlug.set(l.slug, l.id);
  const deps: [string, string][] = [];
  for (const n of skills) {
    const from = bySlug.get(str(n.data.slug) || n.label);
    for (const b of strs(n.data.builds_on)) {
      const to = bySlug.get(b);
      if (from && to && from !== to) deps.push([from, to]);
    }
  }
  return finish('domain', seats, skills.length, deps, ['domain', 'domains']);
}

/** Department mode: departments by position, agents as groups, skills deduped per department. */
function byDepartment(p: Pick<GraphPayload, 'nodes' | 'edges'>): SkillsHierarchy {
  const depts = p.nodes
    .filter((n) => n.kind === 'department')
    .sort((a, b) => Number(a.data.position ?? 0) - Number(b.data.position ?? 0) || cmp(a.label, b.label));
  const agents = new Map(p.nodes.filter((n) => n.kind === 'agent').map((n) => [n.id, n]));
  const copies = p.nodes.filter((n) => n.kind === 'skill' && n.status !== 'archived');
  // Agent -> skill copies it uses.
  const uses = new Map<string, string[]>();
  for (const e of p.edges) if (e.kind === 'uses_skill') uses.set(e.source, [...(uses.get(e.source) ?? []), e.target]);
  // Copy -> the copies in its sector that build on it (to follow a reached skill to its group).
  const builtOnBy = new Map<string, string[]>();
  for (const e of p.edges) if (e.kind === 'depends_on') builtOnBy.set(e.target, [...(builtOnBy.get(e.target) ?? []), e.source]);

  type SectorDef = { key: string; name: string; kind: SeatKind; ref: string | null; colour: string | null; agentIds: string[] };
  const sectors: SectorDef[] = depts.map((d) => ({
    key: str(d.data.sector) || str(d.data.department_id) || d.id,
    name: d.label,
    kind: 'department',
    ref: str(d.data.department_id) || null,
    colour: str(d.data.colour_token) || null,
    agentIds: [],
  }));
  const sectorByKey = new Map(sectors.map((s) => [s.key, s]));
  const support: SectorDef = { key: 'support', name: 'Support', kind: 'support', ref: null, colour: null, agentIds: [] };
  for (const a of agents.values()) {
    const s = sectorByKey.get(str(a.data.sector)) ?? support;
    s.agentIds.push(a.id);
  }
  const all = [...sectors, support];
  const seats: TreeSeat[] = [];
  const deps: [string, string][] = [];
  const skillsSeen = new Set<string>();
  for (const s of all) {
    const inSector = copies.filter((c) => str(c.data.sector) === s.key);
    if (!inSector.length) continue;
    const agentRank = s.agentIds
      .map((id) => ({ id, name: agents.get(id)?.label ?? id, n: (uses.get(id) ?? []).length }))
      .sort((a, b) => b.n - a.n || cmp(a.name, b.name));
    const groupOfCopy = new Map<string, { name: string; ref: string }>();
    for (const a of agentRank) for (const c of uses.get(a.id) ?? []) if (!groupOfCopy.has(c)) groupOfCopy.set(c, { name: a.name, ref: a.id });
    // Copies reached only through builds_on take the group of a copy that builds on them.
    const resolve = (c: string, seen = new Set<string>()): { name: string; ref: string } | null => {
      const g = groupOfCopy.get(c);
      if (g) return g;
      seen.add(c);
      for (const up of builtOnBy.get(c) ?? []) {
        if (seen.has(up)) continue;
        const r = resolve(up, seen);
        if (r) return r;
      }
      return null;
    };
    const entries = inSector.map((c) => {
      const leaf = leafOf(c, `leaf:${str(c.data.slug) || c.label}@${s.key}`);
      skillsSeen.add(leaf.slug);
      const g = resolve(c.id) ?? (agentRank[0] ? { name: agentRank[0].name, ref: agentRank[0].id } : { name: 'No agent', ref: '' });
      return { leaf, group: g.name, ref: g.ref || null };
    });
    const groups = groupsFrom(s.key, entries);
    seats.push({ id: `seat:${s.key}`, key: s.key, name: s.name, kind: s.kind, groups, count: entries.length, ref: s.ref, colour: s.colour });
    const leafOfNode = new Map(entries.map((e) => [e.leaf.nodeId, e.leaf.id]));
    for (const e of p.edges) {
      if (e.kind !== 'depends_on') continue;
      const a = leafOfNode.get(e.source);
      const b = leafOfNode.get(e.target);
      if (a && b) deps.push([a, b]);
    }
  }
  // Unassigned: skills no department or support agent reaches.
  const rest = copies.filter((c) => str(c.data.sector) === 'unassigned' || (!str(c.data.sector) && !skillsSeen.has(str(c.data.slug) || c.label)));
  if (rest.length) {
    const entries = rest.map((c) => ({ leaf: leafOf(c, `leaf:${str(c.data.slug) || c.label}@unassigned`), group: 'No agent' }));
    seats.push({ id: 'seat:unassigned', key: 'unassigned', name: 'Unassigned', kind: 'unassigned', groups: groupsFrom('unassigned', entries), count: entries.length, ref: null, colour: null });
  }
  return finish('department', seats, uniqueSkills(p).length, deps, ['department', 'departments']);
}

/** Agent mode: the 16 agents with the most skills, then "Other agents" (deduped), then "No agent". */
function byAgent(p: Pick<GraphPayload, 'nodes' | 'edges'>): SkillsHierarchy {
  const skills = uniqueSkills(p);
  const bySlug = new Map(skills.map((n) => [str(n.data.slug) || n.label, n]));
  const slugOfNode = new Map(p.nodes.filter((n) => n.kind === 'skill').map((n) => [n.id, str(n.data.slug) || n.label]));
  const agentSkills = new Map<string, Set<string>>();
  for (const e of p.edges) {
    if (e.kind !== 'uses_skill') continue;
    const slug = slugOfNode.get(e.target);
    if (!slug || !bySlug.has(slug)) continue;
    const set = agentSkills.get(e.source) ?? new Set<string>();
    set.add(slug);
    agentSkills.set(e.source, set);
  }
  const agents = p.nodes
    .filter((n) => n.kind === 'agent' && (agentSkills.get(n.id)?.size ?? 0) > 0)
    .map((n) => ({ node: n, name: n.label, slugs: [...(agentSkills.get(n.id) ?? [])] }))
    .sort((a, b) => b.slugs.length - a.slugs.length || cmp(a.name, b.name));
  const seated = agents.slice(0, AGENT_SEATS);
  const others = agents.slice(AGENT_SEATS);
  const seats: TreeSeat[] = [];
  const deps: [string, string][] = [];
  const make = (key: string, name: string, kind: SeatKind, ref: string | null, slugs: string[]) => {
    const entries = slugs.map((slug) => {
      const leaf = leafOf(bySlug.get(slug)!, `leaf:${slug}@${key}`);
      return { leaf, group: leaf.domain };
    });
    const groups = groupsFrom(key, entries);
    seats.push({ id: `seat:${key}`, key, name, kind, groups, count: entries.length, ref, colour: null });
    const ids = new Map(entries.map((e) => [e.leaf.slug, e.leaf.id]));
    for (const slug of slugs) for (const b of strs(bySlug.get(slug)!.data.builds_on)) if (ids.has(b) && b !== slug) deps.push([ids.get(slug)!, ids.get(b)!]);
  };
  for (const a of seated) make(a.node.id.replace(/^agent:/, 'agent-'), a.name, 'agent', str(a.node.data.agent_id) || a.node.id, a.slugs);
  if (others.length) make('other-agents', 'Other agents', 'other', null, [...new Set(others.flatMap((a) => a.slugs))]);
  const linked = new Set(agents.flatMap((a) => a.slugs));
  const none = skills.map((n) => str(n.data.slug) || n.label).filter((s) => !linked.has(s));
  if (none.length) make('no-agent', 'No agent', 'unassigned', null, none);
  return finish('agent', seats, skills.length, deps, ['seat', 'seats']);
}

/** The hierarchy of a payload in one grouping. */
export function skillsHierarchy(p: Pick<GraphPayload, 'nodes' | 'edges'>, by: GroupBy = 'domain'): SkillsHierarchy {
  if (by === 'department') return byDepartment(p);
  if (by === 'agent') {
    const h = byAgent(p);
    const agentsSeated = h.seats.filter((s) => s.kind === 'agent').length + (h.seats.some((s) => s.kind === 'other') ? 1 : 0);
    return { ...h, caption: `${plural(h.leaves, 'link', 'links')} · ${plural(agentsSeated, 'agent', 'agents')}` };
  }
  return byDomain(p);
}

/** Every leaf, in tree order. */
export function leavesOf(h: SkillsHierarchy): TreeLeaf[] {
  return h.seats.flatMap((s) => s.groups.flatMap((g) => g.leaves));
}

/** Domain tabs (W07 §6): "All" first, then domains alphabetically, General last. */
export function domainTabs(p: Pick<GraphPayload, 'nodes'>): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const n of uniqueSkills(p)) m.set(domainOf(n), (m.get(domainOf(n)) ?? 0) + 1);
  return [...m.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (a.name === 'General' ? 1 : 0) - (b.name === 'General' ? 1 : 0) || cmp(a.name, b.name));
}

export { countOf as seatCount };
