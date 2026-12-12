import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode, GraphPayload, Point } from '../types';
import fixtureJson from '../../../tests/fixtures/graph/knowledge-230.json';
import {
  CORE_DRAW_PAD,
  DEPT_ICON_INSET,
  DEPTH_FRAC,
  MARGIN,
  MIN_BAND_GAP,
  R_CORE,
  REST_SECTORS,
  REST_TIER_MAX,
  SYNAPSES,
  VIEW,
  ZOOM,
  balanceOf,
  branchPath,
  branchWidth,
  camK,
  cameraRect,
  coreLayout,
  departmentGroups,
  departmentSectors,
  easeRect,
  edgeArc,
  focusWheel,
  focusWheelTransform,
  homeRect,
  lerpRect,
  packRow,
  partitionLayers,
  pickRestTier,
  pickSynapses,
  restLayout,
  rimPoint,
  ringRadii,
  sectorIndex,
  shortestTurn,
  skillLabel,
  stepWheel,
  treeLayout,
  treesForAll,
  turnTo,
  wheelRotation,
  wheelStageGeom,
} from './knowledge';

const fixture = fixtureJson as unknown as GraphPayload;
const TAU = Math.PI * 2;
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const round2 = (m: Map<string, Point>) => [...m].map(([id, p]) => [id, p.x.toFixed(2), p.y.toFixed(2)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

/** Reverse and interleave the arrays: the layout must not depend on input order. */
function shuffled(p: GraphPayload): GraphPayload {
  const mix = <T,>(xs: T[]) => {
    const r = [...xs].reverse();
    return [...r.filter((_, i) => i % 2 === 1), ...r.filter((_, i) => i % 2 === 0)];
  };
  return { ...p, nodes: mix(p.nodes), edges: mix(p.edges) };
}

/** A small payload: departments with the given workers, skills and tools. */
function synthetic(depts: { workers: number; skills?: number; tools?: number; lead?: boolean }[]): GraphPayload {
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: 'Brain', ring: 0, status: 'live', data: {} }];
  const edges: GraphEdge[] = [];
  depts.forEach((d, i) => {
    const dept = `department:d${i}`;
    nodes.push({ id: dept, kind: 'department', label: `Dept ${i}`, ring: 1, status: 'idle', data: { position: i, slug: `d${i}` } });
    edges.push({ source: 'core', target: dept, kind: 'pillar' });
    const agents: string[] = [];
    for (let w = 0; w < d.workers; w++) {
      const id = `agent:d${i}w${w}`;
      agents.push(id);
      nodes.push({ id, kind: 'agent', label: `Agent ${i}.${w}`, parent_id: dept, ring: 2, status: 'idle', data: { slug: `a${i}-${w}`, tier: d.lead && w === 0 ? 'lead' : 'worker', lead: Boolean(d.lead && w === 0) } });
    }
    for (let s = 0; s < (d.skills ?? 0); s++) {
      const id = `skill:s${s}@d${i}`;
      nodes.push({ id, kind: 'skill', label: `Skill ${s}`, parent_id: dept, ring: 3, status: 'idle', data: { slug: `s${s}`, used_by: [agents[s % agents.length]] } });
      edges.push({ source: agents[s % agents.length], target: id, kind: 'uses_skill' });
    }
    for (let t = 0; t < (d.tools ?? 0); t++) {
      const id = `tool:t${t}@d${i}`;
      nodes.push({ id, kind: 'tool', label: `tool_${t}`, parent_id: dept, ring: 4, status: 'idle', data: { name: `t${t}`, used_by: [agents[t % agents.length]] } });
      edges.push({ source: agents[t % agents.length], target: id, kind: 'uses_tool' });
    }
  });
  return { nodes, edges, meta: fixture.meta };
}

describe('the 230-node fixture', () => {
  it('has about 110 org and 120 knowledge nodes, unique ids, and edges that land', () => {
    const ids = new Set(fixture.nodes.map((n) => n.id));
    expect(ids.size).toBe(fixture.nodes.length);
    const knowledge = fixture.nodes.filter((n) => n.kind === 'knowledge_folder' || n.kind === 'knowledge_page').length;
    expect(knowledge).toBe(120);
    expect(fixture.nodes.length - knowledge).toBe(110);
    for (const e of fixture.edges) {
      expect(ids.has(e.source), e.source).toBe(true);
      expect(ids.has(e.target), e.target).toBe(true);
    }
    for (const g of departmentGroups(fixture)) expect(g.workers.length + (g.lead ? 1 : 0)).toBeLessThanOrEqual(7);
  });
});

