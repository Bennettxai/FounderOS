import { describe, expect, it } from 'vitest';
import type { GraphNode, GraphPayload } from '../types';
import { COMPACT_MAX_DRAWN, NO_DEPARTMENT, countTeam, focusOrder, layoutTeam, teamOrbit } from './team';

/** M01-U06: the team layout is deterministic, symmetric, spaced, and collapses above 120. */

function payload(depts: { id: string; label: string; position: number; agents: number }[], extra: GraphNode[] = []): GraphPayload {
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: 'Team', status: 'live', data: {} }];
  for (const d of depts) {
    nodes.push({ id: `department:${d.id}`, kind: 'department', label: d.label, status: 'live', data: { position: d.position } });
    for (let i = 0; i < d.agents; i++) {
      nodes.push({ id: `agent:${d.id}-${i}`, kind: 'agent', label: `${d.label} ${String(i).padStart(3, '0')}`, parent_id: `department:${d.id}`, status: i === 0 ? 'running' : 'idle', data: { tier: i === 0 ? 'lead' : 'worker' } });
    }
  }
  nodes.push(...extra);
  return { nodes, edges: [], meta: { view: 'team', built_at: '', content_key: '', oe: { state: 'none', age_s: null, captured_at: null, keyword_only: false, degraded: [], warnings: [] }, counts: {}, caps_hit: { contexts: false, edges: false, entities: false }, stats: {} } };
}

const SIZE = { w: 600, h: 360 };
const four = payload([
  { id: 'a', label: 'Sales', position: 1, agents: 3 },
  { id: 'b', label: 'Ops', position: 2, agents: 3 },
  { id: 'c', label: 'Content', position: 3, agents: 3 },
  { id: 'd', label: 'Finance', position: 4, agents: 3 },
]);

