import { snap, type BlueprintLayout } from '@/graph/layout/blueprint';
import type { Rect } from '@/graph/types';
import type { BpEdge } from './api';
import { edgeKey, type Model, type SpineStep } from './model';

/**
 * Edges for the Blueprint (W08-06, W08 §4.2), as GladOS drew them:
 * orthogonal, with 8-unit rounded corners, routed so a line never crosses a
 * card it doesn't belong to (GladOS's Router, reused). The departments hang
 * off one horizontal bus under the routing diamond. Labels sit at the bus
 * midpoints and on the longest straight run, at most 24 of them, culled where
 * they would collide. Pure geometry: the canvas only draws what this returns.
 */
export type Pt = { x: number; y: number };

export type DrawnEdge = {
  key: string;
  /** A graph edge kind, or `commands` (the operator's step). */
  kind: string;
  pts: Pt[];
  d: string;
  /** The graph edges this line stands for (a collapsed group merges them). */
  keys: string[];
  /** Their end nodes. */
  ends: string[];
  /** The spine step it draws, when it is part of the spine. */
  spine?: number;
  /** A bare bus line: no ports. */
  bare?: boolean;
  /** A relation line: the other end's kind, for its colour. */
  tint?: string;
};

export type EdgeLabel = { key: string; text: string; at: Pt; kind: string };

/** A flare's path for one spine target: the trunk, along the bus, down to the target. */
export type SpinePath = { step: number; from: string; to: string; pts: Pt[] };

export const EDGE_LABEL: Record<string, string> = {
  pillar: 'routes',
  uses_skill: 'agents use',
  runs_on: 'runs on',
  commands: 'commands',
};
export const MAX_LABELS = 24;
export const CORNER = 8;

const bc = (b: Rect): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h });
const tc = (b: Rect): Pt => ({ x: b.x + b.w / 2, y: b.y });
const rc = (b: Rect): Pt => ({ x: b.x + b.w, y: b.y + b.h / 2 });
const lc = (b: Rect): Pt => ({ x: b.x, y: b.y + b.h / 2 });
const centre = (b: Rect): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** An SVG path through `pts` with rounded corners (GladOS's roundedPath). */
export function roundedPath(pts: Pt[], r = CORNER): string {
  if (!pts.length) return '';
  const f = (n: number) => (Math.round(n * 10) / 10).toString();
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1];
    const c = pts[i];
    const n = pts[i + 1];
    const d1 = Math.hypot(c.x - p.x, c.y - p.y);
    const d2 = Math.hypot(n.x - c.x, n.y - c.y);
    const rr = Math.min(r, d1 / 2, d2 / 2);
    if (rr < 1) {
      d += `L${f(c.x)} ${f(c.y)}`;
      continue;
    }
    const u1 = { x: (c.x - p.x) / d1, y: (c.y - p.y) / d1 };
    const u2 = { x: (n.x - c.x) / d2, y: (n.y - c.y) / d2 };
    d += `L${f(c.x - u1.x * rr)} ${f(c.y - u1.y * rr)}Q${f(c.x)} ${f(c.y)} ${f(c.x + u2.x * rr)} ${f(c.y + u2.y * rr)}`;
  }
  const last = pts[pts.length - 1];
  return `${d}L${f(last.x)} ${f(last.y)}`;
}

/** The midpoint of the longest horizontal run (where a label reads best), else the middle. */
export function midOf(pts: Pt[]): Pt {
  let best: Pt | null = null;
  let bl = -1;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.abs(pts[i].x - pts[i - 1].x);
    if (pts[i].y === pts[i - 1].y && l > bl) {
      bl = l;
      best = { x: (pts[i].x + pts[i - 1].x) / 2, y: pts[i].y };
    }
  }
  if (best && bl > 40) return best;
  const a = pts[0];
  const b = pts[pts.length - 1];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** A point `t` of the way along a polyline (the flare). */