describe('determinism', () => {
  it('gives the same rest positions to 2 decimals, whatever the input order', () => {
    const a = round2(restLayout(fixture).positions);
    expect(round2(restLayout(fixture).positions)).toEqual(a);
    expect(round2(restLayout(shuffled(fixture)).positions)).toEqual(a);
  });
  it('gives the same trees and constellation, whatever the input order', () => {
    const a = treesForAll(fixture);
    const b = treesForAll(shuffled(fixture));
    expect([...a.keys()]).toEqual([...b.keys()]);
    for (const [id, t] of a) expect(round2(b.get(id)!.positions)).toEqual(round2(t.positions));
    const s = shuffled(fixture);
    expect(round2(coreLayout(s.nodes, s.edges).positions)).toEqual(round2(coreLayout(fixture.nodes, fixture.edges).positions));
    expect(pickRestTier(s.nodes, s.edges)).toEqual(pickRestTier(fixture.nodes, fixture.edges));
  });
  it('places every org node of the fixture and no knowledge node', () => {
    const r = restLayout(fixture);
    for (const n of fixture.nodes) {
      const org = n.kind !== 'knowledge_folder' && n.kind !== 'knowledge_page';
      expect(r.positions.has(n.id), n.id).toBe(org);
    }
  });
});

describe('the sunburst at rest', () => {
  it('reproduces an evenly spaced sunburst from balanced weights, first department at -PI/2', () => {
    for (const n of [1, 2, 5, 6, 9]) {
      const p = synthetic(Array.from({ length: n }, () => ({ workers: 2, skills: 1, tools: 1 })));
      const r = restLayout(p);
      const rr = ringRadii(VIEW);
      r.sectors.forEach((s, i) => {
        expect(s.centre).toBeCloseTo(-Math.PI / 2 + (i * TAU) / n, 10);
        expect(s.span).toBeCloseTo(TAU / n, 10);
      });
      const first = r.positions.get('department:d0')!;
      expect(first.x).toBeCloseTo(440, 9);
      expect(first.y).toBeCloseTo(300 - rr.r1, 9);
      for (let i = 0; i < n; i++) {
        const d = r.positions.get(`department:d${i}`)!;
        expect(dist(d, { x: 440, y: 300 })).toBeCloseTo(105, 9);
      }
    }
  });
  it('weights sectors by workers + skills + tools', () => {
    const s = departmentSectors([
      { deptId: 'a', weight: 3 },
      { deptId: 'b', weight: 1 },
      { deptId: 'c', weight: 0 },
    ]);
    expect(s[0].span / s[1].span).toBeCloseTo(3, 10);
    expect(s[2].weight).toBe(1); // max(1, n)
    expect(s[2].end - s[0].start).toBeCloseTo(TAU, 10);
  });
  it('keeps the core disc 10 units clear of the department icons at 880x600 and 640x480', () => {
    for (const size of [VIEW, { w: 640, h: 480 }]) {
      const rr = ringRadii(size);
      const coreEdge = rr.coreR + CORE_DRAW_PAD;
      const iconEdge = rr.r1 - DEPT_ICON_INSET;
      expect(iconEdge - coreEdge).toBeGreaterThanOrEqual(10);
    }
    // 880x600 by hand: ring 1 = 105, core edge 52 + 10 = 62, icon edge 105 - 14 = 91.
    expect(ringRadii(VIEW).r1 - DEPT_ICON_INSET - (R_CORE + CORE_DRAW_PAD)).toBeCloseTo(29, 9);
  });
  it('holds 17 units between any two nodes on rings 2 and 3 of the crowded fixture', () => {
    const r = restLayout(fixture);
    const ids = fixture.nodes.filter((n) => n.ring === 2 || n.ring === 3).map((n) => n.id);
    expect(ids.length).toBeGreaterThan(50);
    let min = Infinity;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) min = Math.min(min, dist(r.positions.get(ids[i])!, r.positions.get(ids[j])!));
    expect(min).toBeGreaterThanOrEqual(17);
  });
  it('puts the lead on the lead spot, a single node at its sector centre, support agents on the support ring', () => {
    const p = synthetic([{ workers: 2, lead: true, skills: 1, tools: 1 }, { workers: 1 }]);
    const r = restLayout(p);
    const rr = ringRadii(VIEW);
    const c = { x: 440, y: 300 };
    expect(dist(r.positions.get('agent:d0w0')!, c)).toBeCloseTo(rr.lead, 9);
    expect(r.angles.get('agent:d0w0')).toBeCloseTo(r.sectors[0].centre, 9);
    expect(r.angles.get('agent:d0w1')).toBeCloseTo(r.sectors[0].centre, 9); // the only ring-2 worker
    expect(r.angles.get('skill:s0@d0')).toBeCloseTo(r.sectors[0].centre, 9);
    expect(r.angles.get('agent:d1w0')).toBeCloseTo(r.sectors[1].centre, 9);
    const support = fixture.nodes.filter((n) => n.data.support === true);
    const fr = restLayout(fixture);
    support.forEach((n) => expect(dist(fr.positions.get(n.id)!, c)).toBeCloseTo(rr.support, 9));
    expect(fr.angles.get(support.sort((a, b) => (a.label < b.label ? -1 : 1))[0].id)).toBeCloseTo(-Math.PI / 2, 9);
  });
});

