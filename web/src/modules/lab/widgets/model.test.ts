import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { orderBySize } from '@/components/ui/network-3d';
import { chartHref, chartProps, NETWORK_YAW, networkHref, networkProps, shouldTurn, WIDGET_H, WIDGET_W, type ChartView, type NetworkView } from './model';

/**
 * W10-23: the widgets compute nothing. Their props are the view model's own
 * numbers and sentences passed through in the kit's vocabulary (the fork's
 * full fixture world, as the Go fake serves it); the kit's keys walk them in
 * the view model's order.
 */
type World = { pages: { today: { hero_graphs: { network: NetworkView; chart: ChartView } } } };
const world = JSON.parse(readFileSync(join(__dirname, '../../../../../desktop/backend-go/internal/founderos/cintel/testdata/worlds/full.json'), 'utf8')) as World;
const { network, chart } = world.pages.today.hero_graphs;

describe('Network3D props (L-W10-1) from the view model', () => {
  it("every position, size, label and title is the view model's, unchanged", () => {
    const p = networkProps(network);
    expect(p.nodes).toHaveLength(network.nodes.length);
    network.nodes.forEach((n, i) => {
      expect(p.nodes[i]).toEqual({ id: n.id, label: n.handle, size: n.size, hot: n.hot, x: n.x, y: n.y, z: n.z, title: n.title });
    });
    expect(p.edges).toEqual(network.edges.map(({ a, b, w }) => ({ a, b, w })));
    expect(p.label).toBe(network.label);
    expect(p.summary).toBe(network.summary);
    expect(p.yawSpeed).toBe(NETWORK_YAW);
    expect(NETWORK_YAW).toBe(0.00011);
    expect([WIDGET_W, WIDGET_H]).toEqual([302, 420]);
  });

  it("the kit's labelled top k are the view model's labelled creators", () => {
    const p = networkProps(network);
    expect(p.labelCount).toBe(3);
    const top = orderBySize(p.nodes).slice(0, p.labelCount).map((i) => p.nodes[i].id);
    expect(new Set(top)).toEqual(new Set(network.nodes.filter((n) => n.labelled).map((n) => n.id)));
  });

  it("the kit's arrows walk the creators by breakouts; a node opens Breakouts by that creator", () => {
    const p = networkProps(network);
    const ks = orderBySize(p.nodes).map((i) => network.nodes[i].breakouts);
    expect([...ks].sort((a, b) => b - a)).toEqual(ks);
    expect(orderBySize(p.nodes).map((i) => p.nodes[i].label)[0]).toBe('@creator1');
    expect(networkHref(network, network.nodes[0].id)).toBe(`/lab/breakouts?creator=${network.nodes[0].id}&days=30`);
    expect(networkHref(network, 'nobody')).toBeNull();
  });
});

describe('Scatter props (L-W10-2) from the view model', () => {
  it("points, guides, ticks and the band are the view model's; the falling x domain goes in negated", () => {
    const p = chartProps(chart);
    expect(chart.x_domain).toEqual([14, 0]);
    chart.points.forEach((pt, i) => expect(p.points[i]).toEqual({ id: pt.post_id, label: pt.title, x: 0 - pt.age_d, y: pt.y, level: pt.level === 'breakout' ? 'emphasized' : pt.level }));
    expect(p.xTicks).toEqual(chart.x_ticks.map((t) => ({ value: 0 - t.value, label: t.label })));
    expect(p.xTicks.map((t) => t.label)).toEqual(['14d ago', '7d', 'now']);
    expect(p.band).toEqual({ from: 0 - chart.band.from, to: 0 - chart.band.to, label: chart.band.label });
    expect(p.guides).toEqual(chart.guides.map((g) => ({ y: g.value, label: g.label, emphasized: g.emphasis, dashed: g.dashed })));
    // the guides span the view's y domain, so the kit's log axis covers it
    expect(Math.min(...p.guides.map((g) => g.y))).toBe(chart.y_domain[0]);
    expect(Math.max(...p.guides.map((g) => g.y))).toBe(chart.y_domain[1]);
    expect(p.label).toBe(chart.summary);
    expect(p.compact).toBe(true);
    expect(p.yScale).toBe('log');
  });

  it("the kit's keys walk the breakouts (its emphasized points) by x: oldest first; a point opens its post", () => {
    const p = chartProps(chart);
    const loud = p.points.filter((x) => x.level === 'emphasized' || x.level === 'glow');
    expect(new Set(loud.map((x) => x.id))).toEqual(new Set(chart.points.filter((x) => x.breakout).map((x) => x.post_id)));
    // this week's breakouts glow
    expect(new Set(p.points.filter((x) => x.level === 'glow').map((x) => x.id))).toEqual(new Set(chart.points.filter((x) => x.breakout && x.this_week).map((x) => x.post_id)));
    const byX = [...loud].sort((a, b) => (a.x as number) - (b.x as number));
    const ages = byX.map((x) => chart.points.find((q) => q.post_id === x.id)!.age_d);
    expect([...ages].sort((a, b) => b - a)).toEqual(ages);
    expect(chartHref(chart, byX[0].id)).toBe(`?post=${byX[0].id}`);
    expect(chartHref(chart, 'nothing')).toBeNull();
  });
});

describe('when the network turns (W10-04)', () => {
  const still = { reduced: false, hover: false, drag: false, focus: false, offscreen: false, hidden: false };
  it('turns only with nothing pausing it', () => {
    expect(shouldTurn(still)).toBe(true);
    for (const k of ['reduced', 'hover', 'drag', 'focus', 'offscreen', 'hidden', 'paused'] as const) expect(shouldTurn({ ...still, [k]: true }), k).toBe(false);
  });
});