export function pointAlong(pts: Pt[], t: number): Pt {
  if (pts.length < 2) return pts[0] ?? { x: 0, y: 0 };
  const lens = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  const total = lens.reduce((s, l) => s + l, 0);
  let left = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i] || i === lens.length - 1) {
      const k = lens[i] ? left / lens[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * k,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * k,
      };
    }
    left -= lens[i];
  }
  return pts[pts.length - 1];
}

type Box = { id: string; rect: Rect };

/** Everything the router steers around, and each end's enclosing boxes. */
export class Router {
  private boxes: Box[];
  private chains = new Map<string, Set<string>>();
  private left: number;
  private right: number;

  constructor(
    private layout: BlueprintLayout,
    private model: Model,
  ) {
    this.boxes = [
      ...[...layout.nodes.entries()].map(([id, rect]) => ({ id, rect })),
      ...[...layout.glyphs.entries()].map(([id, rect]) => ({ id, rect })),
      ...[...layout.groups.values()].map((g) => ({ id: g.id, rect: g.rect })),
    ];
    this.left = layout.bounds.x - 48;
    this.right = layout.bounds.x + layout.bounds.w + 48;
  }

  /** The boxes enclosing a drawn end (its own id, its groups, its container, and their heads). */
  chain(via: string): Set<string> {
    const have = this.chains.get(via);
    if (have) return have;
    const out = new Set<string>([via]);
    const add = (gid: string | null | undefined) => {
      for (let i = 0; gid && i < 16; i++) {
        out.add(gid);
        const g = this.model.groups.get(gid);
        if (!g) break;
        if (g.node_id) out.add(g.node_id);
        out.add(g.container_id);
        const c = this.model.containers.get(g.container_id);
        if (c?.node_id) out.add(c.node_id);
        gid = g.parent_id;
      }
    };
    if (this.model.groups.has(via)) add(via);
    else {
      for (const id of this.layout.within.get(via) ?? []) {
        if (this.model.groups.has(id)) add(id);
        else {
          out.add(id);
          const c = this.model.containers.get(id);
          if (c?.node_id) out.add(c.node_id);
        }
      }
      const head = this.model.heads.get(via);
      if (head) add(head);
    }
    this.chains.set(via, out);
    return out;
  }

  /** Does one end enclose the other (an agent inside its department)? */
  encloses(a: string, b: string): boolean {
    return this.chain(b).has(a) || this.chain(a).has(b);
  }

  private blockedV(x: number, y1: number, y2: number, skip: Set<string>): boolean {
    const lo = Math.min(y1, y2) + 1;
    const hi = Math.max(y1, y2) - 1;
    for (const b of this.boxes) {
      if (skip.has(b.id)) continue;
      const r = b.rect;
      if (x > r.x && x < r.x + r.w && hi > r.y && lo < r.y + r.h) return true;
    }
    return false;
  }

  private blockedH(y: number, x1: number, x2: number, skip: Set<string>): boolean {
    const lo = Math.min(x1, x2) + 1;
    const hi = Math.max(x1, x2) - 1;
    for (const b of this.boxes) {
      if (skip.has(b.id)) continue;
      const r = b.rect;
      if (y > r.y && y < r.y + r.h && hi > r.x && lo < r.x + r.w) return true;
    }
    return false;
  }

