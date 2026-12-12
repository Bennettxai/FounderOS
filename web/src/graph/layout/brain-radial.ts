/**
 * The Brain's rest layout (spec/v2/workstreams/W06-brain.md §6.1, W06-13).
 * Pure and deterministic: no DOM, no Math.random, the same positions for any
 * input order.
 *
 * Everything is relative to R = 0.42 · min(stageW, stageH) (0.40 · w on a
 * phone), centred in the stage. Seats sit evenly round ring 1 with the first
 * at −π/2; each department's fan uses 84% of its wedge. Rings: support agents
 * on 0.62 · ring 1, seats 0.34R, agents 0.50R (at most 6, then "+N"), skills
 * 0.64R (at most 4 per agent, a shared skill once at its primary owner),
 * files in the canopy band 0.76R to 0.90R (at most 24, most-linked first),
 * labels at 1.04R. The core holds at most 96 dots: the topology folders and
 * the core-placed files.
 *
 * Density comes from caps and paging, never a bigger wedge: when a band can't
 * hold a department's items without two glyphs closer than r₁ + r₂ + 3 px,
 * it adds rows inside the band, then pages the rest (reported in `paged`).
 * Glyphs keep their sizes except where the geometry can't (seats on a small
 * or crowded wheel, constellation dots on a phone).
 *
 * Coordinates: stage pixels, x right, y down, origin top left. Angles are
 * radians in that frame, so −π/2 is 12 o'clock and angles grow clockwise.
 */
import type { GraphEdge, GraphNode, GraphPayload, Point, Size } from '../types';
import { SECTOR_FILL, departmentOf, hash32, isSupportAgent, wrapPi } from './knowledge';

export const R_FRAC = 0.42;
export const R_FRAC_PHONE = 0.4;
/** Below this stage width the phone geometry applies (W06-36). */
export const PHONE_MAX_W = 600;
export const RING_R = {
  core: 0.2,
  seat: 0.34,
  /** Support agents: 0.62 · ring 1. */
  support: 0.62 * 0.34,
  agents: [0.42, 0.57, 0.5],
  skills: [0.57, 0.7, 0.64],
  files: [0.76, 0.9, 0.83],
  labels: 1.04,
} as const;
export const CAPS = { agents: 6, skillsPerAgent: 4, files: 24, coreDots: 96 } as const;
/** Glyph radii in CSS px (the spec's sizes are diameters, except files). */
export const GLYPH = { seat: 22, agent: 4, more: 4, skill: 2.5, support: 3, folder: 3, coreFile: 2.2 } as const;
/** The minimum clear gap between two glyphs. */
export const GAP = 3;
export const LABEL = { h: 26, hPhone: 14, nameChar: 9, nameCharPhone: 8, subChar: 6, margin: 8, pad: 4 } as const;
const TAU = Math.PI * 2;
const START = -Math.PI / 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** The smallest constellation dot radius. */
const CORE_DOT_MIN = 0.8;

export type BrainNodeKind = 'core' | 'seat' | 'agent' | 'more' | 'skill' | 'file' | 'support' | 'folder' | 'core-file';
export type BrainEdgeKind = 'trunk' | 'limb' | 'twig' | 'reads';

export type BrainNode = {
  id: string;
  kind: BrainNodeKind;
  label: string;
  x: number;
  y: number;
  r: number;
  /** Department index (seat order), -1 for the core, its dots and support agents. */
  dept: number;
  /** Polar angle about the centre. */
  angle: number;
  /** The node this one hangs from: seat for agents, primary owner for skills, seat for files, folder for core files. */
  parent: string | null;
  degree: number;
  recent: boolean;
  draft: boolean;
  /** "+N": how many agents it stands for. */
  count: number;
};
export type BrainEdge = { source: string; target: string; kind: BrainEdgeKind };
export type BrainLabel = { deptId: string; name: string; sub: string; angle: number; x: number; y: number; w: number; h: number; visible: boolean };
export type BrainSeat = { id: string; index: number; angle: number; fanHalf: number; colour: string | null; name: string };

