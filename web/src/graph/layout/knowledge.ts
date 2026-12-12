/**
 * The Knowledge tree's headless layout (spec/modules/M07-brain.md §3.2,
 * M07-U01). Pure, deterministic functions: no React, no DOM, no d3, no
 * Math.random. Every number is Bennett's code value (research/04 §2 to §5;
 * the code wins over his specs).
 *
 * Conventions the renderer relies on:
 * - Org positions (restLayout, treeLayout, the wheel) are canvas coordinates
 *   in the SVG viewBox: x right, y down, (0, 0) top left, centre (W/2, H/2).
 *   Angles are radians in that frame, so increasing angle turns clockwise on
 *   screen and -PI/2 is 12 o'clock.
 * - Core positions (coreLayout) are core-local: (0, 0) is the disc centre and
 *   the disc radius is R_CORE at coreScale 1. Positions and glyph radii both
 *   scale by coreScale (CORE_SCALE.rest, .focused or .open) about the core.
 * - Tree layouts are upright and unrotated, in canvas coordinates; the
 *   focused department draws its tree, every other node rides the wheel
 *   (focusWheelTransform, wheelStageGeom).
 * - A tree that can't keep a band's 48 unit sibling gap inside the 45 degree
 *   cone or the margins keeps the gap and sets overflow: true. The renderer
 *   draws it as laid out (the camera's out-pad frame shows the edges).
 */
import type { GraphEdge, GraphNode, GraphNodeKind, GraphPayload, Point, Rect, Size } from '../types';

// ---- constants (M07 §3.2) ----

export const VIEW_W = 880;
export const VIEW_H = 600;
export const VIEW: Size = { w: VIEW_W, h: VIEW_H };

/** Ring radii as a fraction of min(W, H): core, departments, workers, skills, tools. */
export const RING_FRAC: readonly number[] = [0, 105, 152, 200, 248].map((v) => v / 600);
/** The support ring sits at ring 1 times this. */
export const SUPPORT_FRAC = 0.68;
/** Core disc radius at 600 units; scales with min(W, H) like the rings. */
export const R_CORE = 52;
/** The disc draws at R_CORE plus this. */
export const CORE_DRAW_PAD = 10;
/** A department icon's edge sits this far inside ring 1 (the spacing contract). */
export const DEPT_ICON_INSET = 14;
export const SECTOR_FILL = 0.84;

export const DEPTH_FRAC = { core: 0.86, department: 0.76, worker: 0.5, skill: 0.28, tool: 0.09 } as const;
export const MARGIN = 78;
export const MIN_BAND_GAP = 48;
/** The gap the tree layout aims for (one unit over the minimum). */
export const TARGET_BAND_GAP = 49;
/** Workers spread wider than the target gap when the cone has room, up to this. */
export const MAX_WORKER_GAP = 110;
/** Share of the 45 degree cone the worker row may use. */
export const CONE_USE = 0.9;

export const NODE_R: Record<GraphNodeKind, number> = {
  core: 18,
  department: 15,
  agent: 10,
  person: 10,
  task: 7,
  skill: 7,
  tool: 7.5,
  knowledge_folder: 2.4,
  knowledge_page: 1.4,
  computer: 10,
  connector: 7.5,
  model: 7.5,
  store: 7.5,
  daemon: 7.5,
};

export const REST_OPACITY: Record<GraphNodeKind, number> = {
  core: 1,
  department: 1,
  agent: 0.98,
  person: 0.98,
  task: 0.94,
  skill: 0.94,
  tool: 0.94,
  knowledge_folder: 1,
  knowledge_page: 1,
  computer: 0.98,
  connector: 0.94,
  model: 0.94,
  store: 0.94,
  daemon: 0.94,
};

/** Dim values while the core is open or a lens is armed (M07 Q6). */
export const DIM = { node: 0.06, edge: 0.02 } as const;
/** Unfocused org edges wear their department tint at this; hover raises incident edges. */
export const EDGE_OPACITY = { rest: 0.08, hover: 0.6, cites: 0.15, related: 0.1, memberOf: 0.2 } as const;

export const ZOOM = { NODE: 0.62, NODE_SOFT: 0.8, CORE: 0.667, NOTE: 0.22, OUT_PAD: 0.06 } as const;
export const CAM_EASE = 0.075;
export const CAM_HOME = 0.3;
export const CORE_SCALE = { rest: 1, focused: 38 / 52, open: 96 / 52 } as const;
/** Department gateways drift outward by this while the core is open. */
export const GATEWAY_DRIFT = 1.6;
export const EDGE_BOW = 0.12;
export const BRANCH_WIDTHS = [2.8, 2.0, 1.2] as const;

export const PHYSICS = {
  charge: -150,
  centre: 0.32,
  collidePad: 3,
  collideTarget: 4,
  collideFocusedNonTarget: 0.5,
  velocityDecay: 0.62,
  alphaDecay: 0.015,
  reheatDrag: 0.14,
  reheatFocus: 0.2,
} as const;

