/**
 * Focus on one department (spec/v2/workstreams/W06-brain.md §4.2 W06-14,
 * §6.4 "Focus"). Pure and deterministic.
 *
 * The wheel turns the shortest way until the department sits at 6 o'clock,
 * then its fan unfolds upright on M07's tree bands (`DEPTH_FRAC`: core 0.86H,
 * the seat 0.76H, agents 0.50H, skills 0.28H, files 0.09H), with M07's
 * spacing rules: siblings at least 48 px apart (`MIN_BAND_GAP`, packed by
 * `packRow`), and every hop within 45 degrees of vertical. A band that can't
 * hold that in one row takes a second row above it (agents at 0.40H, skills
 * at 0.19H); if even that can't, it keeps the gap and sets `overflow`, as
 * M07 does.
 *
 * The rest of the wheel rides M07's enlarged wheel with its hub sunk below
 * the stage (`focusWheelTransform`), so the neighbours sit near the sides;
 * their fans fold toward their seats (scale 0.35, alpha 0.25). The core sits
 * on the core band, folded the same way.
 *
 * It shows up to 12 agents, all their skills, and up to 60 files.
 */
import type { GraphNode, GraphPayload, Point, Size } from '../types';
import { type BrainRadialLayout, departmentsOf, pageDepartment } from './brain-radial';
import { CONE_USE, DEPTH_FRAC, MARGIN, MAX_WORKER_GAP, MIN_BAND_GAP, TARGET_BAND_GAP, departmentOf, focusWheel, isSupportAgent, packRow, shortestTurn, wrapPi } from './knowledge';

export const FOCUS_CAPS = { agents: 12, files: 60 } as const;
export const FOLD = { scale: 0.35, alpha: 0.25 } as const;
/** Second rows, as fractions of the stage height. */
export const SECOND_ROW = { agents: 0.4, skills: 0.19 } as const;
export const FILE_PITCH = 12;
/** Ring delays of the unfold (§6.4): seat 0, agents 60, skills 120, files 180 ms. */
export const RING_DELAY = { seat: 0, agent: 60, skill: 120, file: 180 } as const;
const TAU = Math.PI * 2;
const SIX = Math.PI / 2;