export type BrainRadialLayout = {
  size: Size;
  centre: Point;
  R: number;
  phone: boolean;
  seatR: number;
  seats: BrainSeat[];
  nodes: BrainNode[];
  edges: BrainEdge[];
  labels: BrainLabel[];
  /** Items left off the rest view per department (they page, or sit in "+N"). */
  paged: Record<string, { agents: number; skills: number; files: number }>;
  /** Radius of the core constellation disc. */
  coreR: number;
  /** Core dots left off the rest view (beyond 96, or beyond what a small disc holds). */
  coreHidden: number;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const TIER: Record<string, number> = { lead: 0, specialist: 1, worker: 2 };
const slugOf = (n: GraphNode) => str(n.data?.slug) || str(n.data?.name) || n.label;

export function stageR(size: Size): { R: number; phone: boolean } {
  const phone = size.w < PHONE_MAX_W;
  return { R: phone ? R_FRAC_PHONE * size.w : R_FRAC * Math.min(size.w, size.h), phone };
}

/** A file dot's radius from its link degree (§6.1). */
export function fileRadius(degree: number): number {
  return Math.min(4.5, 1.6 + 0.6 * Math.log2(Math.max(0, degree) + 1));
}

/** Seat angles: evenly spaced, the first at −π/2. */
export function seatAngle(i: number, n: number): number {
  return START + (TAU * i) / Math.max(1, n);
}

/** Departments in owner order (data.position, label, id). */
export function departmentsOf(p: Pick<GraphPayload, 'nodes'>): GraphNode[] {
  return p.nodes
    .filter((n) => n.kind === 'department')
    .sort((a, b) => num(a.data?.position) - num(b.data?.position) || cmp(a.label, b.label) || cmp(a.id, b.id));
}

/** A page's department node id, from data.department_id (bare uuid or node id). */
export function pageDepartment(n: GraphNode): string | null {
  const d = str(n.data?.department_id);
  if (!d) return null;
  return d.startsWith('department:') ? d : `department:${d}`;
}

const isRecent = (iso: unknown, now: number) => {
  const t = Date.parse(str(iso));
  return Number.isFinite(t) && now - t <= 7 * 86_400_000 && now - t >= -86_400_000;
};

/** Agents of a department in draw order: tier, then label, then id; the lead first. */
function agentOrder(a: GraphNode, b: GraphNode, leadId: string): number {
  if (a.id === leadId) return -1;
  if (b.id === leadId) return 1;
  return (TIER[str(a.data?.tier)] ?? 3) - (TIER[str(b.data?.tier)] ?? 3) || cmp(a.label, b.label) || cmp(a.id, b.id);
}

type Item = { id: string; r: number };
type Placed = { id: string; radius: number; angle: number };

/**
 * Place items (in angular order) in rows inside a band of the wedge centred
 * on `centre` with half-width `half`. Rows sit `pitch` apart, starting at the
 * nominal radius; within a row, items are spread evenly and every glyph stays
 * inside the wedge. Returns the placements and how many didn't fit.
 */
export function packBand(items: readonly Item[], centre: number, half: number, rMin: number, rMax: number, rNominal: number): { placed: Placed[]; rest: number } {
  if (!items.length) return { placed: [], rest: 0 };
  const rho = Math.max(...items.map((i) => i.r));
  const pitch = 2 * rho + GAP;
  const lo = rMin + rho + GAP / 2;
  const hi = rMax - rho - GAP / 2;
  if (hi < lo - 1e-9) return { placed: [], rest: items.length };
  const nominal = Math.min(hi, Math.max(lo, rNominal));
  // Candidate rows: nominal, then alternately outward and inward.
  const radii: number[] = [nominal];
  for (let k = 1; k < 64; k++) {
    const out = nominal + k * pitch;
    const inn = nominal - k * pitch;
    if (out <= hi + 1e-9) radii.push(out);
    if (inn >= lo - 1e-9) radii.push(inn);
    if (out > hi && inn < lo) break;
  }
  const rows = radii.map((r) => {
    const delta = Math.asin(Math.min(1, (rho + GAP / 2) / r));
    const usable = half - delta;
    if (usable < -1e-9) return { r, usable: 0, cap: 0 };
    const step = 2 * Math.asin(Math.min(1, pitch / (2 * r)));
    return { r, usable: Math.max(0, usable), cap: 1 + Math.floor((2 * Math.max(0, usable)) / step + 1e-9) };
  });
  // The fewest rows (in candidate order) that hold everything.
  let m = 0;
  let room = 0;
  while (m < rows.length && room < items.length) room += rows[m++].cap;
  const use = rows.slice(0, m).filter((r) => r.cap > 0);
  const total = Math.min(items.length, room);
  if (!use.length) return { placed: [], rest: items.length };
  // Deal items round the rows in order, so every row spans the whole fan.
  const counts = use.map(() => 0);
  const assign: number[] = [];
  for (let i = 0; i < total; i++) {
    let row = i % use.length;
    for (let k = 0; k < use.length && counts[row] >= use[row].cap; k++) row = (row + 1) % use.length;
    counts[row]++;
    assign.push(row);
  }
  const seen = use.map(() => 0);
  const placed: Placed[] = [];
  for (let i = 0; i < total; i++) {
    const row = use[assign[i]];
    const k = counts[assign[i]];
    const j = seen[assign[i]]++;
    const angle = k === 1 ? centre : centre - row.usable + (2 * row.usable * j) / (k - 1);
    placed.push({ id: items[i].id, radius: row.r, angle });
  }
  return { placed, rest: items.length - total };
}

/** Vogel spiral points in a disc, sorted by angle then radius (deterministic). */
function spiral(n: number, radius: number, seed: number): { x: number; y: number; r: number; a: number }[] {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const r = radius * Math.sqrt((k + 0.5) / n);
    const a = k * GOLDEN + seed;
    pts.push({ x: r * Math.cos(a), y: r * Math.sin(a), r, a: ((a % TAU) + TAU) % TAU });
  }
  return pts;
}