export const REST_TIER_MAX = 96;
export const REST_SECTORS = 12;
export const SPREAD_POWER = 0.52;
export const SYNAPSES = 14;
export const ROTATION_S = 150;
export const NEIGHBOUR_CAP = 14;
export const EXIT_FADE_MS = 240;
export const DRAW_IN_MS = 1100;
/** Server-side distil cap (M07 §3.2.6); the client never draws more pages. */
export const DISTIL_MAX_PAGES = 120;
/** Skill labels over this cut to SKILL_LABEL_CUT plus an ellipsis in focus. */
export const SKILL_LABEL_MAX = 20;
export const SKILL_LABEL_CUT = 18;

// ---- small pure helpers ----

const TAU = Math.PI * 2;
const START = -Math.PI / 2;

/** FNV-1a, 32 bit: the layout's only source of "randomness". */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A stable number in [0, 1) for s. */
export function unit(s: string): number {
  return hash32(s) / 4294967296;
}

/** Wrap an angle into (-PI, PI]. */
export function wrapPi(a: number): number {
  let x = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (x <= -Math.PI) x += TAU;
  return x;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const polar = (c: Point, r: number, a: number): Point => ({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const f2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export function centreOf(size: Size): Point {
  return { x: size.w / 2, y: size.h / 2 };
}

// ---- rings and sectors ----

export type RingRadii = { core: number; support: number; lead: number; r1: number; r2: number; r3: number; r4: number; coreR: number };

/** Ring radii for a canvas (they scale with min(W, H)). */
export function ringRadii(size: Size): RingRadii {
  const m = Math.min(size.w, size.h);
  const [r0, r1, r2, r3, r4] = RING_FRAC.map((f) => f * m);
  return { core: r0, support: r1 * SUPPORT_FRAC, lead: (r1 + r2) / 2, r1, r2, r3, r4, coreR: (R_CORE * m) / 600 };
}

export type Sector = { deptId: string; index: number; weight: number; start: number; end: number; centre: number; span: number };

/**
 * Density-weighted sectors in department order: each span is proportional
 * to its weight (callers pass max(1, workers + skills + tools)); the first
 * sector is centred on -PI/2. Equal weights give an even sunburst.
 */
export function departmentSectors(depts: readonly { deptId: string; weight: number }[]): Sector[] {
  const weights = depts.map((d) => Math.max(1, d.weight));
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const out: Sector[] = [];
  let start = START - (TAU * weights[0]) / total / 2;
  depts.forEach((d, i) => {
    const span = (TAU * weights[i]) / total;
    out.push({ deptId: d.deptId, index: i, weight: weights[i], start, end: start + span, centre: start + span / 2, span });
    start += span;
  });
  return out;
}

/** n angles spread symmetrically across ±(span / 2) * SECTOR_FILL; one sits at the centre. */
export function spreadInSector(n: number, s: Pick<Sector, 'centre' | 'span'>): number[] {
  if (n <= 0) return [];
  if (n === 1) return [s.centre];
  const half = (s.span / 2) * SECTOR_FILL;
  return Array.from({ length: n }, (_, i) => s.centre - half + (2 * half * i) / (n - 1));
}

// ---- reading the payload ----

const TIER_RANK: Record<string, number> = { lead: 0, specialist: 1, worker: 2 };

/** The department node id a node belongs to (null for support agents, the core, knowledge). */
export function departmentOf(n: GraphNode): string | null {
  if (n.kind === 'department') return n.id;
  if (n.parent_id && n.parent_id.startsWith('department:')) return n.parent_id;
  const d = str(n.data?.department_id);
  if (d && (n.kind === 'agent' || n.kind === 'person' || n.kind === 'skill' || n.kind === 'tool')) return d.startsWith('department:') ? d : `department:${d}`;
  return null;
}

export function isSupportAgent(n: GraphNode): boolean {
  return n.kind === 'agent' && (n.data?.support === true || departmentOf(n) === null);
}

const isWorker = (n: GraphNode) => (n.kind === 'agent' || n.kind === 'person') && !isSupportAgent(n);
const slugOf = (n: GraphNode) => str(n.data?.slug) || str(n.data?.name) || n.label;

function workerOrder(a: GraphNode, b: GraphNode): number {
  if (a.kind !== b.kind) return a.kind === 'agent' ? -1 : 1;
  const ta = TIER_RANK[str(a.data?.tier)] ?? 3;
  const tb = TIER_RANK[str(b.data?.tier)] ?? 3;
  return ta - tb || cmp(a.label, b.label) || cmp(a.id, b.id);
}

export type DepartmentGroup = {
  dept: GraphNode;
  /** The lead-tier agent drawn at the lead spot (null when none). */
  lead: GraphNode | null;
  /** Workers on ring 2, lead excluded, in draw order. */
  workers: GraphNode[];
  skills: GraphNode[];
  tools: GraphNode[];
  /** Owners per skill or tool id (agent ids of this department), sorted by slug. */
  owners: Map<string, string[]>;
  weight: number;
};

/** Departments in owner order (data.position), each with its chain. Only departments in the payload are drawn. */
export function departmentGroups(p: Pick<GraphPayload, 'nodes' | 'edges'>): DepartmentGroup[] {
  const depts = p.nodes
    .filter((n) => n.kind === 'department')
    .sort((a, b) => num(a.data?.position) - num(b.data?.position) || cmp(a.label, b.label) || cmp(a.id, b.id));
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const usedBy = new Map<string, Set<string>>();
  for (const e of p.edges) {
    if (e.kind !== 'uses_tool' && e.kind !== 'uses_skill') continue;
    if (!usedBy.has(e.target)) usedBy.set(e.target, new Set());
    usedBy.get(e.target)!.add(e.source);
  }
  return depts.map((dept) => {
    const members = p.nodes.filter((n) => n.kind !== 'department' && departmentOf(n) === dept.id);
    const workersAll = members.filter(isWorker).sort(workerOrder);
    const leadId = str(dept.data?.lead_agent_id);
    const lead =
      workersAll.find((n) => n.kind === 'agent' && leadId !== '' && n.id === leadId) ??
      workersAll.find((n) => n.kind === 'agent' && (n.data?.lead === true || (leadId === '' && str(n.data?.tier) === 'lead'))) ??
      null;
    const workers = workersAll.filter((n) => n !== lead);
    const itemOrder = (a: GraphNode, b: GraphNode) => cmp(slugOf(a), slugOf(b)) || cmp(a.id, b.id);
    const skills = members.filter((n) => n.kind === 'skill').sort(itemOrder);
    const tools = members.filter((n) => n.kind === 'tool').sort(itemOrder);
    const agentIds = new Set(workersAll.filter((n) => n.kind === 'agent').map((n) => n.id));
    const owners = new Map<string, string[]>();
    for (const it of [...skills, ...tools]) {
      const set = new Set<string>(usedBy.get(it.id) ?? []);
      const declared = it.data?.used_by;
      if (Array.isArray(declared)) for (const v of declared) if (typeof v === 'string') set.add(v);
      const list = [...set].filter((id) => agentIds.has(id) && byId.has(id));
      list.sort((a, b) => cmp(slugOf(byId.get(a)!), slugOf(byId.get(b)!)) || cmp(a, b));
      owners.set(it.id, list);
    }
    return { dept, lead, workers, skills, tools, owners, weight: Math.max(1, workersAll.length + skills.length + tools.length) };
  });
}

/** The deterministic primary owner of a shared skill or tool: the first owner by slug. */
export function primaryOwner(g: DepartmentGroup, itemId: string): string | null {
  return g.owners.get(itemId)?.[0] ?? null;
}

// ---- rest layout: the concentric sunburst ----

export type RestLayout = {
  size: Size;
  centre: Point;
  radii: RingRadii;
  sectors: Sector[];
  groups: DepartmentGroup[];
  positions: Map<string, Point>;
  /** Each org node's polar angle about the centre. */
  angles: Map<string, number>;
  /** Each org node's department node id (support agents and the core: none). */
  sectorOf: Map<string, string>;
};

/** Rest positions for every org node (M07 §3.2.2 to §3.2.3). Knowledge nodes live in coreLayout. */
export function restLayout(p: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size = VIEW): RestLayout {
  const c = centreOf(size);
  const radii = ringRadii(size);
  const groups = departmentGroups(p);
  const sectors = departmentSectors(groups.map((g) => ({ deptId: g.dept.id, weight: g.weight })));
  const positions = new Map<string, Point>();
  const angles = new Map<string, number>();
  const sectorOf = new Map<string, string>();
  const put = (id: string, r: number, a: number, dept?: string) => {
    positions.set(id, polar(c, r, a));
    angles.set(id, a);
    if (dept) sectorOf.set(id, dept);
  };
  const core = p.nodes.find((n) => n.kind === 'core');
  if (core) {
    positions.set(core.id, { ...c });
    angles.set(core.id, START);
  }
  groups.forEach((g, i) => {
    const s = sectors[i];
    put(g.dept.id, radii.r1, s.centre, g.dept.id);
    if (g.lead) put(g.lead.id, radii.lead, s.centre, g.dept.id);
    spreadInSector(g.workers.length, s).forEach((a, j) => put(g.workers[j].id, radii.r2, a, g.dept.id));
    const ownerOffset = (itemId: string) => {
      const o = primaryOwner(g, itemId);
      const a = o != null ? angles.get(o) : undefined;
      return a === undefined ? s.span / 2 : mod(a - s.start, TAU);
    };
    const byOwner = (xs: GraphNode[]) =>
      [...xs].sort((a, b) => ownerOffset(a.id) - ownerOffset(b.id) || cmp(slugOf(a), slugOf(b)) || cmp(a.id, b.id));
    const skills = byOwner(g.skills);
    spreadInSector(skills.length, s).forEach((a, j) => put(skills[j].id, radii.r3, a, g.dept.id));
    const tools = byOwner(g.tools);
    spreadInSector(tools.length, s).forEach((a, j) => put(tools[j].id, radii.r4, a, g.dept.id));
  });
  const support = p.nodes.filter(isSupportAgent).sort((a, b) => cmp(a.label, b.label) || cmp(a.id, b.id));
  support.forEach((n, j) => put(n.id, radii.support, START + (TAU * j) / support.length));
  return { size, centre: c, radii, sectors, groups, positions, angles, sectorOf };
}

// ---- focused department: a tree on a wheel ----

export type TreeBandKind = 'core' | 'department' | 'worker' | 'skill' | 'tool';
export type TreeBand = { kind: TreeBandKind; y: number; ids: string[] };
/** depth 0 trunk (core to department), 1 limb (department to worker), 2 leaf (worker to skill or tool). */
export type TreeBranch = { from: string; to: string; depth: number };

export type TreeLayout = {
  deptId: string;
  size: Size;
  positions: Map<string, Point>;
  bands: TreeBand[];
  branches: TreeBranch[];
  /** Two staggered label rows per band (0 below the glyph line, 1 the second row). */
  labelRow: Map<string, 0 | 1>;
  /** A band couldn't keep its gap inside the cone or the margins. */
  overflow: boolean;
};

/**
 * Pack items on one band in order: gap >= `gap`, as close to each desired x
 * as possible (least squares, pool adjacent violators), then shifted inside
 * [lo, hi]. `fits` is false when the row is wider than the band.
 */
export function packRow(desired: readonly number[], gap: number, lo: number, hi: number): { xs: number[]; fits: boolean } {
  const n = desired.length;
  if (!n) return { xs: [], fits: true };
  const blocks: { sum: number; count: number }[] = [];
  desired.forEach((d, i) => {
    blocks.push({ sum: d - i * gap, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.count <= b.sum / b.count) break;
      blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, count: a.count + b.count });
    }
  });
  const ys: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.count; k++) ys.push(b.sum / b.count);
  let xs = ys.map((y, i) => y + i * gap);
  const width = xs[n - 1] - xs[0];
  const fits = width <= hi - lo + 1e-9;
  if (!fits) {
    const shift = (lo + hi) / 2 - (xs[0] + xs[n - 1]) / 2;
    xs = xs.map((x) => x + shift);
  } else if (xs[0] < lo) {
    const shift = lo - xs[0];
    xs = xs.map((x) => x + shift);
  } else if (xs[n - 1] > hi) {
    const shift = hi - xs[n - 1];
    xs = xs.map((x) => x + shift);
  }
  return { xs, fits };
}