describe('the focused tree', () => {
  const trees = treesForAll(fixture);
  it('puts each band at H x DEPTH_FRAC', () => {
    for (const t of trees.values()) for (const b of t.bands) for (const id of b.ids) expect(t.positions.get(id)!.y).toBeCloseTo(VIEW.h * DEPTH_FRAC[b.kind], 9);
  });
  it('keeps siblings 48 apart, inside the margins, and every hop within 45 degrees', () => {
    for (const t of trees.values()) {
      expect(t.overflow, t.deptId).toBe(false);
      for (const b of t.bands) {
        const xs = b.ids.map((id) => t.positions.get(id)!.x).sort((a, c) => a - c);
        for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_BAND_GAP);
        for (const x of xs) {
          expect(x).toBeGreaterThanOrEqual(MARGIN - 1e-9);
          expect(x).toBeLessThanOrEqual(VIEW.w - MARGIN + 1e-9);
        }
      }
      for (const br of t.branches) {
        const a = t.positions.get(br.from)!;
        const c = t.positions.get(br.to)!;
        const deg = (Math.atan2(Math.abs(c.x - a.x), Math.abs(c.y - a.y)) * 180) / Math.PI;
        expect(deg, `${br.from} -> ${br.to}`).toBeLessThanOrEqual(45 + 1e-9);
      }
    }
  });
  it('staggers labels in two rows per band', () => {
    for (const t of trees.values())
      for (const b of t.bands) {
        const sorted = [...b.ids].sort((a, c) => t.positions.get(a)!.x - t.positions.get(c)!.x);
        sorted.forEach((id, i) => expect(t.labelRow.get(id) ?? 0).toBe(sorted.length > 1 ? i % 2 : 0));
      }
  });
  it('keeps a single child centred', () => {
    const p = synthetic([{ workers: 1, skills: 1, tools: 1 }]);
    const t = treeLayout(p, 'department:d0');
    expect(t.positions.get('agent:d0w0')!.x).toBe(440);
    expect(t.positions.get('skill:s0@d0')!.x).toBe(440);
    expect(t.positions.get('tool:t0@d0')!.x).toBe(440);
    expect(t.positions.get('department:d0')!.x).toBe(440);
  });
  it('draws a shared tool or skill once, over its primary owner (first owner by slug)', () => {
    const p = synthetic([{ workers: 3 }]);
    // One tool used by the agents with slugs a0-2 and a0-1: a0-1 is primary.
    p.nodes.push({ id: 'tool:shared@d0', kind: 'tool', label: 'shared', parent_id: 'department:d0', ring: 4, status: 'idle', data: { name: 'shared', used_by: ['agent:d0w2', 'agent:d0w1'] } });
    p.edges.push({ source: 'agent:d0w2', target: 'tool:shared@d0', kind: 'uses_tool' }, { source: 'agent:d0w1', target: 'tool:shared@d0', kind: 'uses_tool' });
    const t = treeLayout(p, 'department:d0');
    expect(t.bands.find((b) => b.kind === 'tool')!.ids).toEqual(['tool:shared@d0']);
    expect(t.positions.get('tool:shared@d0')!.x).toBeCloseTo(t.positions.get('agent:d0w1')!.x, 9);
    const into = t.branches.filter((b) => b.to === 'tool:shared@d0');
    expect(into).toEqual([{ from: 'agent:d0w1', to: 'tool:shared@d0', depth: 2 }]);
  });
  it('marks overflow when a band cannot fit the cone, keeping the gap', () => {
    const t = treeLayout(synthetic([{ workers: 9 }]), 'department:d0');
    expect(t.overflow).toBe(true);
    const xs = t.bands.find((b) => b.kind === 'worker')!.ids.map((id) => t.positions.get(id)!.x);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_BAND_GAP);
  });
  it('packs a row by least squares with the gap and the margins', () => {
    expect(packRow([400, 400, 400], 50, 0, 1000).xs).toEqual([350, 400, 450]);
    expect(packRow([0, 10], 50, 100, 1000).xs).toEqual([100, 150]);
    expect(packRow([0, 0, 0], 50, 0, 60).fits).toBe(false);
  });
  it('tapers branches 2.8, 2.0, 1.2 and draws them as cubic beziers', () => {
    expect([0, 1, 2, 3].map(branchWidth)).toEqual([2.8, 2.0, 1.2, 1.2]);
    expect(branchPath({ x: 0, y: 100 }, { x: 40, y: 0 })).toMatch(/^M0\.00 100\.00 C[-\d. ]+ 40\.00 0\.00$/);
    // A quadratic bow of 0.12: the control point sits 0.12 x length off the chord.
    expect(edgeArc({ x: 0, y: 0 }, { x: 100, y: 0 })).toBe('M0.00 0.00 Q50.00 12.00 100.00 0.00');
  });
});

