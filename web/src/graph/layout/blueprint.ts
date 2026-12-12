import type { GraphNode, Rect } from '../types';

/**
 * The Blueprint hierarchy layout (W08-05, W08 §4.1), top-down as in Brody's
 * GladOS Blueprint (`lib/blueprint/hierarchy-layout.ts`, whose numbers it
 * reuses). A pure function of the compiled graph and what is open.
 *
 * From the top: the operator (the owner's person node); the workspace
 * container (its hero card, Conductor as the routing diamond, the
 * departments on one bus row, then a second row of groups: Skills, People,
 * Unassigned agents); then each machine container (This install, then the
 * computers by name); then Cloud. Every container is centred on one spine
 * (x = 0), every box's top-left sits on the 24-unit grid, and a row wraps
 * before it passes 2,600 units.
 *
 * Group widths never depend on how many things a group holds (two columns,
 * always), so a new thing makes its own group taller and moves no other
 * group sideways; only rows below it move down, all by the same amount.
 */
export type BpContainer = {
  id: string;
  kind: string;
  label: string;
  members: string[];
  node_id?: string | null;
  order?: number | null;
};
export type BpGroup = {
  id: string;
  label: string;
  container_id: string;
  parent_id: string | null;
  level: number;
  kind_filter: string[];
  node_id: string | null;
  members: string[];
  unavailable: string | null;
};

export type BlueprintLayoutInput = {
  containers: BpContainer[];
  groups: BpGroup[];
  /** The nodes that are drawn (hidden kinds already removed). */
  nodes: Pick<GraphNode, 'id' | 'kind'>[];
  /** Whether a group is open. */
  isOpen: (g: BpGroup) => boolean;
  /** meta.operator_id: drawn as a tile above the workspace, and left out of People. */
  operatorId?: string | null;
  /** Conductor (the agent with a pillar edge from the core): the routing diamond, left out of its group. */
  routerId?: string | null;
};

export type Shape = 'card' | 'compact' | 'hero' | 'operator' | 'diamond';
export type PlacedNode = Rect & { shape: Shape };
export type PlacedGroup = {
  id: string;
  rect: Rect;
  header: Rect;
  open: boolean;
  depth: number;
  /** Things inside it (and its child groups), heads of child groups included. */
  count: number;
  /** Its things are compact cards (a group nested in another frame). */
  compact: boolean;
  container: string;
  /** Where "Source unavailable: …" is written, when its source failed. */
  note: Rect | null;
};
export type PlacedContainer = {
  id: string;
  kind: string;
  rect: Rect;
  header: Rect;
};
export type BlueprintLayout = {
  containers: Map<string, PlacedContainer>;
  groups: Map<string, PlacedGroup>;
  /** Things drawn as cards inside open groups. */
  nodes: Map<string, PlacedNode>;
  /** The spine's glyphs: the operator tile, the workspace hero, the routing diamond. */
  glyphs: Map<string, PlacedNode>;
  /** Heading nodes (a department, a machine) and the header that draws them. */
  heads: Map<string, Rect>;
  /** Where each drawn node is drawn or collapsed into: its own box, else its nearest drawn group box. */
  anchor: Map<string, { rect: Rect; via: string }>;
  /** Each drawn node's enclosing boxes, innermost first (group ids, then its container id). */
  within: Map<string, string[]>;
  /** The departments' bus row (the routing diamond's targets), when there is one. */
  bus: { ids: string[]; top: number } | null;
  /** Every row's width, for the 2,600 rule. */
  rowWidths: number[];
  /** Fit top: the operator and the workspace container. */
  top: Rect;
  bounds: Rect;
};

export const GRID = 24;
/**
 * The spine's x. 8 puts the operator tile (112) and the hero (400) on the grid
 * with their centres on it; the 92-unit diamond centres on it too, so its own
 * left edge is the one box off the grid.
 */
export const SPINE = 8;
export const snap = (v: number) => Math.round(v / GRID) * GRID;
const snapUp = (v: number) => Math.ceil(v / GRID) * GRID;