function staggerRows(ids: string[], positions: Map<string, Point>, rows: Map<string, 0 | 1>) {
  const sorted = [...ids].sort((a, b) => positions.get(a)!.x - positions.get(b)!.x);
  sorted.forEach((id, i) => rows.set(id, sorted.length > 1 ? ((i % 2) as 0 | 1) : 0));
}

/**
 * The upright tree for one department (M07 §3.2.7): bands at H × DEPTH_FRAC,
 * the lead agent in the middle of the worker row, skills and tools on one
 * centred shelf per band ordered by owner x (a shared item is one node over
 * its primary owner), every branch within 45 degrees of vertical.
 */
export function treeLayout(p: Pick<GraphPayload, 'nodes' | 'edges'>, deptId: string, size: Size = VIEW, groups?: DepartmentGroup[]): TreeLayout {
  const g = (groups ?? departmentGroups(p)).find((x) => x.dept.id === deptId);
  const positions = new Map<string, Point>();
  const labelRow = new Map<string, 0 | 1>();
  const branches: TreeBranch[] = [];
  const bands: TreeBand[] = [];
  const cx = size.w / 2;
  const y = (k: TreeBandKind) => size.h * DEPTH_FRAC[k];
  const lo = MARGIN;
  const hi = size.w - MARGIN;
  let overflow = false;
  if (!g) return { deptId, size, positions, bands, branches, labelRow, overflow };

  const core = p.nodes.find((n) => n.kind === 'core');
  if (core) {
    positions.set(core.id, { x: cx, y: y('core') });
    bands.push({ kind: 'core', y: y('core'), ids: [core.id] });
    branches.push({ from: core.id, to: g.dept.id, depth: 0 });
  }
  positions.set(g.dept.id, { x: cx, y: y('department') });
  bands.push({ kind: 'department', y: y('department'), ids: [g.dept.id] });

  // Workers: the lead in the middle of the row.
  const row = [...g.workers];
  if (g.lead) row.splice(Math.floor(row.length / 2), 0, g.lead);
  const dyLimb = y('department') - y('worker');
  const n = row.length;
  const gap = n > 1 ? Math.max(TARGET_BAND_GAP, Math.min(MAX_WORKER_GAP, (2 * dyLimb * CONE_USE) / (n - 1))) : 0;
  const half = ((n - 1) * gap) / 2;
  if (half > dyLimb + 1e-9 || 2 * half > hi - lo) overflow = true;
  row.forEach((w, i) => positions.set(w.id, { x: cx - half + i * gap, y: y('worker') }));
  bands.push({ kind: 'worker', y: y('worker'), ids: row.map((w) => w.id) });
  for (const w of row) branches.push({ from: g.dept.id, to: w.id, depth: 1 });
  staggerRows(row.map((w) => w.id), positions, labelRow);

  const shelf = (items: GraphNode[], kind: 'skill' | 'tool') => {
    if (!items.length) return;
    const owner = (id: string) => primaryOwner(g, id);
    const desiredX = (id: string) => {
      const o = owner(id);
      return o && positions.has(o) ? positions.get(o)!.x : cx;
    };
    const order = [...items].sort((a, b) => desiredX(a.id) - desiredX(b.id) || cmp(slugOf(a), slugOf(b)) || cmp(a.id, b.id));
    const { xs, fits } = packRow(order.map((it) => desiredX(it.id)), TARGET_BAND_GAP, lo, hi);
    if (!fits) overflow = true;
    order.forEach((it, i) => positions.set(it.id, { x: xs[i], y: y(kind) }));
    bands.push({ kind, y: y(kind), ids: order.map((it) => it.id) });
    for (const it of order) {
      const o = owner(it.id);
      branches.push(o ? { from: o, to: it.id, depth: 2 } : { from: g.dept.id, to: it.id, depth: 1 });
    }
    staggerRows(order.map((it) => it.id), positions, labelRow);
  };
  shelf(g.skills, 'skill');
  shelf(g.tools, 'tool');

  for (const b of branches) {
    const a = positions.get(b.from);
    const c = positions.get(b.to);
    if (a && c && Math.abs(c.x - a.x) > Math.abs(c.y - a.y) + 1e-9) overflow = true;
  }
  return { deptId, size, positions, bands, branches, labelRow, overflow };
}