function minPairDistance(pts: { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) best = Math.min(best, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
  return best;
}

export type RadialOptions = { now?: number };

/** The rest layout for a `view=brain` payload. */
export function brainRadial(p: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size, opts: RadialOptions = {}): BrainRadialLayout {
  const now = opts.now ?? Date.parse('2026-11-24T12:00:00Z');
  const { R, phone } = stageR(size);
  const centre = { x: size.w / 2, y: size.h / 2 };
  const nodes: BrainNode[] = [];
  const edges: BrainEdge[] = [];
  const paged: BrainRadialLayout['paged'] = {};
  const put = (n: Omit<BrainNode, 'x' | 'y' | 'angle'> & { radius: number; angle: number }) => {
    const { radius, angle, ...rest } = n;
    nodes.push({ ...rest, angle, x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) });
  };

  const depts = departmentsOf(p);
  const N = depts.length;
  const wedge = TAU / Math.max(1, N);
  const half = N <= 1 ? Math.PI * SECTOR_FILL : (wedge / 2) * SECTOR_FILL;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));

  // Seat size: 44 px unless the ring is too tight (neighbours, the agent band, the support orbit).
  const ringSeat = RING_R.seat * R;
  const chord = N > 1 ? 2 * ringSeat * Math.sin(Math.PI / N) : Infinity;
  const seatR = Math.max(4, Math.min(GLYPH.seat, (chord - GAP) / 2, RING_R.agents[0] * R - ringSeat - GAP / 2, ringSeat - RING_R.support * R - GLYPH.support - GAP));

  // Edges by kind, for owners.
  const skillOwners = new Map<string, Set<string>>();
  for (const e of p.edges as GraphEdge[]) {
    if (e.kind !== 'uses_skill') continue;
    if (!skillOwners.has(e.target)) skillOwners.set(e.target, new Set());
    skillOwners.get(e.target)!.add(e.source);
  }

  const seats: BrainSeat[] = depts.map((d, i) => ({ id: d.id, index: i, angle: seatAngle(i, N), fanHalf: half, colour: str(d.data?.colour_token) || null, name: d.label }));

  // The core node sits at the centre.
  const coreNode = p.nodes.find((n) => n.kind === 'core');
  const coreId = coreNode?.id ?? 'core';
  put({ id: coreId, kind: 'core', label: coreNode?.label ?? 'Brain', r: 0.2 * R, dept: -1, parent: null, degree: 0, recent: false, draft: false, count: 0, radius: 0, angle: START });

  const agentsAll = p.nodes.filter((n) => n.kind === 'agent' && !isSupportAgent(n));
  const skillsAll = p.nodes.filter((n) => n.kind === 'skill');
  const pagesAll = p.nodes.filter((n) => n.kind === 'knowledge_page');

  depts.forEach((d, i) => {
    const seat = seats[i];
    const a = seat.angle;
    put({ id: d.id, kind: 'seat', label: d.label, r: seatR, dept: i, parent: coreId, degree: 0, recent: false, draft: false, count: 0, radius: ringSeat, angle: a });
    edges.push({ source: coreId, target: d.id, kind: 'trunk' });
    const pg = (paged[d.id] = { agents: 0, skills: 0, files: 0 });

    // Agents: at most 6, then "+N"; fewer when the band can't hold them.
    const leadId = str(d.data?.lead_agent_id);
    const agents = agentsAll.filter((n) => departmentOf(n) === d.id).sort((x, y) => agentOrder(x, y, leadId));
    // The server caps view=brain at 6 agents a department and sends the true count in
    // data.agents (BrainDepartmentData), so "+N" counts the agents it left out as well
    // as any the band can't hold. A payload without the count (fixtures, tests) counts its own.
    const total = Math.max(agents.length, num(d.data?.agents, agents.length));
    let shown = Math.min(CAPS.agents, agents.length);
    let placedAgents: Placed[];
    const moreId = `more:${d.id}`;
    for (;;) {
      const more = total - shown;
      const row = agents.slice(0, shown);
      // The lead in the middle of the row.
      const ordered = [...row.slice(1)];
      if (row.length) ordered.splice(Math.floor(ordered.length / 2), 0, row[0]);
      const items: Item[] = ordered.map((n) => ({ id: n.id, r: GLYPH.agent }));
      if (more > 0) items.push({ id: moreId, r: GLYPH.more });
      const res = packBand(items, a, half, RING_R.agents[0] * R, RING_R.agents[1] * R, RING_R.agents[2] * R);
      if (res.rest === 0 || shown === 0) {
        placedAgents = res.placed;
        break;
      }
      shown--;
    }
    pg.agents = total - shown;
    const shownAgents = new Set(agents.slice(0, shown).map((n) => n.id));
    const agentAngle = new Map<string, number>();
    for (const pl of placedAgents) {
      if (pl.id === moreId) {
        put({ id: moreId, kind: 'more', label: `+${total - shown}`, r: GLYPH.more, dept: i, parent: d.id, degree: 0, recent: false, draft: false, count: total - shown, radius: pl.radius, angle: pl.angle });
      } else {
        const n = byId.get(pl.id)!;
        put({ id: n.id, kind: 'agent', label: n.label, r: GLYPH.agent, dept: i, parent: d.id, degree: 0, recent: false, draft: false, count: 0, radius: pl.radius, angle: pl.angle });
        agentAngle.set(n.id, pl.angle);
      }
      edges.push({ source: d.id, target: pl.id, kind: 'limb' });
    }

    // Skills: owned by a shown agent (primary owner = first owner by slug), at most 4 per agent.
    const ownerOf = (s: GraphNode): string | null => {
      const set = new Set(skillOwners.get(s.id) ?? []);
      const declared = s.data?.used_by;
      if (Array.isArray(declared)) for (const v of declared) if (typeof v === 'string') set.add(v);
      const owners = [...set].filter((id) => shownAgents.has(id)).sort((x, y) => cmp(slugOf(byId.get(x)!), slugOf(byId.get(y)!)) || cmp(x, y));
      return owners[0] ?? null;
    };
    // A skill belongs to its own department, or (with none) to its owners'.
    const deptSkills = skillsAll.filter((s) => {
      const own = departmentOf(s);
      if (own) return own === d.id;
      return [...(skillOwners.get(s.id) ?? [])].some((o) => byId.has(o) && departmentOf(byId.get(o)!) === d.id);
    });
    const perAgent = new Map<string, GraphNode[]>();
    let skillsHidden = 0;
    for (const s of deptSkills.sort((x, y) => cmp(slugOf(x), slugOf(y)) || cmp(x.id, y.id))) {
      const o = ownerOf(s);
      if (!o) {
        skillsHidden++;
        continue;
      }
      if (!perAgent.has(o)) perAgent.set(o, []);
      perAgent.get(o)!.push(s);
    }
    const skillItems: { s: GraphNode; owner: string }[] = [];
    for (const [owner, list] of perAgent) {
      list.slice(0, CAPS.skillsPerAgent).forEach((s) => skillItems.push({ s, owner }));
      skillsHidden += Math.max(0, list.length - CAPS.skillsPerAgent);
    }
    const rel = (ang: number) => wrapPi(ang - a);
    skillItems.sort((x, y) => rel(agentAngle.get(x.owner)!) - rel(agentAngle.get(y.owner)!) || cmp(slugOf(x.s), slugOf(y.s)) || cmp(x.s.id, y.s.id));
    const sRes = packBand(
      skillItems.map((x) => ({ id: x.s.id, r: GLYPH.skill })),
      a,
      half,
      RING_R.skills[0] * R,
      RING_R.skills[1] * R,
      RING_R.skills[2] * R,
    );
    pg.skills = skillsHidden + sRes.rest;
    const skillOwner = new Map(skillItems.map((x) => [x.s.id, x.owner]));
    for (const pl of sRes.placed) {
      const s = byId.get(pl.id)!;
      const owner = skillOwner.get(pl.id)!;
      const draft = s.data?.draft === true || s.status === 'draft';
      put({ id: s.id, kind: 'skill', label: s.label, r: GLYPH.skill, dept: i, parent: owner, degree: 0, recent: false, draft, count: 0, radius: pl.radius, angle: pl.angle });
      edges.push({ source: owner, target: s.id, kind: 'twig' });
    }

    // Files: canopy-placed pages of the mapped subtree, most-linked first, at most 24.
    const files = pagesAll
      .filter((n) => pageDepartment(n) === d.id && str(n.data?.placement) !== 'core')
      .sort((x, y) => num(y.data?.degree) - num(x.data?.degree) || cmp(str(y.data?.modified_at), str(x.data?.modified_at)) || cmp(x.id, y.id));
    const shownFiles = files.slice(0, CAPS.files);
    // Lay them out by angle in a stable order (id hash), so the band reads as a canopy, not a ranking.
    const fileItems = shownFiles.map((n) => ({ id: n.id, r: fileRadius(num(n.data?.degree)) })).sort((x, y) => hash32(x.id) - hash32(y.id) || cmp(x.id, y.id));
    const fRes = packBand(fileItems, a, half, RING_R.files[0] * R, RING_R.files[1] * R, RING_R.files[2] * R);
    pg.files = files.length - fRes.placed.length;
    const fileR = new Map(fileItems.map((f) => [f.id, f.r]));
    for (const pl of fRes.placed) {
      const n = byId.get(pl.id)!;
      put({
        id: n.id,
        kind: 'file',
        label: n.label,
        r: fileR.get(n.id)!,
        dept: i,
        parent: d.id,
        degree: num(n.data?.degree),
        recent: isRecent(n.data?.modified_at, now),
        draft: false,
        count: 0,
        radius: pl.radius,
        angle: pl.angle,
      });
    }
  });

  // Support agents on the inner orbit, between the seats.
  const support = p.nodes.filter(isSupportAgent).sort((x, y) => cmp(x.label, y.label) || cmp(x.id, y.id));
  const supportR = RING_R.support * R;
  support.forEach((n, j) => {
    const ang = START + (N > 0 ? Math.PI / N : 0) + (TAU * j) / Math.max(support.length, 1);
    put({ id: n.id, kind: 'support', label: n.label, r: GLYPH.support, dept: -1, parent: coreId, degree: 0, recent: false, draft: false, count: 0, radius: supportR, angle: ang });
  });

  // The core constellation: folders, then core files by degree; at most 96 dots.
  const coreR = Math.max(8, Math.min(RING_R.core * R, supportR - GLYPH.support - GAP - GLYPH.folder));
  const folders = p.nodes.filter((n) => n.kind === 'knowledge_folder').sort((x, y) => cmp(slugOf(x), slugOf(y)) || cmp(x.id, y.id));
  const corePages = pagesAll
    .filter((n) => str(n.data?.placement) === 'core' || (!pageDepartment(n) && !str(n.data?.placement)))
    .sort((x, y) => num(y.data?.degree) - num(x.data?.degree) || cmp(x.id, y.id));
  // As many dots as the disc holds with the 3 px gap (a phone's disc holds fewer than 96).
  const seed = (hash32(coreId) / 4294967296) * TAU;
  let dots = Math.min(CAPS.coreDots, folders.length + corePages.length);
  let pts = spiral(dots, coreR, seed);
  while (dots > 1 && minPairDistance(pts) < GAP + 2 * CORE_DOT_MIN) {
    dots = Math.max(1, Math.floor(dots * 0.9));
    pts = spiral(dots, coreR, seed);
  }
  const keptFolders = folders.slice(0, dots);
  const keptPages = corePages.slice(0, Math.max(0, dots - keptFolders.length));
  const coreHidden = folders.length + corePages.length - dots;
  if (dots > 0) {
    const spacing = dots > 1 ? minPairDistance(pts) : Infinity;
    const cap = Math.max(CORE_DOT_MIN, (spacing - GAP) / 2);
    // Clusters: each folder takes a contiguous run of the points by angle, its hub the innermost.
    const byAngle = [...pts].sort((u, v) => u.a - v.a || u.r - v.r);
    const groups = keptFolders.map((f) => ({ f, pages: keptPages.filter((pg) => pg.parent_id === f.id) }));
    const loose = keptPages.filter((pg) => !keptFolders.some((f) => f.id === pg.parent_id));
    if (loose.length) groups.push({ f: null as unknown as GraphNode, pages: loose });
    let at = 0;
    for (const g of groups) {
      const n = (g.f ? 1 : 0) + g.pages.length;
      const run = byAngle.slice(at, at + n).sort((u, v) => u.r - v.r || u.a - v.a);
      at += n;
      let k = 0;
      if (g.f) {
        const pt = run[k++];
        const r = Math.min(cap, GLYPH.folder, 1.4 + 0.35 * Math.log2(num(g.f.data?.context_count) + 1));
        nodes.push({ id: g.f.id, kind: 'folder', label: g.f.label, x: centre.x + pt.x, y: centre.y + pt.y, r, dept: -1, angle: pt.a, parent: coreId, degree: num(g.f.data?.context_count), recent: false, draft: false, count: 0 });
      }
      for (const pg of g.pages) {
        const pt = run[k++];
        const r = Math.min(cap, GLYPH.coreFile, 1 + 0.4 * Math.log2(num(pg.data?.degree) + 1));
        nodes.push({ id: pg.id, kind: 'core-file', label: pg.label, x: centre.x + pt.x, y: centre.y + pt.y, r, dept: -1, angle: pt.a, parent: g.f ? g.f.id : coreId, degree: num(pg.data?.degree), recent: isRecent(pg.data?.modified_at, now), draft: false, count: 0 });
      }
    }
  }

  // Reads edges (hover only): a drawn skill to a drawn folder.
  const drawn = new Set(nodes.map((n) => n.id));
  for (const e of p.edges as GraphEdge[]) {
    if (e.kind === 'reads' && drawn.has(e.source) && drawn.has(e.target)) edges.push({ source: e.source, target: e.target, kind: 'reads' });
  }
  edges.sort((x, y) => cmp(x.kind, y.kind) || cmp(x.source, y.source) || cmp(x.target, y.target));

  const labels = placeLabels(depts, seats, R, centre, size, phone, (d) => {
    const ag = Math.max(agentsAll.filter((n) => departmentOf(n) === d.id).length, num(d.data?.agents, 0));
    const fl = pagesAll.filter((n) => pageDepartment(n) === d.id).length;
    return `${ag} agents · ${fl} files`;
  });

  return { size, centre, R, phone, seatR, seats, nodes, edges, labels, paged, coreR, coreHidden };
}

