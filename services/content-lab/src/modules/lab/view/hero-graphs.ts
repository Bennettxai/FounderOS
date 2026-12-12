/**
 * The two widgets on Today's signature row (W10-04 to W10-07), ported from
 * GladOS `lib/lab/view/hero-graphs.ts`: the creator network and the breakouts
 * chart. Built in the fork like every other view model: positions, sizes,
 * labels, guides, ticks and every sentence come from here, so the cards only
 * draw what they are given. The network's 3D layout is computed here, seeded
 * from the sorted creator ids, so the same creators always draw the same shape.
 */
import { cosine } from "../gen/embed";
import type { LabMeasure } from "../measure/compute";
import { closesInText } from "../radar/windows";
import { creatorOf, DAYS_MS, windowOf } from "./common";
import { ratioText } from "./format";
import type { BreakoutChartView, CreatorNetworkView, HeroGraphsView } from "./types";
import type { LabWorld, WorldEvent, WorldPost } from "./world";

export const HERO_GRAPH_COPY = {
  networkLabel: "Creator network",
  chartLabel: "Breakouts",
  noCreators: "No tracked creators yet.",
  addCreators: "Add creators",
  noPosts: "No judged posts from your creators in the last 14 days.",
  schedule: "Schedule runs",
  notConfigured: "Not configured",
  networkSummary: (n: number, b: number, e: number) =>
    `${n} tracked creators, ${b} with breakouts in the last 30 days. Linked when they covered the same launch or share a topic; the ${e} strongest links are drawn.`,
  networkTop: (name: string, k: number) => `Most breakouts: ${name} (${k}).`,
  networkCapped: (drawn: number, total: number) => `The ${drawn} with the most breakouts are drawn, of ${total}.`,
  networkNoEmbeddings: "Topic links need post embeddings, so only launch links are drawn.",
  chartSummary: (n: number, w: number, o: number) => `${n} posts from the last 14 days by age and ratio to their creator's normal. ${w} broke out this week, ${o} the week before.`,
  chartTop: (name: string, ratio: string) => `Highest: ${name} at ${ratio}.`,
  nodeTitle: (name: string, k: number) => `${name}: ${k === 1 ? "1 breakout" : `${k} breakouts`} in 30 days`,
  pointTitle: (name: string, ratio: string, age: string) => `${name}: ${ratio} at ${age}`,
  notDrawn: (k: number) => `${k} not drawn: not judged yet`,
  band: "Last 7 days",
} as const;

/** The network draws at most this many creators, the ones with most breakouts (Q-W10-6). */
export const NETWORK_CAP = 150;
/** Each creator keeps its k strongest links (GladOS creatorLinks). */
export const LINKS_PER_CREATOR = 3;
/** The breakout bar (M03 measures, `is_breakout`). */
export const BREAKOUT_BAR = 3;
const TOPIC_COSINE = 0.6;
const GUIDES = [0.1, 0.3, 1, 3, 10, 30];

const handleOf = (h: string) => `@${h.replace(/^@/, "")}`;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r2 = (v: number) => Math.round(v * 100) / 100;

/* ── 3D layout ─────────────────────────────────────────────────────────── */

type Link = { a: number; b: number; w: number };

/**
 * Deterministic 3D force layout (GladOS layout3d, without d3): a Fibonacci
 * sphere start in index order, then 260 ticks of many-body repulsion, link
 * springs and a pull to the middle, then `roundOut` onto the unit sphere.
 */