/** One tree per department, computed up front (the wheel carries every tree on its rim). */
export function treesForAll(p: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size = VIEW): Map<string, TreeLayout> {
  const groups = departmentGroups(p);
  return new Map(groups.map((g) => [g.dept.id, treeLayout(p, g.dept.id, size, groups)]));
}

export type FocusWheel = { hub: Point; scale: number; stageAngle: number; squeeze: number };

/** The enlarged wheel behind a focused tree: hub sunk below the canvas. */
export function focusWheel(size: Size = VIEW): FocusWheel {
  const hub = { x: size.w / 2, y: 1.3 * size.h };
  return { hub, scale: (hub.y - size.h * DEPTH_FRAC.department) / ringRadii(size).r1, stageAngle: START, squeeze: 0.45 };
}

/**
 * Where a rest-position org node sits on the focused wheel: the wheel turns
 * so the focused sector faces up (stage angle), scales about the sunk hub,
 * and squeezes the other sectors' angular distance from the stage by
 * `squeeze` so neighbours hold near the canvas sides. Angles inside a
 * sector are kept.
 */
export function focusWheelTransform(point: Point, sectorCentreAngle: number, focusedCentreAngle: number, size: Size = VIEW): Point {
  const fw = focusWheel(size);
  const c = centreOf(size);
  const dx = point.x - c.x;
  const dy = point.y - c.y;
  const r = Math.hypot(dx, dy);
  const local = r === 0 ? 0 : wrapPi(Math.atan2(dy, dx) - sectorCentreAngle);
  const offset = wrapPi(sectorCentreAngle - focusedCentreAngle);
  return polar(fw.hub, r * fw.scale, fw.stageAngle + offset * fw.squeeze + local);
}

