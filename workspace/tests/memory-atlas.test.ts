import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { graphLayout } from '../src/renderer/space/agent-map';
import { atlasCamera, projectPoint, scatterPoints, atlasZoom, atlasLabels, scatterLayout, terrain,
  atlasPan, atlasFlight, atlasLight, frameSection, atlasSections, adjacentSection, atlasHit, flightMs, wheelFactor } from '../src/renderer/space/memory-atlas';
import { smokeOptimalMap } from '../src/main/smoke-space';
import { MemoryGraph } from '../src/renderer/space/MemoryGraph';
import { MemoryList, MemoryScatter } from '../src/renderer/space/MemoryData';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

const items = (count: number) => Array.from({ length: count }, (_, i) => ({
  id: String(i), title: 'Context ' + i, folder: i % 2 ? 'Marketing' : 'Delivery',
}));
const sample = {
  name: 'Business', total: 6, nodes: items(6), edges: ['10', '20', '03', '34'].map(([source, target]) => ({ source: source!, target: target! })),
};

test('Company Brain has three connected views with level navigation and a way home', () => {
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces: [sample] }));
  expect(html).toContain('Company Brain');
  for (const mode of ['atlas', 'scatter', 'list']) expect(html).toContain('data-memory-mode="' + mode + '"');
  expect(html).not.toContain('data-memory-orbit');
  expect(html).toContain('data-memory-overview');
  expect(html).toContain('aria-label="Previous section"');
  expect(html).toContain('aria-label="Next section"');
  expect(html).toContain('data-memory-elevation="45"');
  expect(html).toContain('data-memory-search');
  expect(html).toContain('data-memory-filters');
});

test('a horizontal ground plane foreshortens distant rows and stays level when dragged or zoomed', () => {
  const a = {x: 620, y: 170};
  const b = {x: 460, y: 170};
  const far = projectPoint(a, atlasCamera);
  const near = projectPoint({...a, y: 470}, atlasCamera);
  expect(far.y).toBeCloseTo(projectPoint(b, atlasCamera).y);
  expect(far.scale).toBeLessThan(near.scale);
  expect(far.x).toBeLessThan(near.x);
  const flat = { ...atlasCamera, flat: true };
  expect(projectPoint(a, flat)).toMatchObject({ x: a.x, y: a.y });
  for (const view of [atlasCamera, flat]) {
    const cursor = projectPoint(a, view);
    const zoom = atlasZoom(view, 1.9, cursor);
    expect(projectPoint(a, zoom).x).toBeCloseTo(cursor.x);
    expect(projectPoint(a, zoom).y).toBeCloseTo(cursor.y);
    const pan = atlasPan(zoom, cursor, {x: 500, y: 400});
    expect(projectPoint(a, pan).x).toBeCloseTo(500);
    expect(projectPoint(a, pan).y).toBeCloseTo(400);
    expect(projectPoint(b, pan).y).toBeCloseTo(400);
  }
});

test('a section pan stays under 12% of the journey in any 100ms, with no snap at either end', () => {
  const target = { ...atlasCamera, x: atlasCamera.x + 600 };
  const at = (ms: number) => (atlasFlight(atlasCamera, target, ms / flightMs).x - atlasCamera.x) / 600;
  expect(at(100)).toBeLessThan(.025);
  expect(at(1000)).toBeLessThan(.9);
  for (let ms = 0; ms < flightMs; ms += 20) {
    expect(at(ms + 100) - at(ms)).toBeLessThan(.12);
    expect(at(ms + 100)).toBeGreaterThan(at(ms));
  }
  expect(at(flightMs)).toBe(1);
});

test('wheel and pinch zoom make small, reversible changes and limit large device deltas', () => {
  for (const pinch of [false, true]) {
    const delta = pinch ? 25 : 100;
    const zoom = wheelFactor(-delta, pinch);
    expect(zoom).toBeGreaterThan(1.08);
    expect(zoom).toBeLessThan(1.2);
    expect(wheelFactor(delta, pinch) * zoom).toBeCloseTo(1);
    expect(wheelFactor(-1000, pinch)).toBeLessThan(1.25);
  }
});