export const BP = {
  GRID,
  CARD: { w: 264, h: 80 },
  COMPACT: { w: 216, h: 60 },
  HERO: { w: 400, h: 108 },
  OPERATOR: { w: 112, h: 112 },
  DIAMOND: { w: 92, h: 92 },
  /** A collapsed group, and the smallest frame. */
  GROUP: { w: 312, h: 84 },
  /** Cells 16 apart across and 14 down in GladOS; on the grid that is a 288 and 96 pitch (72 for compact rows). */
  PITCH: { card: { x: 288, y: 96 }, compact: { x: 240, y: 72 } },
  COLS: 2,
  FRAME_PAD: 24,
  FRAME_HEAD: 52,
  /** Where a frame's things start below its top (the head, then 16). */
  FRAME_BODY: 72,
  EMPTY_INNER: 216,
  CONT_PAD: 32,
  CONT_HEAD: 84,
  CONT_GAP: 96,
  ROW_GAP: 48,
  /** A row's items sit 48 apart. */
  ITEM_GAP: 48,
  /** Nested frames sit 24 apart. */
  NEST_GAP: 24,
  MAX_ROW: 2600,
  /** The diamond and the operator carry their label under them. */
  LABEL: 40,
  MIN_INNER: 864,
} as const;

type Measured = {
  id: string;
  w: number;
  h: number;
  kind: 'frame' | 'group-card' | 'glyph';
  shape?: Shape;
  group?: BpGroup;
  open?: boolean;
  compact?: boolean;
};

/** Rows of boxes, wrapped so none passes `max`. */
function wrap<T extends { w: number }>(items: T[], gap: number, max: number): T[][] {
  const rows: T[][] = [];
  let cur: T[] = [];
  let w = 0;
  for (const it of items) {
    if (cur.length && w + gap + it.w > max) {
      rows.push(cur);
      cur = [];
      w = 0;
    }
    w += (cur.length ? gap : 0) + it.w;
    cur.push(it);
  }
  if (cur.length) rows.push(cur);
  return rows;
}
const rowWidth = (r: { w: number }[], gap: number) => r.reduce((s, b) => s + b.w, 0) + Math.max(0, r.length - 1) * gap;

