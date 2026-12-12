/**
 * The Skills tree's radial layout (W07 §5.1), from Brody's GladOS
 * `SkillHierarchy` geometry. Pure: no DOM.
 *
 * Positions are computed in a 1,200-unit scene, then the tree's bounding
 * box is fitted uniformly into the card's inner box (the card less 24 px),
 * centred. On screen a leaf's radius is never below 2.5 px.
 * - Domains: by count then name, domain i at `(i/N)·2π − π/2` on an ellipse
 *   rx 236, ry 150.
 * - Groups: by count then name, fanned across `min(2.2, 0.46·G)` rad round
 *   the domain's angle, group k at `112 + (k mod 2)·22`, y scaled by 0.82.
 * - Leaves: concentric rings round their group from radius 54, stepping 42,
 *   at least 36 apart, each ring at most 2.4 rad round the group's outward
 *   angle, y scaled by 0.82. Dependency depth pushes a leaf a ring out.
 * - New in this version: when two leaves of different groups come within
 *   2r + 3 px, the later group's ring start grows by 12 units until clear.
 *
 * The focus and isolate poses (§5.5) are here too, so the page and the
 * tests share one geometry.
 */
import type { Size } from '../types';
import type { SkillsHierarchy } from './skills-group';

export type TreeKind = 'core' | 'seat' | 'group' | 'leaf';
export type LaidNode = {
  id: string;
  kind: TreeKind;
  /** Card px from the card's top left. */
  x: number;
  y: number;
  /** Glyph radius, px. */
  r: number;
  parent: string | null;
  /** Seat index (-1 for the core). */
  seat: number;
  /** Group index within the seat (-1 for the core and seats). */
  group: number;
  label: string;
  count: number;
  /** Outward angle (rad), for labels. */
  out: number;
  /** Not drawn in this layout (a column's "+N more" holds it). */
  hidden: boolean;
};
export type MoreMark = { seat: number; n: number; x: number; y: number; w: number };
export type SkillsTreeLayout = {
  mode: 'radial' | 'columns';
  size: Size;
  /** Scene units to px (radial); 1 for columns. */
  k: number;
  nodes: LaidNode[];
  index: Map<string, number>;
  /** Columns that ended in "+N more". */
  more: MoreMark[];
  /** Columns: each seat's column box (for the header labels). */
  columns: { seat: number; x: number; y: number; w: number; h: number }[];
};

export type LayoutPref = 'auto' | 'radial' | 'columns';
/** Columns above this many leaves in `auto` (W07 §5.2, §12). */
export const COLUMNS_ABOVE = 200;
/** Below this card width the layout is always columns (W07-21). */
export const PHONE_W = 600;

export function pickLayout(pref: LayoutPref, leaves: number, cardW: number): 'radial' | 'columns' {
  if (cardW < PHONE_W) return 'columns';
  if (pref === 'radial' || pref === 'columns') return pref;
  return leaves > COLUMNS_ABOVE ? 'columns' : 'radial';
}

export const PAD = 24;
export const GLYPH = { core: 5, seat: 6, group: 3.5, leafScene: 3.9, leafMin: 2.5 } as const;
const R = { rx: 236, ry: 150, group: 112, groupAlt: 22, squash: 0.82, ring0: 54, ringStep: 42, gap: 36, spread: 2.4, grow: 12 } as const;
/** Never scale the scene up past this (a small library stays at GladOS's size). */
const K_MAX = 1;
const MAX_PASSES = 12;
const MAX_GROWS = 200;

export const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Leaf radius on screen at scale k. */
export function leafRadius(k: number): number {
  return Math.max(GLYPH.leafMin, GLYPH.leafScene * k);
}

/**
 * Leaf slots round a group (GladOS `leafPositions`, compact): rings from
 * `ring0`, each holding as many as its arc spaces 36 apart. `depths` (sorted
 * ascending) pushes each depth level to start at least that many rings out.
 */