export function layout3d(n: number, links: readonly Link[]): { x: number; y: number; z: number }[] {
  if (n === 0) return [];
  if (n === 1) return [{ x: 0, y: 0, z: 0 }];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const P = Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    return [Math.cos(golden * i) * r * 100, y * 100, Math.sin(golden * i) * r * 100];
  });
  const V = Array.from({ length: n }, () => [0, 0, 0]);
  let alpha = 1;
  const decay = 1 - Math.pow(0.001, 1 / 300);
  for (let tick = 0; tick < 260; tick++) {
    alpha += (0 - alpha) * decay;
    // Many-body: strength -120 (d3's default form, 3D).
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = P[j][0] - P[i][0];
        const dy = P[j][1] - P[i][1];
        const dz = P[j][2] - P[i][2];
        const l2 = Math.max(1, dx * dx + dy * dy + dz * dz);
        const f = (-120 * alpha) / l2;
        V[i][0] += dx * f;
        V[i][1] += dy * f;
        V[i][2] += dz * f;
        V[j][0] -= dx * f;
        V[j][1] -= dy * f;
        V[j][2] -= dz * f;
      }
    }
    // Links: distance 46 - 16w, strength 0.04 + 0.22w.
    for (const l of links) {
      const s = P[l.a];
      const t = P[l.b];
      const dx = t[0] + V[l.b][0] - s[0] - V[l.a][0];
      const dy = t[1] + V[l.b][1] - s[1] - V[l.a][1];
      const dz = t[2] + V[l.b][2] - s[2] - V[l.a][2];
      const len = Math.max(1e-6, Math.hypot(dx, dy, dz));
      const k = ((len - (46 - 16 * l.w)) / len) * alpha * (0.04 + 0.22 * l.w) * 0.5;
      V[l.b][0] -= dx * k;
      V[l.b][1] -= dy * k;
      V[l.b][2] -= dz * k;
      V[l.a][0] += dx * k;
      V[l.a][1] += dy * k;
      V[l.a][2] += dz * k;
    }
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        V[i][k] -= P[i][k] * 0.06 * alpha;
        V[i][k] *= 0.6;
        P[i][k] += V[i][k];
      }
    }
  }
  return roundOut(P);
}

/** Jacobi eigenvectors of a symmetric 3x3 matrix (columns of V) and their eigenvalues. */
function eigen3(A: number[][]): { vals: number[]; V: number[][] } {
  const a = A.map((r) => [...r]);
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 24; sweep++) {
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      if (Math.abs(a[p][q]) < 1e-12) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = V[k][p];
        const vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq;
        V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], V };
}

/**
 * Launch coverage strings creators into a chain, which reads as a stick from
 * most angles: the layout turns onto its principal axes, the long axes ease
 * toward the short one, and it scales so 95% of nodes sit inside the unit
 * sphere. Every coordinate is held in [-1, 1].
 */
function roundOut(P: number[][]): { x: number; y: number; z: number }[] {
  const n = P.length;
  const mean = [0, 1, 2].map((k) => P.reduce((a, p) => a + p[k], 0) / n);
  const C = [0, 1, 2].map((i) => [0, 1, 2].map((j) => P.reduce((a, p) => a + (p[i] - mean[i]) * (p[j] - mean[j]), 0) / n));
  const { vals, V } = eigen3(C);
  const raw = vals.map((v) => Math.sqrt(Math.max(0, v)));
  const sd = raw.map((v) => Math.max(v, Math.max(...raw) / 4, 1e-6));
  const target = Math.cbrt(sd[0] * sd[1] * sd[2]);
  const scale = sd.map((v) => Math.pow(target / v, 0.7));
  const Q = P.map((p) => [0, 1, 2].map((k) => ((p[0] - mean[0]) * V[0][k] + (p[1] - mean[1]) * V[1][k] + (p[2] - mean[2]) * V[2][k]) * scale[k]));
  const radii = Q.map((q) => Math.hypot(q[0], q[1], q[2])).sort((a, b) => a - b);
  const r = Math.max(1e-6, radii[Math.min(n - 1, Math.floor(n * 0.95))]);
  const round = (v: number) => r3(Math.max(-1, Math.min(1, v / r))) || 0;
  return Q.map((q) => ({ x: round(q[0]), y: round(q[1]), z: round(q[2]) }));
}

/* ── links ─────────────────────────────────────────────────────────────── */

function meanVector(vs: number[][]): number[] | null {
  if (!vs.length) return null;
  const out = new Array<number>(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < out.length; i++) out[i] += v[i] ?? 0;
  const norm = Math.sqrt(out.reduce((a, x) => a + x * x, 0));
  return norm > 0 ? out.map((x) => x / norm) : null;
}

/**
 * GladOS's link rule over creators `ids` (index order): a launch link when two
 * creators covered the same launch (weight 0.35 to 1 by how many they share),
 * else a topic link to each creator's two nearest by topic vector (cosine at
 * least 0.6, weight scaled into 0 to 0.3). Each creator keeps its k strongest.
 */