export type WheelStage = { dx: number; dy: number; R: number; hub: Point; step: number };

/** Rim stepping geometry: neighbours sit dy lower at x = W/2 ± dx. */
export function wheelStageGeom(size: Size = VIEW): WheelStage {
  const dx = size.w / 2 - 76;
  const dy = 0.13 * size.h;
  const R = (dx * dx + dy * dy) / (2 * dy);
  return { dx, dy, R, hub: { x: size.w / 2, y: size.h * DEPTH_FRAC.department + R }, step: Math.asin(dx / R) };
}

/** The point k steps round the stage rim from the focused slot (k = ±1: the neighbours). */
export function rimPoint(k: number, size: Size = VIEW): Point {
  const g = wheelStageGeom(size);
  const a = k * g.step;
  return { x: g.hub.x + g.R * Math.sin(a), y: g.hub.y - g.R * Math.cos(a) };
}

export type WheelState = { index: number; turn: number };

/** Signed steps from `from` to `to` the shortest way round; a tie goes `prefer`. */
export function shortestTurn(from: number, to: number, count: number, prefer: 1 | -1 = 1): number {
  if (count <= 0) return 0;
  const d = mod(to - from, count);
  if (d === 0) return 0;
  if (d * 2 < count) return d;
  if (d * 2 > count) return d - count;
  return prefer === 1 ? d : d - count;
}