  /** An orthogonal route from a to b that never crosses a card: straight, a jog through a gap, or out to a gutter. `fast` skips the checks (the dense layer). */
  route(aId: string, a: Rect, bId: string, b: Rect, fast = false): Pt[] {
    const skip = fast ? new Set<string>() : new Set([...this.chain(aId), ...this.chain(bId)]);
    const overlapY = a.y < b.y + b.h && b.y < a.y + a.h;
    if (overlapY) {
      const right = b.x > a.x;
      const p0 = right ? rc(a) : lc(a);
      const p3 = right ? lc(b) : rc(b);
      if (Math.abs(p0.y - p3.y) < 2 && (fast || !this.blockedH(p0.y, p0.x, p3.x, skip))) return [p0, p3];
      const over = Math.min(a.y, b.y) - 12;
      const t0 = tc(a);
      const t3 = tc(b);
      return [t0, { x: t0.x, y: over }, { x: t3.x, y: over }, t3];
    }
    const down = b.y >= a.y + a.h;
    const p0 = down ? bc(a) : tc(a);
    const p3 = down ? tc(b) : bc(b);
    const jog = (gy: number): Pt[] | null => {
      if (Math.abs(p0.x - p3.x) < 2) return fast || !this.blockedV(p0.x, p0.y, p3.y, skip) ? [p0, p3] : null;
      if (!fast && (this.blockedV(p0.x, p0.y, gy, skip) || this.blockedV(p3.x, gy, p3.y, skip) || this.blockedH(gy, p0.x, p3.x, skip))) return null;
      return [p0, { x: p0.x, y: gy }, { x: p3.x, y: gy }, p3];
    };
    const cands = [snap((p0.y + p3.y) / 2), down ? p0.y + 24 : p0.y - 24, down ? p3.y - 24 : p3.y + 24];
    for (const g of fast ? cands.slice(0, 1) : cands) {
      const pts = jog(g);
      if (pts) return pts;
    }
    // Out to the nearer gutter and back in above (or below) the target.
    const gx = centre(b).x < (this.left + this.right) / 2 ? this.left : this.right;
    const q0 = gx < a.x ? lc(a) : rc(a);
    const my = down ? p3.y - 24 : p3.y + 24;
    return [q0, { x: gx, y: q0.y }, { x: gx, y: my }, { x: p3.x, y: my }, p3];
  }
}

export type EdgeSet = {
  edges: DrawnEdge[];
  labels: EdgeLabel[];
  spine: SpinePath[];
};

/**
 * The structural edges: the spine (operator, core, Conductor, the bus to the
 * departments), then every other drawn graph edge between two drawn boxes,
 * merged per box pair and kind. Edges between a thing and the box that holds
 * it (an agent and its department) are left out: the nesting draws them.
 */