test('a flight keeps the map intact, opens the chosen section, and reverses from any frame', async () => {
  const fixture = await smokeOptimalMap();
  if (!fixture.ok) throw Error(fixture.error);
  const map = graphLayout(fixture.workspaces);
  const sections = atlasSections(map.nodes);
  expect(sections.map(s => s.workspace).sort()).toEqual(fixture.workspaces.map(w => w.name).sort());
  const growth = sections.find(s => s.workspace === 'Growth')!;
  const inside = frameSection(growth);
  expect(inside.k).toBeGreaterThan(1);
  expect(inside.spread?.size).toBe(380);
  const midway = atlasFlight(atlasCamera, inside, .5);
  expect(midway.x).not.toBe(inside.x);
  expect(midway.x).not.toBe(atlasCamera.x);
  expect(atlasFlight(midway, atlasCamera, 0)).toEqual(midway);
  expect(atlasFlight(inside, atlasCamera, 1)).toEqual(atlasCamera);
  const other = map.nodes.find(n => n.workspace !== 'Growth')!;
  expect(projectPoint(other, inside)).toEqual(projectPoint(other, {...inside, spread: undefined}));
  for (const section of sections) {
    const camera = frameSection(section);
    const points = section.nodes.map(n => projectPoint(n, camera));
    expect(points.every(p => p.x >= 16 && p.x <= 1064 && p.y >= 45 && p.y <= 572)).toBe(true);
    if (points.length > 30) {
      expect(Math.max(...points.map(p => p.x))-Math.min(...points.map(p => p.x))).toBeGreaterThan(475);
      expect(Math.max(...points.map(p => p.y))-Math.min(...points.map(p => p.y))).toBeGreaterThan(250);
    }
  }
  const topics = atlasSections(growth.nodes, 'Growth');
  expect(topics).toHaveLength(4);
  expect(adjacentSection(topics, topics.at(-1), 1)).toBe(topics[0]);
  expect(adjacentSection(topics, growth, -1)).toBe(topics.at(-1));
  expect(adjacentSection(sections, sections[0], -1)).toBe(sections.at(-1));
  expect(adjacentSection([], undefined, 1)).toBeUndefined();
  const topic = topics[0]!;
  const zoom = frameSection(topic);
  const points = topic.nodes.map(n => projectPoint(n, zoom));
  for (const [i,a] of points.entries()) {
    expect(points.slice(i+1).every(b => Math.hypot(a.x-b.x,a.y-b.y) >= 12)).toBe(true);
  }
  expect(graphLayout(fixture.workspaces).nodes).toEqual(map.nodes);
});

test('a flight between distant sections shows both landmarks and the ground between them', async () => {
  const fixture = await smokeOptimalMap();
  if (!fixture.ok) throw Error(fixture.error);
  const areas = atlasSections(graphLayout(fixture.workspaces).nodes);
  for (const flat of [false, true]) {
    const cameras = areas.map(area => frameSection(area, flat));
    for (const [i, from] of cameras.entries()) {
      const to = cameras[(i+1) % cameras.length]!;
      const midway = atlasFlight(from, to, .5);
      for (const area of [from, to]) {
        const p = projectPoint(area, midway);
        expect(p.x).toBeGreaterThanOrEqual(45);
        expect(p.x).toBeLessThanOrEqual(1035);
        expect(p.y).toBeGreaterThanOrEqual(50);
        expect(p.y).toBeLessThanOrEqual(558);
      }
    }
    const leaving = areas[0]!.nodes[0]!.id;
    const start = atlasFlight(cameras[0]!, cameras[1]!, .05);
    expect(atlasLight(start, leaving)).toBeGreaterThan(.95);
    expect(atlasLight(start)).toBeLessThan(.25);
    expect(atlasLight(atlasFlight(cameras[0]!, cameras[1]!, .5))).toBe(1);
    expect(atlasLight(atlasFlight(cameras[0]!, cameras[1]!, 1), leaving)).toBe(0);
  }
});

test('a tightly packed folder still gives every memory its own hit area', () => {
  const map = graphLayout([{ ...sample, total: 1500, nodes: items(1500) }]);
  // Most files in a tiny corner, as in the company store, with two outlying folders.
  for (const [i,n] of map.nodes.entries()) {
    n.x = i < 2 ? i*960 : 470 + Math.sin(i) * 15;
    n.y = i < 2 ? i*600 : 350 + Math.cos(i*1.6) * 20;
  }
  const section = atlasSections(map.nodes)[0]!;
  const camera = frameSection(section);
  const points = section.nodes.map(n => projectPoint(n, camera));
  const closest = Math.min(...points.map((a,i) => {
    let d = Infinity;
    for (let j = i+1; j < points.length; j++) {
      const b = points[j]!;
      d = Math.min(d, (a.x-b.x)**2 + (a.y-b.y)**2);
    }
    return Math.sqrt(d);
  }));
  expect(closest).toBeGreaterThan(7);
  expect(points.every(p => p.y >= 50 && p.y <= 562 && p.x >= 28 && p.x <= 1052)).toBe(true);
});