/** One arrow press: the index wraps, the turn never does (infinite stepping). */
export function stepWheel(s: WheelState, dir: 1 | -1, count: number): WheelState {
  if (count <= 0) return s;
  return { index: mod(s.index + dir, count), turn: s.turn + dir };
}

/** Jump to a department the shortest way round. */
export function turnTo(s: WheelState, to: number, count: number, prefer: 1 | -1 = 1): WheelState {
  const t = shortestTurn(s.index, to, count, prefer);
  return { index: mod(to, count), turn: s.turn + t };
}

/**
 * The wheel rotation that brings sector `index` to the stage angle, unwrapped
 * to the turn closest to `prev` (ties go `dir`), so stepping never spins the
 * long way.
 */
export function wheelRotation(prev: number, sectors: readonly Sector[], index: number, dir: 1 | -1 = 1): number {
  const s = sectors[mod(index, Math.max(1, sectors.length))];
  if (!s) return prev;
  const base = START - s.centre;
  const k = Math.round((prev - base) / TAU);
  let best = base + k * TAU;
  for (const cand of [best - TAU, best + TAU]) {
    const db = Math.abs(cand - prev);
    const dc = Math.abs(best - prev);
    if (db < dc - 1e-9 || (Math.abs(db - dc) <= 1e-9 && Math.sign(prev - cand) === dir)) best = cand;
  }
  return best;
}

// ---- edge and branch geometry ----

/** A branch: a cubic bezier with control points proportional to dx and dy, tension adapting to length. */
export function branchPath(a: Point, b: Point): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const t = clamp(0.55 - len / 1600, 0.32, 0.55);
  const c1 = { x: a.x + dx * 0.08, y: a.y + dy * t };
  const c2 = { x: b.x - dx * 0.12, y: b.y - dy * t * 0.6 };
  return `M${f2(a.x)} ${f2(a.y)} C${f2(c1.x)} ${f2(c1.y)} ${f2(c2.x)} ${f2(c2.y)} ${f2(b.x)} ${f2(b.y)}`;
}

/** Branch stroke width, trunk to leaf. */
export function branchWidth(depth: number): number {
  return BRANCH_WIDTHS[clamp(Math.round(depth), 0, BRANCH_WIDTHS.length - 1)];
}

/** An unfocused edge: a quadratic bow. */
export function edgeArc(a: Point, b: Point, bow: number = EDGE_BOW): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cx = (a.x + b.x) / 2 - dy * bow;
  const cy = (a.y + b.y) / 2 + dx * bow;
  return `M${f2(a.x)} ${f2(a.y)} Q${f2(cx)} ${f2(cy)} ${f2(b.x)} ${f2(b.y)}`;
}

// ---- the core constellation ----

const isPage = (n: GraphNode) => n.kind === 'knowledge_page';
const isFolder = (n: GraphNode) => n.kind === 'knowledge_folder';
const isNoteLink = (e: GraphEdge) => e.kind === 'related' || e.kind === 'cites';