/** Department labels at 1.04R: kept inside the stage, hidden when they would overlap one already shown. */
export function placeLabels(
  depts: readonly GraphNode[],
  seats: readonly BrainSeat[],
  R: number,
  centre: Point,
  size: Size,
  phone: boolean,
  fallbackSub: (d: GraphNode) => string,
): BrainLabel[] {
  const out: BrainLabel[] = [];
  depts.forEach((d, i) => {
    const a = seats[i].angle;
    const name = d.label;
    const tagline = str(d.data?.tagline).trim();
    const sub = phone ? '' : tagline ? subLine(tagline) : fallbackSub(d);
    const w = phone ? name.length * LABEL.nameCharPhone : Math.max(name.length * LABEL.nameChar, sub.length * LABEL.subChar);
    const h = phone ? LABEL.hPhone : LABEL.h;
    const px = centre.x + RING_R.labels * R * Math.cos(a);
    const py = centre.y + RING_R.labels * R * Math.sin(a);
    let x = px + (Math.cos(a) * w) / 2 - w / 2;
    let y = py + (Math.sin(a) * h) / 2 - h / 2;
    x = Math.min(size.w - LABEL.margin - w, Math.max(LABEL.margin, x));
    y = Math.min(size.h - LABEL.margin - h, Math.max(LABEL.margin, y));
    const box = { x, y, w, h };
    const clash = out.some((o) => o.visible && boxesOverlap(o, box, LABEL.pad));
    const fits = w <= size.w - 2 * LABEL.margin && h <= size.h - 2 * LABEL.margin;
    out.push({ deptId: d.id, name, sub, angle: a, ...box, visible: fits && !clash });
  });
  return out;
}