export function creatorLinks(w: LabWorld, ids: readonly string[], k = LINKS_PER_CREATOR): { edges: { a: number; b: number; kind: "event" | "topic"; w: number }[]; embeddings: boolean } {
  const idx = new Map(ids.map((id, i) => [id, i]));
  const postSource = new Map<string, number>();
  for (const p of w.posts) {
    const i = idx.get(p.sourceId);
    if (i !== undefined && !p.owned) postSource.set(p.id, i);
  }
  const byEvent = new Map<string, Set<number>>();
  for (const c of w.coverage) {
    if (c.isOwned) continue;
    const i = postSource.get(c.postId);
    if (i === undefined) continue;
    const s = byEvent.get(c.eventId) ?? new Set<number>();
    s.add(i);
    byEvent.set(c.eventId, s);
  }
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const pair = new Map<string, number>();
  for (const s of [...byEvent.keys()].sort().map((e) => byEvent.get(e)!)) {
    const xs = [...s].sort((a, b) => a - b);
    for (let x = 0; x < xs.length; x++) for (let y = x + 1; y < xs.length; y++) pair.set(key(xs[x], xs[y]), (pair.get(key(xs[x], xs[y])) ?? 0) + 1);
  }
  const maxShared = Math.max(1, ...pair.values());
  const edges: { a: number; b: number; kind: "event" | "topic"; w: number }[] = [...pair.entries()].map(([kk, v]) => {
    const [a, b] = kk.split(":").map(Number);
    return { a, b, kind: "event" as const, w: r2(0.35 + 0.65 * (v / maxShared)) };
  });

  // Topic vectors: the mean of each creator's post embeddings.
  const vecs: (number[] | null)[] = ids.map(() => null);
  const per: number[][][] = ids.map(() => []);
  for (const [pid, i] of postSource) {
    const v = w.postVectors[pid];
    if (v && v.length) per[i].push(v);
  }
  per.forEach((vs, i) => (vecs[i] = meanVector(vs)));
  const embeddings = vecs.some(Boolean);
  const linked = new Set(pair.keys());
  for (let i = 0; i < ids.length; i++) {
    const vi = vecs[i];
    if (!vi) continue;
    const near = ids
      .map((_, j) => ({ j, s: j === i || !vecs[j] ? -1 : cosine(vi, vecs[j]!) }))
      .filter((x) => x.s >= TOPIC_COSINE)
      .sort((a, b) => b.s - a.s || a.j - b.j)
      .slice(0, 2);
    for (const { j, s } of near) {
      const kk = key(i, j);
      if (linked.has(kk)) continue;
      linked.add(kk);
      edges.push({ a: Math.min(i, j), b: Math.max(i, j), kind: "topic", w: r2(Math.min(1, (s - TOPIC_COSINE) / (1 - TOPIC_COSINE)) * 0.3) });
    }
  }
  // Each creator's k strongest links are kept (neighbourhoods, not a hairball).
  const ranked = [...edges].sort((p, q) => q.w - p.w || p.a - q.a || p.b - q.b);
  const byNode: (typeof edges)[] = ids.map(() => []);
  for (const e of ranked) {
    byNode[e.a].push(e);
    byNode[e.b].push(e);
  }
  const kept = new Set<(typeof edges)[number]>();
  for (const list of byNode) for (const e of list.slice(0, k)) kept.add(e);
  return { edges: edges.filter((e) => kept.has(e)).sort((p, q) => p.a - q.a || p.b - q.b), embeddings };
}

/* ── the creator network ──────────────────────────────────────────────── */

type Opts = { m: Map<string, LabMeasure>; sample?: boolean };