export function leafRing(depths: readonly number[], ga: number, gx: number, gy: number, ring0: number = R.ring0): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const count = depths.length;
  let ring = 0;
  let at = 0;
  while (at < count) {
    const d = depths[at];
    if (ring < d) ring = d;
    // How many leaves of this depth level start here.
    let level = 0;
    while (at + level < count && depths[at + level] === d) level++;
    let placed = 0;
    while (placed < level) {
      const radius = ring0 + ring * R.ringStep;
      const k = Math.min(Math.floor((radius * R.spread) / R.gap) + 1, level - placed);
      const spread = k === 1 ? 0 : ((k - 1) * R.gap) / radius;
      for (let m = 0; m < k; m++) {
        const la = ga + (k === 1 ? 0 : (m / (k - 1) - 0.5) * spread);
        out.push({ x: gx + Math.cos(la) * radius, y: gy + Math.sin(la) * radius * R.squash });
      }
      placed += k;
      ring++;
    }
    at += level;
  }
  return out;
}

/**
 * The radial layout of a hierarchy in a card of `size` (W07-01).
 * Deterministic: the hierarchy's own order (count, then name) fixes every position.
 */
export function skillsRadial(h: SkillsHierarchy, size: Size): SkillsTreeLayout {
  const seats = h.seats;
  const N = seats.length;
  const nodes: LaidNode[] = [];
  nodes.push({ id: 'core', kind: 'core', x: 0, y: 0, r: GLYPH.core, parent: null, seat: -1, group: -1, label: h.caption, count: h.leaves, out: -Math.PI / 2, hidden: false });
  // Flat lists in tree order: seats, groups, leaves.
  const seatAng: number[] = [];
  const groupRef: { seat: number; group: number; ang: number; gx: number; gy: number; depths: number[]; first: number }[] = [];
  seats.forEach((s, i) => {
    const ang = N === 0 ? 0 : (i / N) * Math.PI * 2 - Math.PI / 2;
    seatAng.push(ang);
    const sx = Math.cos(ang) * R.rx;
    const sy = Math.sin(ang) * R.ry;
    nodes.push({ id: s.id, kind: 'seat', x: sx, y: sy, r: GLYPH.seat, parent: 'core', seat: i, group: -1, label: s.name, count: s.count, out: ang, hidden: false });
    const G = s.groups.length;
    const gSpread = Math.min(2.2, 0.46 * G);
    s.groups.forEach((g, k) => {
      const ga = ang + (G === 1 ? 0 : (k / (G - 1) - 0.5) * gSpread);
      const gr = R.group + (k % 2) * R.groupAlt;
      const gx = sx + Math.cos(ga) * gr;
      const gy = sy + Math.sin(ga) * gr * R.squash;
      nodes.push({ id: g.id, kind: 'group', x: gx, y: gy, r: GLYPH.group, parent: s.id, seat: i, group: k, label: g.name, count: g.leaves.length, out: ga, hidden: false });
      groupRef.push({ seat: i, group: k, ang: ga, gx, gy, depths: g.leaves.map((l) => l.depth), first: -1 });
    });
  });
  // Leaves, placed after every seat and group so the instance order is core, seats and groups, leaves.
  const leafGroup: number[] = [];
  groupRef.forEach((gr, gi) => {
    gr.first = nodes.length;
    const g = seats[gr.seat].groups[gr.group];
    g.leaves.forEach((l) => {
      nodes.push({ id: l.id, kind: 'leaf', x: 0, y: 0, r: 0, parent: g.id, seat: gr.seat, group: gr.group, label: l.name, count: 0, out: gr.ang, hidden: false });
      leafGroup.push(gi);
    });
  });

  const nLeaves = leafGroup.length;
  const extra = new Float64Array(groupRef.length);
  const place = (gi: number) => {
    const gr = groupRef[gi];
    const pos = leafRing(gr.depths, gr.ang, gr.gx, gr.gy, R.ring0 + extra[gi]);
    for (let j = 0; j < pos.length; j++) {
      const n = nodes[gr.first + j];
      n.x = pos[j].x;
      n.y = pos[j].y;
    }
  };
  for (let gi = 0; gi < groupRef.length; gi++) place(gi);

  const inner = { w: Math.max(1, size.w - 2 * PAD), h: Math.max(1, size.h - 2 * PAD) };
  const fit = () => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    // Glyph radii are px, not scene units: keep the biggest glyph inside the inner box.
    const k0 = Math.min(K_MAX, inner.w / bw, inner.h / bh);
    const m = Math.max(GLYPH.seat, leafRadius(k0)) + 0.5;
    const k = Math.min(K_MAX, Math.max(1, inner.w - 2 * m) / bw, Math.max(1, inner.h - 2 * m) / bh);
    return { k: Math.max(1e-3, k), cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  };

  // The overlap fix: group by group in tree order, a group whose leaves come
  // within 2r + 3 px of an earlier group's grows its ring start by 12 units
  // until they clear (the later group moves). The fit shrinks as groups grow,
  // so the pass repeats at the new scale until nothing moves.
  let f = fit();
  for (let pass = 0; pass < MAX_PASSES && nLeaves > 1; pass++) {
    const minD = (2 * leafRadius(f.k) + 3) / f.k;
    const grid = new LeafGrid(minD);
    let moved = false;
    for (let gi = 0; gi < groupRef.length; gi++) {
      const gr = groupRef[gi];
      const n = gr.depths.length;
      for (let tries = 0; tries < MAX_GROWS && grid.hits(nodes, gr.first, n); tries++) {
        extra[gi] += R.grow;
        place(gi);
        moved = true;
      }
      grid.add(nodes, gr.first, n);
    }
    f = fit();
    if (!moved) break;
  }

  // Into the card: uniform scale, centred, rounded to 2 decimals.
  const cxCard = size.w / 2;
  const cyCard = size.h / 2;
  const lr = leafRadius(f.k);
  for (const n of nodes) {
    n.x = r2(cxCard + (n.x - f.cx) * f.k);
    n.y = r2(cyCard + (n.y - f.cy) * f.k);
    if (n.kind === 'leaf') n.r = lr;
  }
  return { mode: 'radial', size, k: f.k, nodes, index: new Map(nodes.map((n, i) => [n.id, i])), more: [], columns: [] };
}