test('large graphs place real memories together by topic, spread them in depth and keep positions stable', () => {
  const big = { ...sample, total: 4400, nodes: items(4400) };
  const { nodes, edges } = graphLayout([big]);
  expect(nodes).toHaveLength(4400);
  expect(edges).toHaveLength(4);
  expect(nodes.every(n => Number.isFinite(n.z) && n.x >= 0 && n.x <= 1080 && n.y >= 0 && n.y <= 640)).toBe(true);
  expect(new Set(nodes.map(n => Math.round(n.z))).size).toBeGreaterThan(50);
  const center = (folder: string) => {
    const group = nodes.filter(n => n.folder === folder);
    return [group.reduce((s, n) => s + n.x, 0) / group.length, group.reduce((s, n) => s + n.y, 0) / group.length] as const;
  };
  const [x, y] = center('Marketing');
  const [a, b] = center('Delivery');
  expect(Math.hypot(a - x, b - y)).toBeGreaterThan(200);
  expect(graphLayout([{...big, nodes: [...big.nodes].reverse()}]).nodes[24]).toEqual(nodes[24]);
});

test('overview hits open whole areas, then nodes and topic labels become direct targets', async () => {
  const data = await smokeOptimalMap();
  if (!data.ok) throw Error(data.error);
  const map = graphLayout(data.workspaces);
  const sections = atlasSections(map.nodes);
  const area = sections.find(s => s.name === 'Growth')!;
  const topics = atlasSections(area.nodes, area.name);
  const campaign = topics.find(t => t.name === 'Campaigns')!;
  const item = campaign.nodes[0]!;
  const all = new Set(map.nodes);
  const positions = (v = atlasCamera) => new Map(map.nodes.map(n => [n, projectPoint(n,v)]));
  const start = positions();
  const open = frameSection(area);
  const finish = positions(open);
  expect(atlasHit(start.get(item)!, start, all, sections)).toEqual({ section: area });
  expect(atlasHit({x: 0, y: 0}, start, all, sections)).toEqual({});
  expect(atlasHit(finish.get(item)!, finish, all, topics, area)).toEqual({ node: item });
  expect(atlasHit(finish.get(item)!, finish, new Set(), topics, area).node).toBeUndefined();
  const labels = atlasLabels(map, open, area, topics);
  expect(labels.filter(l => l.folder)).toHaveLength(4);
  expect(labels.some(l => l.nodeId)).toBe(true);
  expect(labels.every(l => l.workspace === area.name)).toBe(true);
  const detail = atlasLabels(map, frameSection(campaign), campaign, topics);
  expect(detail.filter(l => l.nodeId).length).toBeGreaterThan(8);
  expect(detail.every(l => campaign.nodes.some(n => n.id === l.nodeId))).toBe(true);
});

test('a single note is still accessible when its section has no width or height', () => {
  const map = graphLayout([{ ...sample, nodes:items(1), total:1, edges:[] }]);
  const sections = atlasSections(map.nodes);
  const camera = frameSection(sections[0]);
  const p = projectPoint(map.nodes[0]!,camera);
  expect(p.x).toBeCloseTo(540);
  expect(p.y).toBeGreaterThan(200);
  expect(p.y).toBeLessThan(400);
});

test('expanded labels keep the underlying nodes clickable across workspace and topic views', async () => {
  const data = await smokeOptimalMap();
  if (!data.ok) throw Error(data.error);
  const graph = graphLayout(data.workspaces);
  const areas = atlasSections(graph.nodes);
  for (const area of areas) {
    const topics = atlasSections(area.nodes, area.workspace);
    for (const s of [area, ...topics]) {
      const camera = frameSection(s);
      const points = s.nodes.map(n => projectPoint(n, camera));
      const labels = atlasLabels(graph, camera, s, topics);
      const blocked = points.filter(p => labels.some(l =>
        Math.abs(p.x-l.x) < l.w/2 && Math.abs(p.y-l.y) < (l.nodeId ? 8 : 11)));
      expect(blocked.length, s.name).toBe(0);
      if (s.nodes.length > 15) expect(labels.length, s.name).toBeGreaterThan(1);
    }
  }
});