export function structuralEdges(model: Model, layout: BlueprintLayout, edges: BpEdge[], spine: SpineStep[], opts: { fast?: boolean; aggregate?: boolean } = {}): EdgeSet {
  const router = new Router(layout, model);
  const out: DrawnEdge[] = [];
  const paths: SpinePath[] = [];
  const labels: EdgeLabel[] = [];
  const core = model.core;
  const spineKeys = new Set<string>();

  spine.forEach((step, i) => {
    const a = layout.anchor.get(step.from);
    if (!a) return;
    const kind = model.nodes.get(step.from)?.kind === 'person' ? 'commands' : 'pillar';
    const keysFor = (t: string) => {
      const ks = [`${step.from}|${kind}|${t}`];
      if (core && step.from !== core) ks.push(`${core}|pillar|${t}`);
      for (const k of ks) spineKeys.add(k);
      return ks;
    };
    const targets = new Map<string, { id: string; rect: Rect; via: string }>();
    for (const t of step.to) {
      const b = layout.anchor.get(t);
      if (b && b.via !== a.via && !targets.has(b.via)) targets.set(b.via, { id: t, ...b });
    }
    if (!targets.size) return;
    const ts = [...targets.values()];
    const isBus = ts.length > 1 || (layout.bus?.ids.includes(ts[0].id) ?? false);
    if (!isBus) {
      const t = ts[0];
      const pts = router.route(a.via, a.rect, t.via, t.rect, opts.fast);
      out.push({
        key: `spine:${i}`,
        kind,
        pts,
        d: roundedPath(pts),
        keys: keysFor(t.id),
        ends: [step.from, t.id],
        spine: i,
      });
      paths.push({ step: i, from: step.from, to: t.id, pts });
      labels.push({
        key: `spine:${i}`,
        text: EDGE_LABEL[kind],
        at: midOf(pts),
        kind,
      });
      return;
    }
    const p0 = bc(a.rect);
    // One bus per row of targets; a wrapped row hangs off a riser at the rows' left.
    const rowTops = [...new Set(ts.map((t) => t.rect.y))].sort((x, y) => x - y);
    const busYs = rowTops.map((y) => snap(y - 28));
    const busY = busYs[0];
    const riserX = Math.min(...ts.map((t) => t.rect.x)) - 24;
    const multi = rowTops.length > 1;
    const trunk = [p0, { x: p0.x, y: busY }];
    const allKeys = ts.flatMap((t) => keysFor(t.id));
    const allEnds = [step.from, ...ts.map((t) => t.id)];
    out.push({
      key: `spine:${i}:trunk`,
      kind,
      pts: trunk,
      d: roundedPath(trunk),
      keys: allKeys,
      ends: allEnds,
      spine: i,
    });
    rowTops.forEach((top, r) => {
      const inRow = ts.filter((t) => t.rect.y === top);
      const xs = inRow.map((t) => t.rect.x + t.rect.w / 2).concat(r === 0 ? [p0.x] : []);
      const bus = [
        { x: multi ? riserX : Math.min(...xs), y: busYs[r] },
        { x: Math.max(...xs), y: busYs[r] },
      ];
      out.push({
        key: `spine:${i}:bus:${r}`,
        kind,
        pts: bus,
        d: roundedPath(bus),
        keys: allKeys,
        ends: allEnds,
        spine: i,
        bare: true,
      });
    });
    if (multi) {
      const riser = [
        { x: riserX, y: busY },
        { x: riserX, y: busYs[busYs.length - 1] },
      ];
      out.push({
        key: `spine:${i}:riser`,
        kind,
        pts: riser,
        d: roundedPath(riser),
        keys: allKeys,
        ends: allEnds,
        spine: i,
        bare: true,
      });
    }
    for (const t of ts) {
      const top = tc(t.rect);
      const r = rowTops.indexOf(t.rect.y);
      const by = busYs[r];
      const drop = [{ x: top.x, y: by }, top];
      out.push({
        key: `spine:${i}:${t.id}`,
        kind,
        pts: drop,
        d: roundedPath(drop),
        keys: keysFor(t.id),
        ends: [step.from, t.id],
        spine: i,
      });
      const flare =
        r === 0
          ? Math.abs(top.x - p0.x) < 1
            ? [p0, top]
            : [p0, { x: p0.x, y: by }, { x: top.x, y: by }, top]
          : [p0, { x: p0.x, y: busY }, { x: riserX, y: busY }, { x: riserX, y: by }, { x: top.x, y: by }, top];
      paths.push({ step: i, from: step.from, to: t.id, pts: flare });
    }
    labels.push({
      key: `spine:${i}`,
      text: EDGE_LABEL[kind],
      at: { x: p0.x + 64, y: busY },
      kind,
    });
  });

  // Every other edge, merged per drawn box pair and kind. Below Everything
  // (level 3) the boxes are the outermost drawn ones, and the departments'
  // edges share one lower bus under their row, as GladOS drew them.
  const aggregate = !!opts.aggregate;
  const topOf = (via: string): string => {
    let top = via;
    let gid: string | null = layout.groups.has(via) ? via : null;
    if (!gid) for (const id of layout.within.get(via) ?? []) if (layout.groups.has(id)) gid = id;
    for (let i = 0; gid && i < 16; i++) {
      if (layout.groups.has(gid)) top = gid;
      gid = model.groups.get(gid)?.parent_id ?? null;
    }
    return top;
  };
  const boxOf = (id: string): Rect | null => layout.groups.get(id)?.rect ?? layout.anchor.get(id)?.rect ?? null;
  const busTops = new Set((layout.bus?.ids ?? []).map((id) => (model.heads.has(id) && layout.groups.has(model.heads.get(id)!) ? model.heads.get(id)! : id)));
  const busBottom = Math.max(-Infinity, ...[...busTops].map((id) => (boxOf(id) ? boxOf(id)!.y + boxOf(id)!.h : -Infinity)));
  const busTop = layout.bus?.top ?? Infinity;
  const lower = new Map<
    string,
    {
      kind: string;
      other: string;
      keys: string[];
      ends: string[];
      from: Set<string>;
    }
  >();
  const merged = new Map<string, DrawnEdge>();
  for (const e of edges) {
    const k = edgeKey(e);
    if (spineKeys.has(k) || (e.kind === 'pillar' && e.source === core)) continue;
    const a0 = layout.anchor.get(e.source);
    const b0 = layout.anchor.get(e.target);
    if (!a0 || !b0 || a0.via === b0.via || router.encloses(a0.via, b0.via)) continue;
    let av = a0.via;
    let bv = b0.via;
    if (aggregate) {
      // The spine's glyphs carry only the spine here; their other relations show on focus.
      if (layout.glyphs.has(av) || layout.glyphs.has(bv)) continue;
      av = topOf(av);
      bv = topOf(bv);
      if (av === bv || router.encloses(av, bv)) continue;
      const aBus = busTops.has(av);
      const bBus = busTops.has(bv);
      const other = aBus ? bv : av;
      const ob = boxOf(other);
      if (aBus !== bBus && ob && ob.y > busTop) {
        const lk = `${e.kind}|${other}`;
        const have = lower.get(lk) ?? {
          kind: e.kind,
          other,
          keys: [],
          ends: [],
          from: new Set<string>(),
        };
        have.keys.push(k);
        have.ends.push(e.source, e.target);
        have.from.add(aBus ? av : bv);
        lower.set(lk, have);
        continue;
      }
    }
    const key = `${av}|${e.kind}|${bv}`;
    const have = merged.get(key);
    if (have) {
      have.keys.push(k);
      have.ends.push(e.source, e.target);
      continue;
    }
    const ar = boxOf(av);
    const br = boxOf(bv);
    if (!ar || !br) continue;
    const pts = router.route(av, ar, bv, br, opts.fast);
    merged.set(key, {
      key,
      kind: e.kind,
      pts,
      d: roundedPath(pts),
      keys: [k],
      ends: [e.source, e.target],
    });
  }
  if (lower.size && Number.isFinite(busBottom)) {
    const ly = snap(busBottom + 24);
    const groups = [...lower.values()];
    const from = new Set(groups.flatMap((g) => [...g.from]));
    const allKeys = groups.flatMap((g) => g.keys);
    const allEnds = groups.flatMap((g) => g.ends);
    const xs: number[] = [];
    for (const d of from) {
      const r = boxOf(d)!;
      const p = bc(r);
      xs.push(p.x);
      const stub = [p, { x: p.x, y: ly }];
      const ks = groups.filter((g) => g.from.has(d)).flatMap((g) => g.keys);
      out.push({
        key: `lower:${d}`,
        kind: 'lower',
        pts: stub,
        d: roundedPath(stub),
        keys: ks,
        ends: groups.filter((g) => g.from.has(d)).flatMap((g) => g.ends),
      });
    }
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const drops: DrawnEdge[] = [];
    const byTarget = new Map<string, DrawnEdge>();
    for (const g of groups) {
      const r = boxOf(g.other)!;
      const have = byTarget.get(g.other);
      if (have) {
        have.keys.push(...g.keys);
        have.ends.push(...g.ends);
        continue;
      }
      const x = Math.max(lo, Math.min(hi, r.x + r.w / 2));
      const start: Rect = { x: x - 0.5, y: ly - 0.5, w: 1, h: 1 };
      const pts = router.route('lower', start, g.other, r, opts.fast);
      pts[0] = { x, y: ly };
      xs.push(x);
      const de: DrawnEdge = {
        key: `lower|${g.kind}|${g.other}`,
        kind: g.kind,
        pts,
        d: roundedPath(pts),
        keys: [...g.keys],
        ends: [...g.ends],
      };
      byTarget.set(g.other, de);
      drops.push(de);
    }
    const bus = [
      { x: Math.min(...xs), y: ly },
      { x: Math.max(...xs), y: ly },
    ];
    out.push({
      key: 'lower:bus',
      kind: 'lower',
      pts: bus,
      d: roundedPath(bus),
      keys: allKeys,
      ends: allEnds,
      bare: true,
    });
    out.push(...drops);
    const kinds = [...new Set(groups.map((g) => g.kind))];
    for (const kd of kinds)
      if (EDGE_LABEL[kd])
        labels.push({
          key: `lower:${kd}`,
          text: EDGE_LABEL[kd],
          at: { x: (bus[0].x + bus[1].x) / 2 + kinds.indexOf(kd) * 96, y: ly },
          kind: kd,
        });
  }
  const rest = [...merged.values()];
  const seen = new Set<string>();
  for (const e of rest) {
    const text = EDGE_LABEL[e.kind];
    if (!text) continue;
    const to = e.key.split('|')[2];
    const lk = `${e.kind}>${to}`;
    if (seen.has(lk)) continue;
    seen.add(lk);
    labels.push({ key: e.key, text, at: midOf(e.pts), kind: e.kind });
  }
  return { edges: [...out, ...rest], labels: cullLabels(labels), spine: paths };
}