/** A spatial hash of placed leaves (cell = the clearance), for the overlap fix. */
class LeafGrid {
  private cells = new Map<number, number[]>();
  constructor(private readonly d: number) {}
  private key(cx: number, cy: number) {
    return cx * 73856093 + cy * 19349663;
  }
  /** Does any leaf in [first, first + n) come within d of a leaf already added? */
  hits(nodes: LaidNode[], first: number, n: number): boolean {
    for (let j = 0; j < n; j++) {
      const p = nodes[first + j];
      const cx = Math.floor(p.x / this.d);
      const cy = Math.floor(p.y / this.d);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = this.cells.get(this.key(cx + dx, cy + dy));
          if (!list) continue;
          for (const o of list) if (Math.hypot(p.x - nodes[o].x, p.y - nodes[o].y) < this.d) return true;
        }
      }
    }
    return false;
  }
  add(nodes: LaidNode[], first: number, n: number): void {
    for (let j = 0; j < n; j++) {
      const p = nodes[first + j];
      const k = this.key(Math.floor(p.x / this.d), Math.floor(p.y / this.d));
      const list = this.cells.get(k);
      if (list) list.push(first + j);
      else this.cells.set(k, [first + j]);
    }
  }
}

/** A pose over a layout: per node position (card px), glyph scale and alpha factor. */
export type TreePose = { x: Float32Array; y: Float32Array; s: Float32Array; a: Float32Array };

export function restTreePose(l: SkillsTreeLayout): TreePose {
  const n = l.nodes.length;
  const p: TreePose = { x: new Float32Array(n), y: new Float32Array(n), s: new Float32Array(n).fill(1), a: new Float32Array(n).fill(1) };
  l.nodes.forEach((d, i) => {
    p.x[i] = d.x;
    p.y[i] = d.y;
    if (d.hidden) p.a[i] = 0;
  });
  return p;
}

/** The fold of a focus (§5.5): other seats' subtrees move toward the core at 0.35 scale and 0.25 alpha. */
export const FOLD = { scale: 0.35, alpha: 0.25 } as const;
/** An isolate's bloom (GladOS): one arc, 2.8 rad, 16 px label rows. */
export const BLOOM = { spread: 2.8, row: 16, minR: 74 } as const;
const FOCUS_MAX_SCALE = 2.4;

