import type { components } from '@/api/schema';
import type { NetworkEdge, NetworkNode } from '@/components/ui/network-3d';
import type { ScatterPoint } from '@/components/ui/scatter';

/**
 * The two parity widgets' view models and the props the kit items take
 * (W10-04 on `network-3d`, W10-06 on `scatter` with the L-W10-2 additions).
 * The UI computes nothing (W10-23): every position, size, label, guide, tick
 * and sentence below is the view model's, passed through in the kit's
 * vocabulary.
 */
export type NetworkView = components['schemas']['LabCreatorNetworkView'];
export type ChartView = components['schemas']['LabBreakoutChartView'];
export type NetworkNodeView = NetworkView['nodes'][number];
export type ChartPointView = ChartView['points'][number];

/** About one turn a minute (W10-04, GladOS CreatorNetworkGraph). */
export const NETWORK_YAW = 0.00011;
/** The cards' fixed size (W10 §5.2, the lab-top record). */
export const WIDGET_W = 302;
export const WIDGET_H = 420;

/** `Network3D`'s data props: nodes on the unit sphere, weighted edges, the yaw, the name and summary, the labelled top k. */
export type NetworkProps = {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
  yawSpeed: number;
  label: string;
  summary: string;
  labelCount: number;
};

export function networkProps(v: NetworkView): NetworkProps {
  return {
    nodes: v.nodes.map((n) => ({ id: n.id, label: n.handle, size: n.size, hot: n.hot, x: n.x, y: n.y, z: n.z, title: n.title })),
    edges: v.edges.map((e) => ({ a: e.a, b: e.b, w: e.w })),
    yawSpeed: NETWORK_YAW,
    label: v.label,
    summary: v.summary,
    // the kit labels the k largest; the view model marks which ones (the top 3 by breakouts)
    labelCount: v.nodes.filter((n) => n.labelled).length,
  };
}

/** Where a creator's node opens: Breakouts by that creator over 30 days (the view model's href). */
export function networkHref(v: NetworkView, id: string): string | null {
  return v.nodes.find((n) => n.id === id)?.href ?? null;
}

/** The view model's point levels in the kit's words: a breakout is an emphasized point. */
const LEVEL: Record<ChartPointView['level'], NonNullable<ScatterPoint['level']>> = { field: 'field', breakout: 'emphasized', glow: 'glow' };

/** `Scatter`'s data props with the L-W10-2 additions: the band, per-point level, guides, custom x ticks, compact. */
export type ScatterCardProps = {
  points: ScatterPoint[];
  xTicks: { value: number; label: string }[];
  guides: { y: number; label: string; emphasized: boolean; dashed: boolean }[];
  band: { from: number; to: number; label: string };
  yScale: 'log';
  compact: true;
  label: string;
};

/**
 * The view model's x runs from `x_domain[0]` on the left to `x_domain[1]` on
 * the right (14 days ago to now: post age falling). The kit's axis rises left
 * to right, so a falling domain goes in negated: the same positions, ticks and
 * band, and the kit's keys (by x) walk the breakouts oldest first.
 */
export function chartProps(v: ChartView): ScatterCardProps {
  const falling = v.x_domain[0] > v.x_domain[1];
  const x = (n: number) => (falling ? 0 - n : n);
  return {
    points: v.points.map((p) => ({ id: p.post_id, label: p.title, x: x(p.age_d), y: p.y, level: LEVEL[p.level] })),
    xTicks: v.x_ticks.map((t) => ({ value: x(t.value), label: t.label })),
    guides: v.guides.map((g) => ({ y: g.value, label: g.label, emphasized: g.emphasis, dashed: g.dashed })),
    band: { from: x(v.band.from), to: x(v.band.to), label: v.band.label },
    yScale: 'log',
    compact: true,
    label: v.summary,
  };
}

/** Where a point opens: the post sheet (the view model's href). */
export function chartHref(v: ChartView, id: string): string | null {
  return v.points.find((p) => p.post_id === id)?.href ?? null;
}

/**
 * When the network turns (W10-04): never under reduced motion (one still
 * frame), and paused on hover, drag, keyboard focus, offscreen, a hidden tab,
 * or the caller's own pause.
 */
export type MotionFlags = { reduced: boolean; hover: boolean; drag: boolean; focus: boolean; offscreen: boolean; hidden: boolean; paused?: boolean };
export function shouldTurn(f: MotionFlags): boolean {
  return !(f.reduced || f.hover || f.drag || f.focus || f.offscreen || f.hidden || f.paused);
}