function shuffle<T>(xs: T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('layoutTeam', () => {
  it('is deterministic whatever the node order', () => {
    const a = layoutTeam(four, SIZE);
    const b = layoutTeam({ ...four, nodes: shuffle(four.nodes, 7) }, SIZE);
    const pos = (l: typeof a) => Object.fromEntries(l.nodes.map((n) => [n.id, [n.x.toFixed(4), n.y.toFixed(4)]]));
    expect(pos(b)).toEqual(pos(a));
    expect(layoutTeam(four, SIZE)).toEqual(a);
  });

  it('puts core at the centre and departments on ring 1 in position order, clockwise from the top', () => {
    const l = layoutTeam(four, SIZE);
    const core = l.nodes.find((n) => n.kind === 'core')!;
    expect([core.x, core.y]).toEqual([300, 180]);
    const depts = l.nodes.filter((n) => n.kind === 'department');
    expect(depts.map((d) => d.label)).toEqual(['Sales', 'Ops', 'Content', 'Finance']);
    for (const d of depts) expect(Math.hypot(d.x - 300, d.y - 180)).toBeCloseTo(l.rings.department, 6);
    // 12 agents fit one row: every agent sits on ring 2
    for (const n of l.nodes.filter((x) => x.kind === 'agent')) expect(Math.hypot(n.x - 300, n.y - 180)).toBeCloseTo(l.rings.agent, 6);
    // the first sector's centre is a quarter turn clockwise from the top
    expect(depts[0]!.angle).toBeCloseTo(-Math.PI / 2 + Math.PI / 4, 6);
  });

  it('is symmetric for equal departments', () => {
    const l = layoutTeam(four, SIZE);
    const depts = l.nodes.filter((n) => n.kind === 'department');
    // opposite departments mirror through the centre
    expect(depts[0]!.x - 300).toBeCloseTo(-(depts[2]!.x - 300), 6);
    expect(depts[0]!.y - 180).toBeCloseTo(-(depts[2]!.y - 180), 6);
    expect(depts[1]!.x - 300).toBeCloseTo(-(depts[3]!.x - 300), 6);
    // agents spread evenly about their department's angle
    for (const s of l.sectors) {
      const angles = l.nodes.filter((n) => n.sector === s.key && n.kind === 'agent').map((n) => n.angle);
      const mean = angles.reduce((x, y) => x + y, 0) / angles.length;
      expect(mean).toBeCloseTo(s.centre, 6);
    }
  });

  it('keeps nodes apart on a busy map', () => {
    const busy = payload(Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, label: `Dept ${i}`, position: i, agents: 12 })));
    const l = layoutTeam(busy, SIZE);
    const agents = l.nodes.filter((n) => n.kind === 'agent');
    expect(agents).toHaveLength(96);
    let min = Infinity;
    for (let i = 0; i < agents.length; i++) for (let j = i + 1; j < agents.length; j++) min = Math.min(min, Math.hypot(agents[i]!.x - agents[j]!.x, agents[i]!.y - agents[j]!.y));
    expect(min).toBeGreaterThanOrEqual(2 * agents[0]!.r);
    // crowded rings stagger inward, never past the department ring
    const radii = new Set(agents.map((n) => Math.round(Math.hypot(n.x - 300, n.y - 180))));
    expect(radii.size).toBeGreaterThan(1);
    for (const r of radii) expect(r).toBeGreaterThan(l.rings.department);
    // sectors tile the circle without overlap
    const spans = l.sectors.map((s) => s.end - s.start);
    expect(spans.reduce((a, b) => a + b, 0)).toBeCloseTo(Math.PI * 2, 9);
    for (let i = 1; i < l.sectors.length; i++) expect(l.sectors[i]!.start).toBeCloseTo(l.sectors[i - 1]!.end, 9);
  });

  it('collapses the largest departments into a chip above 120 drawn nodes', () => {
    const big = payload([
      { id: 'a', label: 'Sales', position: 1, agents: 90 },
      { id: 'b', label: 'Ops', position: 2, agents: 30 },
      { id: 'c', label: 'Content', position: 3, agents: 10 },
    ]);
    const l = layoutTeam(big, SIZE);
    expect(l.drawn).toBeLessThanOrEqual(COMPACT_MAX_DRAWN);
    const chips = l.nodes.filter((n) => n.kind === 'chip');
    expect(chips.map((c) => [c.id, c.count, c.label])).toEqual([['chip:department:a', 90, '90 agents']]);
    expect(l.nodes.filter((n) => n.kind === 'agent')).toHaveLength(40);
    expect(chips[0]!.status).toBe('running');
    // at or under the cap nothing collapses
    const ok = payload([{ id: 'a', label: 'Sales', position: 1, agents: 118 }]);
    expect(layoutTeam(ok, SIZE).nodes.some((n) => n.kind === 'chip')).toBe(false);
    expect(layoutTeam(ok, SIZE).drawn).toBe(120);
  });

  it('counts people and computers without drawing them (compact), and draws people in full mode', () => {
    const p = payload([{ id: 'a', label: 'Sales', position: 1, agents: 2 }], [
      { id: 'person:u1@department:a', kind: 'person', label: 'Ada', parent_id: 'department:a', status: 'live', data: { user_id: 'u1' } },
      { id: 'person:u1@department:b', kind: 'person', label: 'Ada', parent_id: 'department:b', status: 'live', data: { user_id: 'u1' } },
      { id: 'computer:1', kind: 'computer', label: 'Mac', status: 'running', data: {} },
    ]);
    const compact = layoutTeam(p, SIZE);
    expect(compact.counts).toEqual({ departments: 1, agents: 2, people: 1, computers: 1, running: 1 });
    expect(compact.nodes.some((n) => n.kind === 'person')).toBe(false);
    expect(compact.edges.map((e) => e.kind).sort()).toEqual(['member_of', 'member_of', 'pillar']);
    const full = layoutTeam(p, SIZE, { mode: 'full' });
    expect(full.nodes.filter((n) => n.kind === 'person')).toHaveLength(1);
    expect(countTeam(p).people).toBe(1);
  });

  it('puts agents with no department in a last arc', () => {
    const p = payload([{ id: 'a', label: 'Sales', position: 1, agents: 1 }], [{ id: 'agent:loose', kind: 'agent', label: 'Conductor', status: 'idle', data: {} }]);
    const l = layoutTeam(p, SIZE);
    expect(l.sectors.map((s) => s.key)).toEqual(['department:a', NO_DEPARTMENT]);
    expect(l.nodes.find((n) => n.id === 'agent:loose')!.sector).toBeNull();
    expect(l.edges.some((e) => e.source === 'agent:loose')).toBe(false);
  });

  it('orders keyboard focus from the core, clockwise', () => {
    const order = focusOrder(layoutTeam(four, SIZE));
    expect(order[0]).toBe('core');
    expect(order).toHaveLength(1 + 4 + 12);
    expect(order.indexOf('department:a')).toBeLessThan(order.indexOf('department:b'));
  });
});