/**
 * The focus pose of seat `seat`, optionally isolating group `group` of it
 * (W07 §5.5). The seat's subtree is refitted to the card; other seats fold
 * toward the core; in an isolate the group's leaves bloom into a labelled
 * fan and everything else goes to 0.25.
 */
export function focusTreePose(l: SkillsTreeLayout, seat: number, group = -1): TreePose {
  const p = restTreePose(l);
  const core = l.nodes[0];
  const inSeat = (i: number) => l.nodes[i].seat === seat;
  const n = l.nodes.length;
  for (let i = 1; i < n; i++) {
    if (inSeat(i)) continue;
    p.x[i] = core.x + (p.x[i] - core.x) * FOLD.scale;
    p.y[i] = core.y + (p.y[i] - core.y) * FOLD.scale;
    p.s[i] = FOLD.scale;
    p.a[i] *= FOLD.alpha;
  }
  // Fit the core, the subtree and the folded rest into the inner box.
  const fitAll = (maxScale: number, extra: { x: number; y: number }[] = []) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const take = (x: number, y: number, m: number) => {
      if (x - m < minX) minX = x - m;
      if (x + m > maxX) maxX = x + m;
      if (y - m < minY) minY = y - m;
      if (y + m > maxY) maxY = y + m;
    };
    for (let i = 0; i < n; i++) if (p.a[i] > 0) take(p.x[i], p.y[i], i === 0 ? 20 : 8);
    for (const e of extra) take(e.x, e.y, 2);
    const inner = { w: Math.max(1, l.size.w - 2 * PAD), h: Math.max(1, l.size.h - 2 * PAD) };
    const f = Math.min(maxScale, inner.w / Math.max(1, maxX - minX), inner.h / Math.max(1, maxY - minY));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    for (let i = 0; i < n; i++) {
      p.x[i] = r2(l.size.w / 2 + (p.x[i] - cx) * f);
      p.y[i] = r2(l.size.h / 2 + (p.y[i] - cy) * f);
    }
    return f;
  };
  fitAll(FOCUS_MAX_SCALE);
  if (group < 0) return p;

  // Isolate: the group's leaves bloom on one arc round the group, labels outward.
  const gi = l.nodes.findIndex((d) => d.kind === 'group' && d.seat === seat && d.group === group);
  if (gi < 0) return p;
  const leaves: number[] = [];
  for (let i = 0; i < n; i++) if (l.nodes[i].kind === 'leaf' && l.nodes[i].seat === seat && l.nodes[i].group === group) leaves.push(i);
  const count = leaves.length;
  const ga = l.nodes[gi].out;
  const gx = p.x[gi];
  const gy = p.y[gi];
  const radius = Math.max(BLOOM.minR, ((count - 1) * BLOOM.row) / BLOOM.spread);
  const spread = count <= 1 ? 0 : Math.min(BLOOM.spread, ((count - 1) * BLOOM.row) / radius);
  const ends: { x: number; y: number }[] = [];
  leaves.forEach((i, m) => {
    const la = ga + (count <= 1 ? 0 : (m / (count - 1) - 0.5) * spread);
    p.x[i] = gx + Math.cos(la) * radius;
    p.y[i] = gy + Math.sin(la) * radius * R.squash;
    // The label reads outward along the spoke: leave room for about 22 characters.
    const len = 12 + Math.min(22, l.nodes[i].label.length) * 6.4;
    ends.push({ x: p.x[i] + Math.cos(la) * len, y: p.y[i] + Math.sin(la) * len * R.squash });
  });
  for (let i = 0; i < n; i++) {
    const d = l.nodes[i];
    const mine = i === gi || leaves.includes(i) || i === 0 || (d.kind === 'seat' && d.seat === seat);
    if (!mine) p.a[i] = Math.min(p.a[i], FOLD.alpha);
  }
  // Shrink (never grow) so the bloom and its labels stay inside the card.
  fitAll(1, ends);
  return p;
}

/** The angle a bloomed leaf's label reads along (for the overlay). */
export function bloomAngle(l: SkillsTreeLayout, pose: TreePose, leaf: number): number {
  const g = l.index.get(l.nodes[leaf].parent ?? '') ?? -1;
  if (g < 0) return 0;
  return Math.atan2((pose.y[leaf] - pose.y[g]) / R.squash, pose.x[leaf] - pose.x[g]);
}