export type FocusPose = { x: number; y: number; scale: number; alpha: number; delay: number };
export type FocusBranch = { from: string; to: string; kind: 'trunk' | 'limb' | 'twig' };
export type BrainFocusLayout = {
  deptId: string;
  index: number;
  size: Size;
  /** The wheel's rotation after the turn (unwrapped, radians); the turn is rotation − previous. */
  rotation: number;
  turn: number;
  /** Target pose of every node of the rest layout, plus the focused tree's extra nodes. */
  poses: Map<string, FocusPose>;
  agents: string[];
  skills: string[];
  files: string[];
  filesTotal: number;
  branches: FocusBranch[];
  rows: { kind: 'agents' | 'skills' | 'files'; y: number; ids: string[] }[];
  overflow: boolean;
  core: Point;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const slugOf = (n: GraphNode) => str(n.data?.slug) || str(n.data?.name) || n.label;
const TIER: Record<string, number> = { lead: 0, specialist: 1, worker: 2 };

/**
 * The wheel rotation that brings `seatAngle` to 6 o'clock, unwrapped to the
 * turn closest to `prev` (a tie goes `dir`): the shortest way round.
 */
export function rotationToSix(prev: number, seatAngle: number, dir: 1 | -1 = 1): number {
  const base = SIX - seatAngle;
  const k = Math.round((prev - base) / TAU);
  let best = base + k * TAU;
  for (const cand of [best - TAU, best + TAU]) {
    const db = Math.abs(cand - prev);
    const dc = Math.abs(best - prev);
    if (db < dc - 1e-9 || (Math.abs(db - dc) <= 1e-9 && Math.sign(cand - prev) === dir)) best = cand;
  }
  return best;
}

/** Steps from one focused seat to another the shortest way (M07's rule): 7 to 0 of 8 is +1. */
export function focusSteps(from: number, to: number, count: number): number {
  return shortestTurn(from, to, count);
}

type Row = { y: number; ids: string[]; xs: number[] };

/** One row of n items centred under `fromX`, M07's worker spread; fits when every hop stays within 45 degrees. */
function spreadRow(ids: string[], y: number, fromX: number, fromY: number, lo: number, hi: number): { row: Row; fits: boolean } {
  const n = ids.length;
  const dy = fromY - y;
  const gap = n > 1 ? Math.max(TARGET_BAND_GAP, Math.min(MAX_WORKER_GAP, (2 * dy * CONE_USE) / (n - 1))) : 0;
  const half = ((n - 1) * gap) / 2;
  const { xs, fits } = packRow(
    ids.map((_, i) => fromX - half + i * gap),
    TARGET_BAND_GAP,
    lo,
    hi,
  );
  const hops = xs.every((x) => Math.abs(x - fromX) <= dy + 1e-9);
  return { row: { y, ids, xs }, fits: fits && hops };
}

/** Skills on a shelf, each as near its owner's x as the 48 px gap allows (M07's packRow). */
function shelf(items: { id: string; ownerX: number; ownerY: number }[], y: number, lo: number, hi: number): { row: Row; fits: boolean } {
  const { xs, fits } = packRow(
    items.map((i) => i.ownerX),
    TARGET_BAND_GAP,
    lo,
    hi,
  );
  const hops = items.every((it, k) => Math.abs(xs[k] - it.ownerX) <= it.ownerY - y + 1e-9);
  return { row: { y, ids: items.map((i) => i.id), xs }, fits: fits && hops };
}

export type FocusInput = {
  /** The payload (the rest set, merged with `/brain/focus/{id}` extras when loaded). */
  payload: Pick<GraphPayload, 'nodes' | 'edges'>;
  rest: BrainRadialLayout;
  index: number;
  /** The wheel's rotation before this focus (0 at rest). */
  prevRotation?: number;
  dir?: 1 | -1;
};

export function brainFocus({ payload: p, rest, index, prevRotation = 0, dir = 1 }: FocusInput): BrainFocusLayout {
  const size = rest.size;
  const seat = rest.seats[index];
  const H = size.h;
  const cx = size.w / 2;
  const lo = Math.min(MARGIN, size.w * 0.1);
  const hi = size.w - lo;
  const y = { core: H * DEPTH_FRAC.core, seat: H * DEPTH_FRAC.department, agents: H * DEPTH_FRAC.worker, skills: H * DEPTH_FRAC.skill, files: H * DEPTH_FRAC.tool };
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const poses = new Map<string, FocusPose>();
  const branches: FocusBranch[] = [];
  const rows: BrainFocusLayout['rows'] = [];
  let overflow = false;
  const rotation = rotationToSix(prevRotation, seat.angle, dir);

  // The rest of the wheel: M07's sunk wheel, the focused sector facing up from the hub.
  const fw = focusWheel(size);
  const cRest = rest.centre;
  const wheel = (pt: Point, sectorAngle: number): Point => {
    const dx = pt.x - cRest.x;
    const dy = pt.y - cRest.y;
    // M07's ring 1 is 105/600 of min(W, H); this wheel's is 0.34R, so scale to land the seat on the seat band.
    const r = Math.hypot(dx, dy) * ((fw.hub.y - y.seat) / (0.34 * rest.R));
    const local = r === 0 ? 0 : wrapPi(Math.atan2(dy, dx) - sectorAngle);
    const offset = wrapPi(sectorAngle - seat.angle);
    const a = fw.stageAngle + offset * fw.squeeze + local;
    return { x: fw.hub.x + r * Math.cos(a), y: fw.hub.y + r * Math.sin(a) };
  };
  const seatPos = new Map(rest.nodes.filter((n) => n.kind === 'seat').map((n) => [n.id, wheel(n, rest.seats[n.dept].angle)]));
  const core = { x: cx, y: y.core };
  for (const n of rest.nodes) {
    if (n.dept === index) continue;
    if (n.kind === 'seat') {
      const s = seatPos.get(n.id)!;
      poses.set(n.id, { x: s.x, y: s.y, scale: 1, alpha: FOLD.alpha, delay: 0 });
    } else if (n.dept >= 0) {
      // Folded toward its own seat on the wheel.
      const s = seatPos.get(rest.seats[n.dept].id)!;
      const w = wheel(n, rest.seats[n.dept].angle);
      poses.set(n.id, { x: s.x + FOLD.scale * (w.x - s.x), y: s.y + FOLD.scale * (w.y - s.y), scale: FOLD.scale, alpha: FOLD.alpha, delay: 0 });
    } else {
      // The core, its constellation and support agents fold onto the core band.
      poses.set(n.id, { x: core.x + FOLD.scale * (n.x - cRest.x), y: core.y + FOLD.scale * (n.y - cRest.y), scale: n.kind === 'core' ? 1 : FOLD.scale, alpha: n.kind === 'core' ? 1 : FOLD.alpha, delay: 0 });
    }
  }

  // The focused tree.
  const dept = byId.get(seat.id)!;
  poses.set(seat.id, { x: cx, y: y.seat, scale: 1, alpha: 1, delay: RING_DELAY.seat });
  branches.push({ from: rest.nodes.find((n) => n.kind === 'core')?.id ?? 'core', to: seat.id, kind: 'trunk' });

  const leadId = str(dept.data?.lead_agent_id);
  const agentsAll = p.nodes
    .filter((n) => n.kind === 'agent' && !isSupportAgent(n) && departmentOf(n) === seat.id)
    .sort((a, b) => (a.id === leadId ? -1 : b.id === leadId ? 1 : 0) || (TIER[str(a.data?.tier)] ?? 3) - (TIER[str(b.data?.tier)] ?? 3) || cmp(a.label, b.label) || cmp(a.id, b.id));
  const agents = agentsAll.slice(0, FOCUS_CAPS.agents);
  const ordered = agents.slice(1);
  if (agents.length) ordered.splice(Math.floor(ordered.length / 2), 0, agents[0]);
  const ids = ordered.map((a) => a.id);
  const agentX = new Map<string, number>();
  const agentY = new Map<string, number>();
  let agentRows: Row[];
  const one = spreadRow(ids, y.agents, cx, y.seat, lo, hi);
  if (one.fits || ids.length < 2) agentRows = [one.row];
  else {
    const a = spreadRow(
      ids.filter((_, i) => i % 2 === 0),
      y.agents,
      cx,
      y.seat,
      lo,
      hi,
    );
    const b = spreadRow(
      ids.filter((_, i) => i % 2 === 1),
      H * SECOND_ROW.agents,
      cx,
      y.seat,
      lo,
      hi,
    );
    agentRows = [a.row, b.row];
    if (!a.fits || !b.fits) overflow = true;
  }
  for (const row of agentRows) {
    row.ids.forEach((id, i) => {
      agentX.set(id, row.xs[i]);
      agentY.set(id, row.y);
      poses.set(id, { x: row.xs[i], y: row.y, scale: 1, alpha: 1, delay: RING_DELAY.agent });
      branches.push({ from: seat.id, to: id, kind: 'limb' });
    });
    rows.push({ kind: 'agents', y: row.y, ids: row.ids });
  }
  // "+N" hides when every agent shows; otherwise it ends the first row.
  const moreId = `more:${seat.id}`;
  if (rest.nodes.some((n) => n.id === moreId)) {
    // The true count (data.agents) when the server capped the payload, as brain-radial counts it.
    const hidden = Math.max(agentsAll.length, num(dept.data?.agents, agentsAll.length)) - agents.length;
    const r0 = agentRows[0];
    const lastX = r0 && r0.xs.length ? r0.xs[r0.xs.length - 1] + MIN_BAND_GAP : cx;
    poses.set(moreId, { x: Math.min(hi, lastX), y: y.agents, scale: hidden > 0 ? 1 : 0, alpha: hidden > 0 ? 1 : 0, delay: RING_DELAY.agent });
  }

  // Skills: every skill of a shown agent, once, at its primary owner (first owner by slug).
  const owners = new Map<string, string[]>();
  for (const e of p.edges) {
    if (e.kind !== 'uses_skill' || !agentX.has(e.source)) continue;
    if (!owners.has(e.target)) owners.set(e.target, []);
    owners.get(e.target)!.push(e.source);
  }
  for (const n of p.nodes) {
    if (n.kind !== 'skill') continue;
    const declared = n.data?.used_by;
    if (!Array.isArray(declared)) continue;
    for (const v of declared) {
      if (typeof v !== 'string' || !agentX.has(v)) continue;
      if (!owners.has(n.id)) owners.set(n.id, []);
      if (!owners.get(n.id)!.includes(v)) owners.get(n.id)!.push(v);
    }
  }
  const skillItems = [...owners.entries()]
    .filter(([id]) => byId.get(id)?.kind === 'skill')
    .map(([id, os]) => {
      const owner = [...os].sort((a, b) => cmp(slugOf(byId.get(a)!), slugOf(byId.get(b)!)) || cmp(a, b))[0];
      return { id, owner, ownerX: agentX.get(owner)!, ownerY: agentY.get(owner)! };
    })
    .sort((a, b) => a.ownerX - b.ownerX || cmp(slugOf(byId.get(a.id)!), slugOf(byId.get(b.id)!)) || cmp(a.id, b.id));
  if (skillItems.length) {
    // One shelf when it holds; else the owners' rows split them (the second
    // agent row's skills go up to the second shelf), else they alternate.
    const single = shelf(skillItems, y.skills, lo, hi);
    const upper = agentRows.length > 1 ? H * SECOND_ROW.agents : null;
    const split = (pred: (s: (typeof skillItems)[number], i: number) => boolean) => [
      shelf(
        skillItems.filter((s, i) => !pred(s, i)),
        y.skills,
        lo,
        hi,
      ),
      shelf(
        skillItems.filter((s, i) => pred(s, i)),
        H * SECOND_ROW.skills,
        lo,
        hi,
      ),
    ];
    let shelves = [single];
    if (!single.fits) {
      shelves = upper !== null ? split((s) => s.ownerY === upper) : split((_, i) => i % 2 === 1);
      if (shelves.some((x) => !x.fits) && upper !== null) {
        const alt = split((_, i) => i % 2 === 1);
        if (alt.every((x) => x.fits)) shelves = alt;
      }
    }
    shelves = shelves.filter((x) => x.row.ids.length);
    if (shelves.some((s) => !s.fits)) overflow = true;
    const ownerOf = new Map(skillItems.map((s) => [s.id, s.owner]));
    for (const s of shelves) {
      s.row.ids.forEach((id, i) => {
        poses.set(id, { x: s.row.xs[i], y: s.row.y, scale: 1, alpha: 1, delay: RING_DELAY.skill });
        branches.push({ from: ownerOf.get(id)!, to: id, kind: 'twig' });
      });
      rows.push({ kind: 'skills', y: s.row.y, ids: s.row.ids });
    }
  }

  // Files: the mapped subtree, most-linked first, up to 60, in rows at the top band.
  const filesAll = p.nodes
    .filter((n) => n.kind === 'knowledge_page' && pageDepartment(n) === seat.id)
    .sort((a, b) => num(b.data?.degree) - num(a.data?.degree) || cmp(str(b.data?.modified_at), str(a.data?.modified_at)) || cmp(a.id, b.id));
  const files = filesAll.slice(0, FOCUS_CAPS.files);
  const perRow = Math.max(1, Math.floor((hi - lo) / FILE_PITCH) + 1);
  for (let start = 0, r = 0; start < files.length; start += perRow, r++) {
    const chunk = files.slice(start, start + perRow);
    const rowY = y.files - r * FILE_PITCH;
    const w = (chunk.length - 1) * FILE_PITCH;
    chunk.forEach((f, i) => poses.set(f.id, { x: cx - w / 2 + i * FILE_PITCH, y: rowY, scale: 1, alpha: 1, delay: RING_DELAY.file }));
    rows.push({ kind: 'files', y: rowY, ids: chunk.map((f) => f.id) });
  }
  // Rest-layout files of this department that the focus doesn't show fade out where they are.
  const shownFiles = new Set(files.map((f) => f.id));
  for (const n of rest.nodes) {
    if (n.dept !== index || poses.has(n.id)) continue;
    poses.set(n.id, { x: n.x, y: n.y, scale: n.kind === 'file' && !shownFiles.has(n.id) ? 0.6 : 1, alpha: 0, delay: 0 });
  }

  return {
    deptId: seat.id,
    index,
    size,
    rotation,
    turn: rotation - prevRotation,
    poses,
    agents: ids,
    skills: skillItems.map((s) => s.id),
    files: files.map((f) => f.id),
    filesTotal: filesAll.length,
    branches,
    rows,
    overflow,
    core,
  };
}

/** Departments of a payload, for callers that only hold the payload. */
export const focusDepartments = departmentsOf;