/** The dominant topic of a creator's posts (most posts; ties alphabetical). */
function topicOf(posts: WorldPost[]): string | null {
  const n = new Map<string, number>();
  for (const p of posts) for (const t of p.analysis?.topics ?? []) n.set(t, (n.get(t) ?? 0) + 1);
  let best: string | null = null;
  let bn = 0;
  for (const [t, c] of [...n.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (c > bn) {
      best = t;
      bn = c;
    }
  }
  return best;
}

export function creatorNetwork(w: LabWorld, o: Opts): CreatorNetworkView {
  const C = HERO_GRAPH_COPY;
  const base = { label: C.networkLabel, nodes: [], edges: [], max_breakouts: 0, drawn: 0, total: 0, brief_finding: null };
  if (!w.configured.apify) return { ...base, state: "not_configured", summary: C.notConfigured, action: null };
  const all = w.sources.filter((s) => s.kind === "tracked" && !s.paused);
  if (!all.length) return { ...base, state: "empty", summary: C.noCreators, action: { label: C.addCreators, href: "?setup=sources" } };
  const t = Date.parse(w.asOf);
  const counts = new Map<string, { k: number; hot: boolean }>();
  for (const s of all) counts.set(s.id, { k: 0, hot: false });
  for (const p of w.posts) {
    const c = counts.get(p.sourceId);
    if (!c || p.owned || !o.m.get(p.id)?.isBreakout) continue;
    const age = t - Date.parse(p.postedAt);
    if (age < 0 || age > 30 * DAYS_MS) continue;
    c.k++;
    if (age <= 7 * DAYS_MS) c.hot = true;
  }
  // Over the cap, the creators with most breakouts are drawn (ties by id).
  const capped = [...all].sort((a, b) => counts.get(b.id)!.k - counts.get(a.id)!.k || (a.id < b.id ? -1 : 1)).slice(0, NETWORK_CAP);
  // The layout is seeded from the sorted ids: the same creators give the same picture.
  const sorted = [...capped].sort((a, b) => (a.id < b.id ? -1 : 1));
  const { edges: links, embeddings } = creatorLinks(w, sorted.map((s) => s.id));
  const pos = layout3d(sorted.length, links);
  const max = Math.max(0, ...sorted.map((s) => counts.get(s.id)!.k));
  // Nodes go out sorted by breakouts (the arrow-key order); edges are re-indexed to match.
  const order = sorted.map((s, i) => ({ s, i })).sort((a, b) => counts.get(b.s.id)!.k - counts.get(a.s.id)!.k || (a.s.handle < b.s.handle ? -1 : a.s.handle > b.s.handle ? 1 : 0));
  const at = new Map(order.map((x, j) => [x.i, j]));
  const postsBy = new Map<string, WorldPost[]>();
  for (const p of w.posts) if (!p.owned) postsBy.set(p.sourceId, [...(postsBy.get(p.sourceId) ?? []), p]);
  const nodes = order.map(({ s, i }, j) => {
    const c = counts.get(s.id)!;
    const name = handleOf(s.handle);
    return {
      id: s.id,
      handle: name,
      name: s.label ?? name,
      platform: s.platform,
      breakouts: c.k,
      hot: c.hot,
      topic: topicOf(postsBy.get(s.id) ?? []),
      href: `/lab/breakouts?creator=${encodeURIComponent(s.id)}&days=30`,
      title: C.nodeTitle(name, c.k),
      size: max > 0 ? r3(c.k / max) : 0,
      labelled: j < 3 && c.k > 0,
      ...pos[i],
    };
  });
  const edges = links.map((e) => {
    const a = at.get(e.a)!;
    const b = at.get(e.b)!;
    return { a: Math.min(a, b), b: Math.max(a, b), kind: e.kind, w: e.w };
  });
  edges.sort((p, q) => p.a - q.a || p.b - q.b);
  const withB = nodes.filter((n) => n.breakouts > 0).length;
  const top = nodes[0];
  const parts = [C.networkSummary(all.length, withB, edges.length)];
  if (top && top.breakouts > 0) parts.push(C.networkTop(top.handle, top.breakouts));
  if (nodes.length < all.length) parts.push(C.networkCapped(nodes.length, all.length));
  if (!embeddings) parts.push(C.networkNoEmbeddings);
  return {
    state: "ready",
    label: C.networkLabel,
    nodes,
    edges,
    max_breakouts: max,
    drawn: nodes.length,
    total: all.length,
    summary: parts.join(" "),
    brief_finding: w.brief && w.brief.lines.length ? { text: w.brief.lines[0], href: "#lab-brief" } : null,
    action: null,
  };
}

/* ── the breakouts chart ──────────────────────────────────────────────── */

const ageText = (ageD: number) => (ageD < 1 ? `${Math.max(1, Math.round(ageD * 24))}h` : `${Math.round(ageD)}d`);

/** The chart's frame: log guides, the 14-day axis and the open window band. */
function chartFrame(yHi: number) {
  const y_domain: [number, number] = [0.1, yHi];
  return {
    window_days: 14 as const,
    x_domain: [14, 0] as [number, number],
    x_ticks: [
      { value: 14, label: "14d ago" },
      { value: 7, label: "7d" },
      { value: 0, label: "now" },
    ],
    y_domain,
    guides: GUIDES.filter((g) => g >= y_domain[0] && g <= y_domain[1]).map((g) => ({ value: g, label: `${g}x`, emphasis: g === 1 || g === BREAKOUT_BAR, dashed: g === BREAKOUT_BAR })),
    band: { from: 7, to: 0, label: HERO_GRAPH_COPY.band },
    threshold: BREAKOUT_BAR as 3,
  };
}

export function breakoutChart(w: LabWorld, o: Opts & { window?: { e: WorldEvent; angleCopy: string } | null }): BreakoutChartView {
  const C = HERO_GRAPH_COPY;
  const empty = { label: C.chartLabel, points: [], this_week: 0, last_week: 0, not_drawn: 0, not_drawn_text: null, window: null, ...chartFrame(10) };
  if (!w.configured.apify) return { ...empty, state: "not_configured", summary: C.notConfigured, action: null };
  const t = Date.parse(w.asOf);
  const kinds = new Map(w.sources.map((s) => [s.id, s]));
  const pts: BreakoutChartView["points"] = [];
  let notDrawn = 0;
  for (const p of w.posts) {
    const s = kinds.get(p.sourceId);
    if (!s || (s.kind !== "tracked" && s.kind !== "owned")) continue;
    const ageMs = t - Date.parse(p.postedAt);
    if (ageMs < 0 || ageMs > 14 * DAYS_MS) continue;
    const m = o.m.get(p.id);
    const ratio = m?.ratio ?? null;
    if (ratio === null || !(ratio > 0)) {
      notDrawn++;
      continue;
    }
    const ageD = r2(ageMs / DAYS_MS);
    const breakout = Boolean(m?.isBreakout);
    const thisWeek = breakout && ageD <= 7;
    const handle = handleOf(creatorOf(w, p));
    pts.push({
      post_id: p.id,
      href: `?post=${encodeURIComponent(p.id)}`,
      handle,
      age_d: ageD,
      ratio: r2(ratio),
      y: r2(ratio),
      breakout,
      this_week: thisWeek,
      level: thisWeek ? "glow" : breakout ? "breakout" : "field",
      title: C.pointTitle(handle, ratioText(ratio), ageText(ageD)),
    });
  }
  const win = o.window ? { event_id: o.window.e.id, name: o.window.e.name, closes_in: closesInText(windowOf(o.window.e, w.asOf), w.asOf), angle_copy: o.window.angleCopy, href: `?event=${encodeURIComponent(o.window.e.id)}` } : null;
  const notDrawnText = notDrawn > 0 ? C.notDrawn(notDrawn) : null;
  if (!pts.length) return { ...empty, state: "empty", summary: C.noPosts, not_drawn: notDrawn, not_drawn_text: notDrawnText, window: win, action: { label: C.schedule, href: "?setup=schedule" } };
  const frame = chartFrame(pts.some((p) => p.ratio > 10) ? 30 : 10);
  const [lo, hi] = frame.y_domain;
  for (const p of pts) p.y = Math.max(lo, Math.min(hi, p.y));
  const rank = { field: 0, breakout: 1, glow: 2 } as const;
  pts.sort((a, b) => rank[a.level] - rank[b.level] || b.age_d - a.age_d || (a.post_id < b.post_id ? -1 : 1));
  const thisWeek = pts.filter((p) => p.this_week).length;
  const lastWeek = pts.filter((p) => p.breakout && p.age_d > 7).length;
  const top = [...pts].sort((a, b) => b.ratio - a.ratio || (a.post_id < b.post_id ? -1 : 1))[0];
  return {
    ...frame,
    state: "ready",
    label: C.chartLabel,
    points: pts,
    this_week: thisWeek,
    last_week: lastWeek,
    not_drawn: notDrawn,
    not_drawn_text: notDrawnText,
    summary: `${C.chartSummary(pts.length, thisWeek, lastWeek)} ${C.chartTop(top.handle, ratioText(top.ratio))}`,
    window: win,
    action: null,
  };
}

export function heroGraphs(w: LabWorld, o: Opts & { window?: { e: WorldEvent; angleCopy: string } | null }): HeroGraphsView {
  return { network: creatorNetwork(w, o), chart: breakoutChart(w, o) };
}