/** Each page's link degree over related and cites edges. */
export function noteDegrees(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Map<string, number> {
  const pages = new Set(nodes.filter(isPage).map((n) => n.id));
  const deg = new Map<string, number>([...pages].map((id) => [id, 0]));
  for (const e of edges) {
    if (!isNoteLink(e)) continue;
    if (pages.has(e.source)) deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    if (pages.has(e.target)) deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  return deg;
}

type CoreAngles = { angle: Map<string, number>; folders: GraphNode[]; linked: GraphNode[]; orphans: GraphNode[]; degree: Map<string, number> };

/**
 * Angles inside the disc: linked pages spread evenly round the circle,
 * grouped by folder (so a folder's notes sit together) with a small hashed
 * jitter; orphans spread evenly on the rim; each folder hub at the circular
 * mean of its pages.
 */
function coreAngles(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): CoreAngles {
  const degree = noteDegrees(nodes, edges);
  const folders = nodes.filter(isFolder).sort((a, b) => cmp(slugOf(a), slugOf(b)) || cmp(a.id, b.id));
  const order = new Map(folders.map((f, i) => [f.id, i]));
  const pages = nodes.filter(isPage);
  const fo = (n: GraphNode) => order.get(n.parent_id ?? '') ?? folders.length;
  const linked = pages.filter((n) => (degree.get(n.id) ?? 0) > 0).sort((a, b) => fo(a) - fo(b) || hash32(a.id) - hash32(b.id) || cmp(a.id, b.id));
  const orphans = pages.filter((n) => (degree.get(n.id) ?? 0) === 0).sort((a, b) => hash32(a.id) - hash32(b.id) || cmp(a.id, b.id));
  const angle = new Map<string, number>();
  const stepL = TAU / Math.max(1, linked.length);
  linked.forEach((n, k) => angle.set(n.id, START + (k + 0.5) * stepL + (unit(n.id + '#j') - 0.5) * stepL * 0.6));
  const stepO = TAU / Math.max(1, orphans.length);
  orphans.forEach((n, k) => angle.set(n.id, START + (k + 0.25) * stepO));
  folders.forEach((f, i) => {
    let sx = 0;
    let sy = 0;
    for (const n of linked) {
      if (n.parent_id !== f.id) continue;
      const a = angle.get(n.id)!;
      sx += Math.cos(a);
      sy += Math.sin(a);
    }
    angle.set(f.id, sx || sy ? Math.atan2(sy, sx) : START + (TAU * i) / Math.max(1, folders.length));
  });
  return { angle, folders, linked, orphans, degree };
}

export type RestTier = { folders: string[]; pages: string[]; orphans: string[] };

/**
 * The constellation drawn at rest (M07 §3.2.6): every folder hub, at most
 * `max` linked pages taken round-robin over REST_SECTORS angular sectors
 * (best-linked first in each sector), and every 3rd orphan as a rim halo.
 */
export function pickRestTier(nodes: readonly GraphNode[], edges: readonly GraphEdge[], max: number = REST_TIER_MAX): RestTier {
  const { angle, folders, linked, orphans, degree } = coreAngles(nodes, edges);
  const words = (n: GraphNode) => num(n.data?.words);
  const buckets: GraphNode[][] = Array.from({ length: REST_SECTORS }, () => []);
  for (const n of linked) buckets[sectorIndex(angle.get(n.id)!)].push(n);
  for (const b of buckets) b.sort((a, c) => (degree.get(c.id) ?? 0) - (degree.get(a.id) ?? 0) || words(c) - words(a) || cmp(a.id, c.id));
  const pages: string[] = [];
  for (let round = 0; pages.length < max; round++) {
    let took = false;
    for (const b of buckets) {
      if (pages.length >= max) break;
      if (round < b.length) {
        pages.push(b[round].id);
        took = true;
      }
    }
    if (!took) break;
  }
  return { folders: folders.map((f) => f.id), pages, orphans: orphans.filter((_, i) => i % 3 === 0).map((n) => n.id) };
}

/** Which of the REST_SECTORS angular sectors (from 12 o'clock, clockwise) an angle falls in. */
export function sectorIndex(a: number): number {
  return Math.min(REST_SECTORS - 1, Math.floor(mod(a - START, TAU) / (TAU / REST_SECTORS)));
}

export type CoreLayout = {
  /** Core-local positions: (0, 0) the disc centre, disc radius R_CORE at coreScale 1. */
  positions: Map<string, Point>;
  /** Glyph radii in the same units: pages 0.45 to 1.4, folders 2.4, orphans 0.45. */
  radius: Map<string, number>;
  angle: Map<string, number>;
  degree: Map<string, number>;
  orphans: Set<string>;
  folders: string[];
  pages: string[];
};

export const PAGE_R = { min: 0.45, max: 1.4 } as const;
export const FOLDER_R = 2.4;
export const ORPHAN_R = 0.45;

/** A page's hexagon radius by links and words. */
export function pageRadius(links: number, words: number): number {
  const s = clamp(0.65 * Math.min(1, links / 10) + 0.35 * Math.min(1, words / 800), 0, 1);
  return PAGE_R.min + (PAGE_R.max - PAGE_R.min) * s;
}

/**
 * The constellation's positions (M07 §3.2.6): radial spread on a power curve
 * of SPREAD_POWER, orphans on the rim, folder hubs inside, then recentred so
 * the centre of mass sits on the disc centre (the balance contract).
 */
export function coreLayout(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): CoreLayout {
  const { angle, folders, linked, orphans, degree } = coreAngles(nodes, edges);
  const positions = new Map<string, Point>();
  const radius = new Map<string, number>();
  const inner = R_CORE * 0.86;
  for (const n of linked) {
    const u = 0.1 + 0.9 * unit(n.id + '#r');
    positions.set(n.id, polar({ x: 0, y: 0 }, inner * Math.pow(u, SPREAD_POWER), angle.get(n.id)!));
    radius.set(n.id, pageRadius(degree.get(n.id) ?? 0, num(n.data?.words)));
  }
  for (const n of orphans) {
    positions.set(n.id, polar({ x: 0, y: 0 }, R_CORE * (0.9 + 0.06 * unit(n.id + '#o')), angle.get(n.id)!));
    radius.set(n.id, ORPHAN_R);
  }
  for (const f of folders) {
    positions.set(f.id, polar({ x: 0, y: 0 }, R_CORE * 0.3, angle.get(f.id)!));
    radius.set(f.id, FOLDER_R);
  }
  // Balance: move the centre of mass onto the disc centre, keep everything inside.
  if (positions.size) {
    let sx = 0;
    let sy = 0;
    for (const p of positions.values()) {
      sx += p.x;
      sy += p.y;
    }
    const mx = sx / positions.size;
    const my = sy / positions.size;
    const limit = R_CORE * 0.98;
    for (const [id, p] of positions) {
      let x = p.x - mx;
      let y = p.y - my;
      const r = Math.hypot(x, y);
      if (r > limit) {
        x *= limit / r;
        y *= limit / r;
      }
      positions.set(id, { x, y });
    }
  }
  return {
    positions,
    radius,
    angle,
    degree,
    orphans: new Set(orphans.map((n) => n.id)),
    folders: folders.map((f) => f.id),
    pages: [...linked, ...orphans].map((n) => n.id),
  };
}

/** Centre of mass (as a fraction of the disc radius) and per-quadrant shares of the given ids. */
export function balanceOf(positions: Map<string, Point>, ids: readonly string[]): { com: number; quadrants: [number, number, number, number] } {
  const q: [number, number, number, number] = [0, 0, 0, 0];
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const id of ids) {
    const p = positions.get(id);
    if (!p) continue;
    sx += p.x;
    sy += p.y;
    n++;
    q[Math.min(3, Math.floor(mod(Math.atan2(p.y, p.x), TAU) / (Math.PI / 2)))]++;
  }
  if (!n) return { com: 0, quadrants: q };
  return { com: Math.hypot(sx / n, sy / n) / R_CORE, quadrants: q.map((v) => v / n) as [number, number, number, number] };
}

/** Partition notes into `n` CSS-animated layers by id hash. */
export function partitionLayers(ids: readonly string[], n = 3): string[][] {
  const out: string[][] = Array.from({ length: n }, () => []);
  for (const id of ids) out[hash32(id) % n].push(id);
  return out;
}

/** The links the synapse sparks travel: `n` of them, chosen by hash (related and cites first). */
export function pickSynapses(edges: readonly GraphEdge[], n: number = SYNAPSES): GraphEdge[] {
  const key = (e: GraphEdge) => hash32(`${e.source}>${e.target}`);
  const links = edges.filter(isNoteLink).sort((a, b) => key(a) - key(b));
  const rest = edges.filter((e) => e.kind === 'member_of' && e.source.startsWith('kp:')).sort((a, b) => key(a) - key(b));
  return [...links, ...rest].slice(0, n);
}

// ---- the camera ----

export type CameraState = {
  /** The selected note (canvas coordinates); outranks everything. */
  note?: Point | null;
  /** The core is open (the dive). */
  coreOpen?: boolean;
  /** The selected org node (canvas coordinates). */
  selected?: Point | null;
  /** A department tree is focused. */
  focused?: boolean;
};

/** A zoom rect of `frac` × the canvas about c, aspect kept, clamped inside the canvas. */
export function zoomAt(c: Point, frac: number, size: Size = VIEW): Rect {
  const w = size.w * frac;
  const h = size.h * frac;
  return { x: clamp(c.x - w / 2, 0, size.w - w), y: clamp(c.y - h / 2, 0, size.h - h), w, h };
}

/** The rest and tree frame: the canvas breathing out by ZOOM.OUT_PAD on every side. */
export function homeRect(size: Size = VIEW): Rect {
  const p = ZOOM.OUT_PAD;
  return { x: -size.w * p, y: -size.h * p, w: size.w * (1 + 2 * p), h: size.h * (1 + 2 * p) };
}

/**
 * The viewBox the camera eases toward (M07 §3.2.8). Priority: selected note,
 * core dive, org selection (soft and held on the centre inside a focused
 * tree), then the rest or tree frame.
 */
export function cameraRect(s: CameraState, size: Size = VIEW): Rect {
  const c = centreOf(size);
  if (s.note) return zoomAt(s.note, ZOOM.NOTE, size);
  if (s.coreOpen) return zoomAt(c, ZOOM.CORE, size);
  if (s.selected) return s.focused ? zoomAt(c, ZOOM.NODE_SOFT, size) : zoomAt(s.selected, ZOOM.NODE, size);
  return homeRect(size);
}

/** Linear blend of two rects; t >= 1 snaps to b exactly (reduced motion uses t = 1). */
export function lerpRect(a: Rect, b: Rect, t: number): Rect {
  if (t >= 1) return { ...b };
  if (t <= 0) return { ...a };
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t };
}

/** One camera frame: ease toward the target; `done` when within epsilon (then it snaps). */
export function easeRect(current: Rect, target: Rect, ease: number, epsilon = 0.01): { rect: Rect; done: boolean } {
  const next = lerpRect(current, target, ease);
  const close = Math.abs(next.x - target.x) < epsilon && Math.abs(next.y - target.y) < epsilon && Math.abs(next.w - target.w) < epsilon && Math.abs(next.h - target.h) < epsilon;
  return close ? { rect: { ...target }, done: true } : { rect: next, done: false };
}

/** The label counter-scale (--kg-cam-k): viewBox width over canvas width. */
export function camK(rect: Rect, size: Size = VIEW): number {
  return rect.w / size.w;
}

/** A skill label in focus: over 20 characters cut to 18 plus an ellipsis. */
export function skillLabel(label: string): string {
  return label.length > SKILL_LABEL_MAX ? label.slice(0, SKILL_LABEL_CUT) + '…' : label;
}