/** At most 24 labels, dropping any that would overlap one kept before it. */
export function cullLabels(labels: EdgeLabel[], max = MAX_LABELS): EdgeLabel[] {
  const kept: { l: EdgeLabel; r: Rect }[] = [];
  for (const l of labels) {
    if (kept.length >= max) break;
    const w = l.text.length * 5.4 + 14;
    const r = { x: l.at.x - w / 2, y: l.at.y - 8, w, h: 16 };
    if (kept.some((k) => r.x < k.r.x + k.r.w && k.r.x < r.x + r.w && r.y < k.r.y + k.r.h && k.r.y < r.y + r.h)) continue;
    kept.push({ l, r });
  }
  return kept.map((k) => k.l);
}

/**
 * The focused item's relations (W08-08), routed from its box to each related
 * box and tinted by the other end's kind, for the top layer. A group or a
 * container focuses through its things; at most 120 lines.
 */
export function relationEdges(model: Model, layout: BlueprintLayout, focusId: string, keys: ReadonlySet<string>, seeds: ReadonlySet<string>, fast = false): DrawnEdge[] {
  const router = new Router(layout, model);
  const out = new Map<string, DrawnEdge>();
  for (const e of model.payload.edges) {
    const k = edgeKey(e);
    if (!keys.has(k)) continue;
    const mine = seeds.has(e.source) ? e.source : e.target;
    const other = mine === e.source ? e.target : e.source;
    const a = layout.anchor.get(mine);
    const b = layout.anchor.get(other);
    if (!a || !b || a.via === b.via) continue;
    if (seeds.has(other) && seeds.has(mine) && mine !== focusId && other !== focusId) continue;
    const key = `rel:${a.via}|${e.kind}|${b.via}`;
    const have = out.get(key);
    if (have) {
      have.keys.push(k);
      continue;
    }
    if (out.size >= 120) break;
    const outward = mine === e.source;
    const pts = outward ? router.route(a.via, a.rect, b.via, b.rect, fast) : router.route(b.via, b.rect, a.via, a.rect, fast);
    out.set(key, {
      key,
      kind: e.kind,
      pts,
      d: roundedPath(pts),
      keys: [k],
      ends: [e.source, e.target],
      tint: model.nodes.get(other)?.kind ?? 'core',
    });
  }
  return [...out.values()];
}