describe('the wheel', () => {
  it('focusWheel and wheelStageGeom match the hand-computed numbers at 880x600', () => {
    const fw = focusWheel(VIEW);
    // hub (W/2, 1.3 H) = (440, 780); scale = (780 - 0.76 x 600) / 105 = 324 / 105.
    expect(fw.hub).toEqual({ x: 440, y: 780 });
    expect(fw.scale).toBeCloseTo(324 / 105, 12);
    expect(fw.stageAngle).toBe(-Math.PI / 2);
    expect(fw.squeeze).toBe(0.45);
    const g = wheelStageGeom(VIEW);
    // dx = 440 - 76 = 364; dy = 0.13 x 600 = 78; R = (364^2 + 78^2) / 156 = 138580 / 156.
    expect(g.dx).toBe(364);
    expect(g.dy).toBeCloseTo(78, 12);
    expect(g.R).toBeCloseTo(138580 / 156, 9);
    expect(g.R).toBeCloseTo(888.3333, 3);
    expect(g.hub.x).toBe(440);
    expect(g.hub.y).toBeCloseTo(456 + 138580 / 156, 9);
    expect(g.step).toBeCloseTo(Math.asin(364 / (138580 / 156)), 12);
    expect(g.step).toBeCloseTo(0.42217, 4);
    // One step either way lands dy lower at the canvas sides: (76, 534) and (804, 534).
    expect(rimPoint(-1).x).toBeCloseTo(76, 9);
    expect(rimPoint(1).x).toBeCloseTo(804, 9);
    expect(rimPoint(1).y).toBeCloseTo(534, 9);
    expect(rimPoint(0).x).toBeCloseTo(440, 9);
    expect(rimPoint(0).y).toBeCloseTo(456, 9);
  });
  it('turns the focused sector to the stage, scaled about the sunk hub', () => {
    const r = restLayout(fixture);
    const s = r.sectors[2];
    const dept = r.positions.get(s.deptId)!;
    const p = focusWheelTransform(dept, s.centre, s.centre);
    // The focused department lands where the tree puts it: (W/2, 0.76 H).
    expect(p.x).toBeCloseTo(440, 9);
    expect(p.y).toBeCloseTo(456, 9);
    // A neighbour keeps its angle squeezed toward the stage by 0.45.
    const n = r.sectors[3];
    const q = focusWheelTransform(r.positions.get(n.deptId)!, n.centre, s.centre);
    const fw = focusWheel();
    expect(Math.atan2(q.y - fw.hub.y, q.x - fw.hub.x)).toBeCloseTo(-Math.PI / 2 + (n.centre - s.centre) * 0.45, 9);
  });
  it('steps the shortest way round, wraps, and never unwinds', () => {
    expect(shortestTurn(0, 1, 6)).toBe(1);
    expect(shortestTurn(0, 5, 6)).toBe(-1);
    expect(shortestTurn(5, 0, 6)).toBe(1);
    expect(shortestTurn(0, 3, 6, 1)).toBe(3);
    expect(shortestTurn(0, 3, 6, -1)).toBe(-3);
    expect(shortestTurn(2, 2, 6)).toBe(0);
    let s = { index: 0, turn: 0 };
    for (let i = 0; i < 7; i++) s = stepWheel(s, 1, 6);
    expect(s).toEqual({ index: 1, turn: 7 });
    s = stepWheel(stepWheel(s, -1, 6), -1, 6);
    expect(s).toEqual({ index: 5, turn: 5 });
    expect(turnTo({ index: 5, turn: 5 }, 0, 6)).toEqual({ index: 0, turn: 6 });
    const sectors = restLayout(fixture).sectors;
    // Stepping from the last sector to the first keeps turning the same way.
    let rot = wheelRotation(0, sectors, 0);
    for (let i = 1; i <= sectors.length; i++) {
      const next = wheelRotation(rot, sectors, i, 1);
      expect(next).toBeLessThan(rot);
      expect(rot - next).toBeLessThan(Math.PI);
      rot = next;
    }
    expect(rot).toBeCloseTo(wheelRotation(0, sectors, 0) - TAU, 9);
  });
});