export function layoutBlueprintHierarchy(input: BlueprintLayoutInput): BlueprintLayout {
  const drawn = new Set(input.nodes.map((n) => n.id));
  const operator = input.operatorId && drawn.has(input.operatorId) ? input.operatorId : null;
  const router = input.routerId && drawn.has(input.routerId) ? input.routerId : null;
  const groupById = new Map(input.groups.map((g) => [g.id, g]));
  const kids = new Map<string, BpGroup[]>();
  const tops = new Map<string, BpGroup[]>();
  for (const g of input.groups) {
    if (g.parent_id && groupById.has(g.parent_id)) kids.set(g.parent_id, [...(kids.get(g.parent_id) ?? []), g]);
    else tops.set(g.container_id, [...(tops.get(g.container_id) ?? []), g]);
  }
  const heads = new Set<string>();
  for (const g of input.groups) if (g.node_id) heads.add(g.node_id);
  for (const c of input.containers) if (c.node_id) heads.add(c.node_id);
  const glyphIds = new Set([operator, router].filter((x): x is string => !!x));
  const thingsOf = (g: BpGroup) => g.members.filter((m) => drawn.has(m) && !heads.has(m) && !glyphIds.has(m));

  const out: BlueprintLayout = {
    containers: new Map(),
    groups: new Map(),
    nodes: new Map(),
    glyphs: new Map(),
    heads: new Map(),
    anchor: new Map(),
    within: new Map(),
    bus: null,
    rowWidths: [],
    top: { x: 0, y: 0, w: 0, h: 0 },
    bounds: { x: 0, y: 0, w: 0, h: 0 },
  };

  /** A group is drawn unless the glyphs took everything it held. */
  const shown = (g: BpGroup) => !(g.members.length > 0 && g.members.every((m) => glyphIds.has(m)) && !kids.get(g.id)?.length && !g.unavailable && !g.node_id);
  const kidsOf = (g: BpGroup) => (kids.get(g.id) ?? []).filter(shown);

  /** The frame's body, top to bottom: the things' grid, the note, the rows of child frames. Returns its bottom below the frame's top. */
  const body = (things: number, cell: { w: number; h: number }, pitch: { x: number; y: number }, note: boolean, rows: Measured[][]): number => {
    let cy: number = BP.FRAME_BODY;
    let bottom: number = BP.FRAME_BODY;
    if (things) {
      bottom = cy + (Math.ceil(things / BP.COLS) - 1) * pitch.y + cell.h;
      cy = bottom + BP.NEST_GAP;
    }
    if (note) {
      bottom = cy + cell.h;
      cy = bottom + BP.NEST_GAP;
    }
    for (const row of rows) {
      cy = snapUp(cy);
      bottom = cy + Math.max(...row.map((b) => b.h));
      cy = bottom + BP.NEST_GAP;
    }
    return bottom;
  };

  // ---- measure ----
  const measure = (g: BpGroup, depth: number): Measured => {
    const open = input.isOpen(g);
    if (!open)
      return {
        id: g.id,
        ...BP.GROUP,
        kind: 'group-card',
        group: g,
        open: false,
      };
    const compact = depth >= 1;
    const cell = compact ? BP.COMPACT : BP.CARD;
    const pitch = compact ? BP.PITCH.compact : BP.PITCH.card;
    const things = thingsOf(g);
    const gridW = things.length ? (BP.COLS - 1) * pitch.x + cell.w : 0;
    const ms = kidsOf(g).map((c) => measure(c, depth + 1));
    const rows = wrap(ms, BP.NEST_GAP, BP.MAX_ROW - 2 * BP.FRAME_PAD);
    const kidsW = Math.max(0, ...rows.map((r) => rowWidth(r, BP.NEST_GAP)));
    const inner = Math.max(gridW, kidsW, (things.length === 0 && ms.length === 0) || g.unavailable ? BP.EMPTY_INNER : 0);
    const w = Math.max(BP.GROUP.w, snapUp(inner + 2 * BP.FRAME_PAD));
    const h = Math.max(BP.GROUP.h, snapUp(body(things.length, cell, pitch, !!g.unavailable, rows) + BP.FRAME_PAD));
    return { id: g.id, w, h, kind: 'frame', group: g, open: true, compact };
  };

  // ---- place ----
  const anchorAt = (id: string, rect: Rect, via: string, chain: string[]) => {
    out.anchor.set(id, { rect, via });
    out.within.set(id, chain);
  };
  const countIn = (g: BpGroup): number => thingsOf(g).length + kidsOf(g).reduce((s, c) => s + countIn(c) + (c.node_id && drawn.has(c.node_id) ? 1 : 0), 0);

  /** Places a measured group (and everything in it) with its top-left at x, y. */
  const placeGroup = (m: Measured, x: number, y: number, depth: number, chain: string[]) => {
    const g = m.group!;
    const rect: Rect = { x, y, w: m.w, h: m.h };
    const header: Rect = m.open ? { x, y, w: m.w, h: BP.FRAME_HEAD } : rect;
    const inside = [g.id, ...chain];
    const compact = !!m.compact;
    const cell = compact ? BP.COMPACT : BP.CARD;
    const pitch = compact ? BP.PITCH.compact : BP.PITCH.card;
    let note: Rect | null = null;
    if (g.node_id && drawn.has(g.node_id)) {
      out.heads.set(g.node_id, header);
      anchorAt(g.node_id, header, m.open ? g.node_id : g.id, chain);
    }
    if (m.open) {
      let cy = y + BP.FRAME_BODY;
      const things = thingsOf(g);
      things.forEach((id, i) => {
        const r: PlacedNode = {
          x: x + BP.FRAME_PAD + (i % BP.COLS) * pitch.x,
          y: cy + Math.floor(i / BP.COLS) * pitch.y,
          ...cell,
          shape: compact ? 'compact' : 'card',
        };
        out.nodes.set(id, r);
        anchorAt(id, r, id, inside);
      });
      if (things.length) cy += (Math.ceil(things.length / BP.COLS) - 1) * pitch.y + cell.h + BP.NEST_GAP;
      if (g.unavailable) {
        note = {
          x: x + BP.FRAME_PAD,
          y: cy,
          w: m.w - 2 * BP.FRAME_PAD,
          h: cell.h,
        };
        cy += cell.h + BP.NEST_GAP;
      }
      const ms = kidsOf(g).map((c) => measure(c, depth + 1));
      for (const row of wrap(ms, BP.NEST_GAP, BP.MAX_ROW - 2 * BP.FRAME_PAD)) {
        let cx = x + BP.FRAME_PAD;
        for (const c of row) {
          placeGroup(c, cx, snapUp(cy), depth + 1, inside);
          cx += c.w + BP.NEST_GAP;
        }
        cy = snapUp(cy) + Math.max(...row.map((b) => b.h)) + BP.NEST_GAP;
      }
    } else {
      // Collapsed: everything inside anchors on this box.
      const close = (h: BpGroup) => {
        for (const id of thingsOf(h)) anchorAt(id, rect, g.id, inside);
        for (const c of kidsOf(h)) {
          if (c.node_id && drawn.has(c.node_id)) anchorAt(c.node_id, rect, g.id, inside);
          close(c);
        }
      };
      close(g);
    }
    out.groups.set(g.id, {
      id: g.id,
      rect,
      header,
      open: !!m.open,
      depth,
      count: countIn(g),
      compact,
      container: g.container_id,
      note,
    });
  };

  /** Lays rows of measured boxes centred on the spine from y; returns the bottom. */
  const placeRows = (rows: Measured[][], y: number, containerId: string, onRow?: (row: Measured[], top: number) => void): number => {
    let cy = y;
    for (const row of rows) {
      const w = rowWidth(row, BP.ITEM_GAP);
      out.rowWidths.push(w);
      let cx = snap(SPINE - w / 2);
      const rh = Math.max(...row.map((b) => b.h + (b.kind === 'glyph' && (b.shape === 'diamond' || b.shape === 'operator') ? BP.LABEL : 0)));
      for (const b of row) {
        if (b.kind === 'glyph') {
          const r: PlacedNode = {
            x: b.shape === 'diamond' ? SPINE - b.w / 2 : snap(SPINE - b.w / 2),
            y: cy,
            w: b.w,
            h: b.h,
            shape: b.shape!,
          };
          out.glyphs.set(b.id, r);
          anchorAt(b.id, r, b.id, [containerId]);
        } else placeGroup(b, cx, cy, 0, [containerId]);
        cx += b.w + BP.ITEM_GAP;
      }
      onRow?.(row, cy);
      cy = snapUp(cy + rh + BP.ROW_GAP);
    }
    return rows.length ? cy - BP.ROW_GAP : y;
  };

  const ordered = [...input.containers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  let y = 0;
  if (operator) {
    const r: PlacedNode = {
      x: snap(SPINE - BP.OPERATOR.w / 2),
      y: 0,
      ...BP.OPERATOR,
      shape: 'operator',
    };
    out.glyphs.set(operator, r);
    anchorAt(operator, r, operator, []);
    y = snapUp(BP.OPERATOR.h + BP.LABEL + BP.CONT_GAP);
  }
  const placed: PlacedContainer[] = [];
  for (const c of ordered) {
    const top = tops.get(c.id) ?? [];
    const rows: Measured[][] = [];
    let busRows: Measured[][] = [];
    if (c.kind === 'workspace') {
      if (c.node_id && drawn.has(c.node_id)) rows.push([{ id: c.node_id, ...BP.HERO, kind: 'glyph', shape: 'hero' }]);
      if (router) rows.push([{ id: router, ...BP.DIAMOND, kind: 'glyph', shape: 'diamond' }]);
      // The departments group dissolves: its departments form the bus row, the rest go to the second row.
      const deptRoot = top.find((g) => g.id === 'group:departments');
      const depts = deptRoot ? kidsOf(deptRoot).filter((g) => g.id !== 'group:unassigned') : [];
      const unassigned = deptRoot ? kidsOf(deptRoot).find((g) => g.id === 'group:unassigned') : undefined;
      const busItems = depts.map((g) => measure(g, 0));
      if (deptRoot && busItems.length === 0 && deptRoot.unavailable) busItems.push({ ...measureAsFrame(deptRoot), group: deptRoot });
      const second = [
        ...top.filter((g) => g.id !== 'group:departments' && shown(g)),
        ...(unassigned && (thingsOf(unassigned).length > 0 || kidsOf(unassigned).length > 0 || unassigned.unavailable) ? [unassigned] : []),
      ]
        .sort((a, b) => rank(a.id) - rank(b.id))
        .map((g) => measure(g, 0));
      busRows = wrap(busItems, BP.ITEM_GAP, BP.MAX_ROW);
      rows.push(...busRows, ...wrap(second, BP.ITEM_GAP, BP.MAX_ROW));
    } else {
      rows.push(
        ...wrap(
          top.filter(shown).map((g) => measure(g, 0)),
          BP.ITEM_GAP,
          BP.MAX_ROW,
        ),
      );
    }
    const widest = Math.max(BP.MIN_INNER, ...rows.map((r) => rowWidth(r, BP.ITEM_GAP)));
    const w = snapUp(widest + 2 * BP.CONT_PAD);
    const x = snap(SPINE - w / 2);
    const header: Rect = { x, y, w, h: BP.CONT_HEAD };
    const bottom = placeRows(rows, snapUp(y + BP.CONT_HEAD + BP.CONT_PAD), c.id, (row, rowTop) => {
      if (!busRows.includes(row)) return;
      const ids = row.map((b) => b.group?.node_id ?? b.id).filter((id) => out.anchor.has(id) || out.groups.has(id));
      out.bus = out.bus ? { ids: [...out.bus.ids, ...ids], top: out.bus.top } : { ids, top: rowTop };
    });
    const h = snapUp(Math.max(bottom, y + BP.CONT_HEAD) + BP.CONT_PAD - y);
    const pc: PlacedContainer = {
      id: c.id,
      kind: c.kind,
      rect: { x, y, w, h },
      header,
    };
    out.containers.set(c.id, pc);
    placed.push(pc);
    if (c.node_id && drawn.has(c.node_id) && !out.glyphs.has(c.node_id)) {
      out.heads.set(c.node_id, header);
      anchorAt(c.node_id, header, c.node_id, []);
    }
    y = snapUp(y + h + BP.CONT_GAP);
  }
  // Workspace-level things with no drawn group (a node whose group was hidden) are not anchored: no edges reach them.

  const all = [...placed.map((p) => p.rect), ...[...out.glyphs.values()]];
  out.bounds = union(all) ?? {
    x: -BP.MIN_INNER / 2,
    y: 0,
    w: BP.MIN_INNER,
    h: BP.CONT_HEAD,
  };
  const ws = placed.find((p) => p.kind === 'workspace');
  const opRect = operator ? out.glyphs.get(operator)! : null;
  out.top = union([opRect, ws?.rect].filter((r): r is Rect => !!r)) ?? out.bounds;
  return out;
}

/** An open frame's size for a group with only its note (a failed departments source). */
function measureAsFrame(g: BpGroup): Measured {
  return {
    id: g.id,
    w: snapUp(BP.EMPTY_INNER + 2 * BP.FRAME_PAD),
    h: snapUp(BP.FRAME_BODY + BP.CARD.h + BP.FRAME_PAD),
    kind: 'frame',
    open: true,
    compact: false,
  };
}

/** The second row's order: Skills, People, Unassigned agents, then the rest as compiled. */
function rank(id: string): number {
  return id === 'group:skills' ? 0 : id === 'group:people' ? 1 : id === 'group:unassigned' ? 2 : 3;
}

/** Disclosure (§3.4): level 1 shows containers with their top groups shut; level 2 opens groups of level 2 or less; level 3 opens everything. A click on a group flips it. */
export function isOpenAt(level: number, g: Pick<BpGroup, 'id' | 'level'>, toggled: ReadonlySet<string>): boolean {
  const base = level >= 3 ? true : level <= 1 ? false : g.level <= 2;
  return toggled.has(g.id) ? !base : base;
}

/** The rect that holds every rect given (fit all, fit top). */
export function union(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Do two rects overlap (touching edges do not)? */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Does `outer` hold `inner` (edges may touch)? */
export function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}