/** Words a three-word sub-line never ends on ("Hiring and the" reads "Hiring"). */
const DANGLING = new Set(['and', 'the', 'a', 'an', 'of', 'for', 'to', 'with', 'in', 'on', 'or', '&']);

/** A department's sub-line (§5): its tagline's first 3 words, never ending on a joining word or a comma. */
export function subLine(tagline: string): string {
  const words = tagline.trim().split(/\s+/).slice(0, 3);
  while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase().replace(/[,;:]$/, ''))) words.pop();
  return words.join(' ').replace(/[,;:]+$/, '');
}

export function boxesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, pad = 0): boolean {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

/** Two rest layouts draw the same nodes at the same places about their centres. */
export function sameAboutCentre(a: BrainRadialLayout, b: BrainRadialLayout): boolean {
  if (a.R !== b.R || a.phone !== b.phone || a.seatR !== b.seatR || a.coreR !== b.coreR || a.nodes.length !== b.nodes.length) return false;
  const dx = b.centre.x - a.centre.x;
  const dy = b.centre.y - a.centre.y;
  for (let i = 0; i < a.nodes.length; i++) {
    const p = a.nodes[i];
    const q = b.nodes[i];
    if (p.id !== q.id || p.r !== q.r || Math.abs(q.x - p.x - dx) > 1e-3 || Math.abs(q.y - p.y - dy) > 1e-3) return false;
  }
  return true;
}