describe('the core constellation', () => {
  const core = coreLayout(fixture.nodes, fixture.edges);
  const tier = pickRestTier(fixture.nodes, fixture.edges);
  it('balances: centre of mass within 0.15 of the disc radius, every quadrant at least 8 %, open and at rest', () => {
    const all = [...core.folders, ...core.pages];
    const rest = [...tier.folders, ...tier.pages, ...tier.orphans];
    for (const ids of [all, rest]) {
      const b = balanceOf(core.positions, ids);
      expect(b.com).toBeLessThan(0.15);
      for (const q of b.quadrants) expect(q).toBeGreaterThanOrEqual(0.08);
    }
    for (const p of core.positions.values()) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(R_CORE);
  });
  it('sizes glyphs: pages 0.45 to 1.4, folders 2.4, orphans 0.45', () => {
    for (const id of core.pages) {
      const r = core.radius.get(id)!;
      expect(r).toBeGreaterThanOrEqual(0.45);
      expect(r).toBeLessThanOrEqual(1.4);
      if (core.orphans.has(id)) expect(r).toBe(0.45);
    }
    for (const id of core.folders) expect(core.radius.get(id)).toBe(2.4);
  });
  it('rests on every folder, at most 96 pages round-robin over 12 sectors, and every 3rd orphan', () => {
    const folders = fixture.nodes.filter((n) => n.kind === 'knowledge_folder').map((n) => n.id).sort();
    expect([...tier.folders].sort()).toEqual(folders);
    expect(tier.pages.length).toBe(REST_TIER_MAX);
    const linked = fixture.nodes.filter((n) => n.kind === 'knowledge_page' && (core.degree.get(n.id) ?? 0) > 0);
    expect(linked.length).toBeGreaterThan(REST_TIER_MAX);
    const kept = new Set(tier.pages);
    const per = Array.from({ length: REST_SECTORS }, () => ({ kept: 0, size: 0, best: [] as GraphNode[] }));
    for (const n of linked) {
      const s = per[sectorIndex(core.angle.get(n.id)!)];
      s.size++;
      s.best.push(n);
      if (kept.has(n.id)) s.kept++;
    }
    // Round-robin: no sector holds more than one page over any sector that still had pages left.
    const maxKept = Math.max(...per.map((s) => s.kept));
    for (const s of per) if (s.kept < s.size) expect(maxKept - s.kept).toBeLessThanOrEqual(1);
    // Best-linked first in each sector.
    for (const s of per) {
      const deg = (n: GraphNode) => core.degree.get(n.id) ?? 0;
      const keptDeg = s.best.filter((n) => kept.has(n.id)).map(deg);
      const dropDeg = s.best.filter((n) => !kept.has(n.id)).map(deg);
      if (keptDeg.length && dropDeg.length) expect(Math.min(...keptDeg)).toBeGreaterThanOrEqual(Math.max(...dropDeg));
    }
    const orphans = [...core.orphans];
    expect(orphans.length).toBeGreaterThan(3);
    expect(tier.orphans).toEqual(orphans.filter((_, i) => i % 3 === 0));
    for (const id of tier.pages) expect(core.orphans.has(id)).toBe(false);
  });
  it('splits notes into three layers by hash and picks 14 synapse links', () => {
    const layers = partitionLayers(core.pages, 3);
    expect(layers).toHaveLength(3);
    expect(layers.flat().sort()).toEqual([...core.pages].sort());
    expect(partitionLayers(core.pages, 3)).toEqual(layers);
    const syn = pickSynapses(fixture.edges);
    expect(syn).toHaveLength(SYNAPSES);
    for (const e of syn) expect(['related', 'cites']).toContain(e.kind);
    expect(pickSynapses([...fixture.edges].reverse())).toEqual(syn);
  });
});