test('scatter preserves inbound and outbound counts and exposes every overlapping and isolated point', () => {
  const { nodes } = graphLayout([sample]);
  const groups = scatterPoints(nodes);
  expect(groups.flatMap(g => g.members)).toHaveLength(nodes.length);
  expect(groups.find(p => p.inbound === 0 && p.outbound === 1)?.members.map(n => n.id).sort()).toEqual(['1', '2']);
  expect(groups.find(p => p.inbound === 0 && p.outbound === 0)?.members[0]?.id).toBe('5');
  expect(groups.find(p => p.inbound === 2 && p.outbound === 1)?.members[0]?.id).toBe('0');
});

test('the same records can be scanned by path or inspected as shared scatter positions', () => {
  const { nodes } = graphLayout([sample]);
  const rows = nodes.map((n,i) => ({...n, path: 'test/' + i + '.md', kind: 'markdown' as const}));
  const common = { nodes: rows, pick() {}, hover() {} };
  const list = renderToStaticMarkup(createElement(MemoryList, common));
  expect(list.match(/data-memory-row=/g)).toHaveLength(6);
  expect(list).toContain('test/2.md');
  expect(list).toContain('Incoming');
  const scatter = renderToStaticMarkup(createElement(MemoryScatter, {...common, onGroup() {}}));
  expect(scatter).toContain('Outgoing links');
  expect(scatter).toContain('Incoming links');
  expect(scatter).toContain('data-scatter-count="2"');
  expect(scatter).toContain('data-scatter-point="0,0"');
});

test('workspace and topic labels never cover one another when moving across a dense atlas', () => {
  const layout = graphLayout(Array.from({ length: 8 }, (_, i) => ({
    name: 'Division ' + i, total: 80, edges: [],
    nodes: items(80).map(n => ({...n, id: i + '-' + n.id})),
  })));
  for (const x of [540, 360, 720, 410]) {
    const labels = atlasLabels(layout, {...atlasCamera, x});
    expect(labels.length).toBeGreaterThan(3);
    for (let i = 0; i < labels.length; i++) {
      const a = labels[i]!;
      expect(a.x - a.w / 2).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w / 2).toBeLessThanOrEqual(1080);
      for (const b of labels.slice(i + 1)) {
        expect(Math.abs(a.y - b.y) >= 22 || Math.abs(a.x - b.x) > (a.w + b.w) / 2).toBe(true);
      }
    }
  }
});

test('the overview shares label space across workspaces and zoom reveals individual names', async () => {
  const fixture = await smokeOptimalMap();
  if (!fixture.ok) throw Error(fixture.error);
  const graph = graphLayout(fixture.workspaces);
  const labels = atlasLabels(graph, atlasCamera);
  expect(new Set(labels.filter(l => l.folder).map(l => l.workspace)).size).toBeGreaterThanOrEqual(4);
  const zoomed = atlasLabels(graph, atlasZoom(atlasCamera, 3));
  expect(zoomed.some(l => l.nodeId)).toBe(true);
  expect(zoomed.every(l => !l.nodeId || graph.nodes.some(n => n.id === l.nodeId))).toBe(true);
});

test('dark terrain contours follow point density and never invent connections', () => {
  expect(terrain([])).toHaveLength(0);
  const sample = items(400).map((_, i) => ({ x: i % 20 + 80, y: Math.floor(i / 20) + 96 }));
  const lines = terrain(sample);
  expect(lines.length).toBeGreaterThan(20);
  expect(lines.every(n => Number.isFinite(n) && n >= 0 && n < 300)).toBe(true);
});

test('small collections with several topics have direct, selectable labels for their notes', () => {
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces: [sample] }));
  expect(html).toContain('data-memory-label="0"');
  expect(html).toContain('data-memory-label="1"');
});

test('scatter leaves room for counts and ticks when neighboring bins are full', async () => {
  const fixture = await smokeOptimalMap();
  if (!fixture.ok) throw Error(fixture.error);
  const graph = graphLayout(fixture.workspaces);
  const { points } = scatterLayout(graph.nodes);
  expect(points.flatMap(p => p.members)).toHaveLength(graph.nodes.length);
  for (const [i,a] of points.entries()) {
    expect(a.y + a.r).toBeLessThan(548);
    for (const b of points.slice(i + 1)) {
      expect(Math.hypot(a.x-b.x,a.y-b.y)).toBeGreaterThanOrEqual(a.r + b.r);
    }
  }
});