describe('team orbit', () => {
  it('lights paths only for running agents and their departments, including after an update', () => {
    const team = payload([{ id: 'a', label: 'Sales', position: 1, agents: 2 }]);
    const first = teamOrbit(team, SIZE);
    expect(first.active).toEqual(new Set(['department:a', 'agent:a-0']));
    team.nodes.find(n => n.id === 'agent:a-0')!.status = 'paused';
    expect(teamOrbit(team, SIZE).active.size).toBe(0);
  });

  it('focuses a department around the core, and recovers if that department disappears', () => {
    const focused = teamOrbit(four, SIZE, { department: 'department:b' });
    expect(focused.nodes.map(n => n.id)).toEqual(['core', 'agent:b-0', 'agent:b-1', 'agent:b-2']);
    expect(focused.nodes[0]?.label).toBe('Ops');
    expect([...focused.labels.keys()].sort()).toEqual(['agent:b-0', 'agent:b-1', 'agent:b-2']);
    expect(focused.edges.every(e => e.target === 'core')).toBe(true);
    expect(teamOrbit(four, SIZE, { department: 'gone' }).nodes).toEqual(teamOrbit(four, SIZE).nodes);
  });

  it('keeps department and agent labels within the expanded map and clear of nodes and one another', () => {
    const orbit = teamOrbit(four, { w: 840, h: 540 }, { expanded: true });
    expect(orbit.labels.size).toBe(16);
    const boxes = orbit.nodes.map(n => ({ x: n.x - n.r, y: n.y - n.r, w: 2 * n.r, h: 2 * n.r }));
    for (const label of orbit.labels.values()) {
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.y).toBeGreaterThanOrEqual(0);
      expect(label.x + label.w).toBeLessThanOrEqual(840);
      expect(label.y + label.h).toBeLessThanOrEqual(540);
      for (const box of boxes) {
        expect(label.x >= box.x + box.w || label.x + label.w <= box.x || label.y >= box.y + box.h || label.y + label.h <= box.y).toBe(true);
      }
      boxes.push(label);
    }
  });

  it('retains a large department behind a chip and lists every member when it cannot fit', () => {
    const big = payload([{ id: 'a', label: 'Customer experience', position: 1, agents: 150 }]);
    expect(teamOrbit(big, SIZE).nodes.some(n => n.kind === 'chip' && n.count === 150)).toBe(true);
    const focused = teamOrbit(big, SIZE, { department: 'department:a' });
    expect(focused.list).toBe(true);
    expect(focused.nodes.filter(n => n.kind === 'agent')).toHaveLength(150);
  });

  it('keeps a busy team navigable as a department orbit instead of overlapping avatar targets', () => {
    const busy = payload(Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, label: `Department ${i}`, position: i, agents: 12 })));
    for (const size of [SIZE, { w: 760, h: 540 }]) {
      const orbit = teamOrbit(busy, size, { expanded: size.w > 600 });
      expect(orbit.list).toBe(false);
      expect(orbit.nodes.filter(n => n.kind === 'department')).toHaveLength(8);
      expect(orbit.labels.size).toBe(8);
      expect(orbit.counts.running).toBe(8);
      expect(orbit.active.has('department:d3')).toBe(true);
    }
  });
});