describe('the camera', () => {
  const c = { x: 440, y: 300 };
  it('ranks selected note, then core dive, then org selection, then the rest frame', () => {
    const note = { x: 450, y: 310 };
    const sel = { x: 600, y: 200 };
    expect(cameraRect({ note, coreOpen: true, selected: sel })).toEqual(cameraRect({ note }));
    expect(cameraRect({ note }).w).toBeCloseTo(880 * ZOOM.NOTE, 9);
    expect(cameraRect({ coreOpen: true, selected: sel }).w).toBeCloseTo(880 * ZOOM.CORE, 9);
    expect(cameraRect({ selected: sel }).w).toBeCloseTo(880 * ZOOM.NODE, 9);
    expect(cameraRect({})).toEqual(homeRect());
    // Inside a focused tree: soft, no pan, held on the screen centre.
    const soft = cameraRect({ selected: sel, focused: true });
    expect(soft.w).toBeCloseTo(880 * ZOOM.NODE_SOFT, 9);
    expect(soft.x + soft.w / 2).toBeCloseTo(c.x, 9);
    expect(soft.y + soft.h / 2).toBeCloseTo(c.y, 9);
    // The rest and tree frame breathe out 6 % past the canvas.
    expect(homeRect()).toEqual({ x: -52.8, y: -36, w: 880 * 1.12, h: 600 * 1.12 });
  });
  it('keeps the aspect and clamps zooms inside the canvas', () => {
    for (const p of [{ x: 0, y: 0 }, { x: 880, y: 600 }, { x: 870, y: 5 }]) {
      const r = cameraRect({ selected: p });
      expect(r.w / r.h).toBeCloseTo(880 / 600, 9);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(880 + 1e-9);
      expect(r.y + r.h).toBeLessThanOrEqual(600 + 1e-9);
    }
    expect(cameraRect({ note: { x: 0, y: 0 } })).toMatchObject({ x: 0, y: 0 });
  });
  it('lerpRect(t = 1) snaps exactly; easing settles', () => {
    const a = { x: 1.234, y: 5.678, w: 100, h: 50 };
    const b = { x: -52.8, y: -36, w: 985.6, h: 672 };
    expect(lerpRect(a, b, 1)).toEqual(b);
    expect(lerpRect(a, b, 0)).toEqual(a);
    expect(lerpRect(a, b, 0.5).w).toBeCloseTo(542.8, 9);
    let r = a;
    let done = false;
    for (let i = 0; i < 400 && !done; i++) ({ rect: r, done } = easeRect(r, b, 0.075));
    expect(done).toBe(true);
    expect(r).toEqual(b);
    expect(camK(homeRect())).toBeCloseTo(1.12, 9);
  });
});

describe('labels', () => {
  it('cuts skill labels over 20 characters to 18 plus an ellipsis', () => {
    expect(skillLabel('Short skill')).toBe('Short skill');
    expect(skillLabel('a'.repeat(20))).toBe('a'.repeat(20));
    expect(skillLabel('a'.repeat(21))).toBe('a'.repeat(18) + '…');
  });
  it('keeps near() honest', () => expect(near(1, 1 + 1e-12)).toBe(true));
});
