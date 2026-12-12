import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode, GraphPayload, Size } from '../types';
import { CAPS, GAP, LABEL, RING_R, boxesOverlap, brainRadial, subLine, type BrainNode, type BrainRadialLayout } from './brain-radial';
import { SECTOR_FILL, wrapPi } from './knowledge';

/**
 * W06-13 (and the canopy half of W06-18): the rest layout at N = 0, 1, 2, 8,
 * 12 and 16 departments, at 1440x900, 1280x800 and 390x844.
 */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const load = (name: string) => JSON.parse(readFileSync(resolve(FIX, name), 'utf8')) as GraphPayload;

/** N departments, each with 8 agents (over the cap), 5 skills per agent and 30 files; 120 core files. */
function synthetic(N: number): GraphPayload {
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: 'Brain', status: 'live', data: {} }];
  const edges: GraphEdge[] = [];
  const names = ['Sales', 'Finance', 'Clients', 'Marketing', 'Tech', 'Communications', 'Operations', 'People', 'Legal', 'Product', 'Design', 'Research', 'Support', 'Partners', 'Data', 'Security'];
  for (let i = 0; i < N; i++) {
    const did = `d${String(i).padStart(2, '0')}`;
    const dn = `department:${did}`;
    nodes.push({ id: dn, kind: 'department', label: names[i], status: 'idle', data: { position: i, tagline: 'Work that matters here' } });
    for (let a = 0; a < 8; a++) {
      const aid = `agent:${did}-${a}`;
      nodes.push({ id: aid, kind: 'agent', label: `${names[i]} agent ${a}`, parent_id: dn, status: 'idle', data: { department_id: did, tier: a === 0 ? 'lead' : 'worker', slug: `${did}-a${a}` } });
      for (let s = 0; s < 5; s++) {
        const sid = `skill:${did}-${a}-${s}`;
        nodes.push({ id: sid, kind: 'skill', label: `skill ${s}`, parent_id: dn, status: 'idle', data: { slug: `${did}-${a}-${s}` } });
        edges.push({ source: aid, target: sid, kind: 'uses_skill' });
      }
    }
    nodes.push({ id: `kf:${did}`, kind: 'knowledge_folder', label: names[i], status: 'live', data: { slug: did, context_count: 30 } });
    for (let f = 0; f < 30; f++) {
      nodes.push({ id: `kp:${did}-${f}`, kind: 'knowledge_page', label: `file ${f}`, parent_id: `kf:${did}`, status: 'live', data: { department_id: did, degree: (f * 7) % 13, modified_at: `2026-11-${String(1 + (f % 28)).padStart(2, '0')}T10:00:00Z`, placement: f < 24 ? 'canopy' : 'core' } });
    }
  }
  nodes.push({ id: 'kf:inbox', kind: 'knowledge_folder', label: 'Inbox', status: 'live', data: { slug: 'inbox', context_count: 120 } });
  for (let f = 0; f < 120; f++) nodes.push({ id: `kp:inbox-${f}`, kind: 'knowledge_page', label: `inbox ${f}`, parent_id: 'kf:inbox', status: 'live', data: { degree: f % 9, placement: 'core' } });
  nodes.push({ id: 'agent:conductor', kind: 'agent', label: 'Conductor', status: 'idle', data: { support: true } });
  nodes.push({ id: 'agent:studio', kind: 'agent', label: 'Studio agent', status: 'idle', data: { support: true } });
  return { nodes, edges, meta: {} as GraphPayload['meta'] };
}

/** A seeded shuffle (no Math.random). */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const SIZES: Size[] = [
  { w: 1440, h: 900 },
  { w: 1280, h: 800 },
  { w: 390, h: 844 },
];
const COUNTS = [0, 1, 2, 8, 12, 16];
const cases = SIZES.flatMap((size) => COUNTS.map((n) => ({ size, n, label: `${n} departments at ${size.w}x${size.h}` })));
const layouts = new Map<string, BrainRadialLayout>(cases.map((c) => [c.label, brainRadial(synthetic(c.n), c.size)]));
const dist = (a: BrainNode, b: BrainNode) => Math.hypot(a.x - b.x, a.y - b.y);

describe('seats', () => {
  it.each(cases)('$label: equal angles within 0.001 rad, the first at -PI/2', ({ label, n }) => {
    const l = layouts.get(label)!;
    expect(l.seats).toHaveLength(n);
    if (!n) return;
    expect(Math.abs(wrapPi(l.seats[0].angle + Math.PI / 2))).toBeLessThan(1e-9);
    const seatNodes = l.nodes.filter((x) => x.kind === 'seat');
    for (let i = 0; i < n; i++) {
      const a = Math.atan2(seatNodes[i].y - l.centre.y, seatNodes[i].x - l.centre.x);
      expect(Math.abs(wrapPi(a - (-Math.PI / 2 + (2 * Math.PI * i) / n)))).toBeLessThan(0.001);
    }
  });
});

describe('spacing', () => {
  it.each(cases)('$label: no two nodes closer than r1 + r2 + 3 px', ({ label }) => {
    const l = layouts.get(label)!;
    const ns = l.nodes.filter((x) => x.kind !== 'core');
    let worst = Infinity;
    let pair = '';
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const slack = dist(ns[i], ns[j]) - (ns[i].r + ns[j].r + GAP);
        if (slack < worst) {
          worst = slack;
          pair = `${ns[i].id} / ${ns[j].id}`;
        }
      }
    }
    expect(worst, pair).toBeGreaterThanOrEqual(-1e-6);
  });

  it.each(cases)('$label: every department node inside its wedge (84% of 360/N)', ({ label, n }) => {
    const l = layouts.get(label)!;
    if (!n) return;
    const half = n === 1 ? Math.PI * SECTOR_FILL : (Math.PI / n) * SECTOR_FILL;
    for (const x of l.nodes) {
      if (x.dept < 0 || x.kind === 'seat') continue;
      const a = Math.atan2(x.y - l.centre.y, x.x - l.centre.x);
      expect(Math.abs(wrapPi(a - l.seats[x.dept].angle)), x.id).toBeLessThanOrEqual(half + 1e-9);
    }
  });
});

describe('caps', () => {
  it.each(cases)('$label: 6 agents then "+N", 4 skills per agent, 24 files, 96 core dots', ({ label, n }) => {
    const l = layouts.get(label)!;
    for (let i = 0; i < n; i++) {
      const agents = l.nodes.filter((x) => x.dept === i && x.kind === 'agent');
      const more = l.nodes.filter((x) => x.dept === i && x.kind === 'more');
      expect(agents.length).toBeLessThanOrEqual(CAPS.agents);
      // Every department has 8 agents: the ones not drawn are counted by "+N".
      expect(more).toHaveLength(1);
      expect(more[0].count).toBe(8 - agents.length);
      for (const a of agents) expect(l.nodes.filter((x) => x.kind === 'skill' && x.parent === a.id).length).toBeLessThanOrEqual(CAPS.skillsPerAgent);
      expect(l.nodes.filter((x) => x.dept === i && x.kind === 'file').length).toBeLessThanOrEqual(CAPS.files);
    }
    expect(l.nodes.filter((x) => x.kind === 'folder' || x.kind === 'core-file').length).toBeLessThanOrEqual(CAPS.coreDots);
  });

  it('"+N" counts the agents the server left out (data.agents - data.agents_shown) as well as any the band holds back', () => {
    // view=brain sends at most 6 agents a department, with the true count in data.agents.
    const p = synthetic(8);
    const capped: GraphPayload = {
      ...p,
      nodes: p.nodes
        .filter((x) => !(x.kind === 'agent' && /-[67]$/.test(x.id)))
        .map((x) => (x.kind === 'department' ? { ...x, data: { ...x.data, agents: 11, agents_shown: 6 } } : x)),
    };
    const l = brainRadial(capped, { w: 1440, h: 900 });
    for (let i = 0; i < 8; i++) {
      const drawn = l.nodes.filter((x) => x.dept === i && x.kind === 'agent').length;
      const more = l.nodes.filter((x) => x.dept === i && x.kind === 'more');
      expect(more).toHaveLength(1);
      expect(more[0].count).toBe(11 - drawn);
      expect(l.paged[l.seats[i].id].agents).toBe(11 - drawn);
    }
    // Every agent shown and none left out: no "+N".
    const all = brainRadial({ ...capped, nodes: capped.nodes.map((x) => (x.kind === 'department' ? { ...x, data: { ...x.data, agents: 6, agents_shown: 6 } } : x)) }, { w: 1440, h: 900 });
    expect(all.nodes.filter((x) => x.kind === 'more' && all.paged[x.parent!].agents === 0)).toHaveLength(0);
  });

  it('shows the whole rest set of brain-530 at 1440x900 and 1280x800: nothing pages but the agents the server left out', () => {
    const p = load('brain-530.json');
    const left = new Map(p.nodes.filter((n) => n.kind === 'department').map((n) => [n.id, Number(n.data.agents) - Number(n.data.agents_shown)]));
    expect([...left.values()].some((v) => v > 0)).toBe(true);
    for (const size of SIZES.slice(0, 2)) {
      const l = brainRadial(p, size);
      for (const [id, pg] of Object.entries(l.paged)) expect(pg).toEqual({ agents: left.get(id), skills: 0, files: 0 });
      for (const [id, n] of left) expect(l.nodes.filter((x) => x.kind === 'more' && x.parent === id).map((x) => x.count)).toEqual(n > 0 ? [n] : []);
      expect(l.nodes.filter((x) => x.kind === 'agent')).toHaveLength(48);
      expect(l.nodes.filter((x) => x.kind === 'skill')).toHaveLength(192);
      expect(l.nodes.filter((x) => x.kind === 'file')).toHaveLength(192);
      expect(l.nodes.length).toBeGreaterThanOrEqual(525);
    }
  });
});

describe('determinism', () => {
  it.each(cases.filter((c) => c.n >= 8))('$label: shuffled input gives the same positions to 2 decimals', ({ label, n, size }) => {
    const p = synthetic(n);
    const a = layouts.get(label)!;
    const b = brainRadial({ nodes: shuffled(p.nodes, 7 + n), edges: shuffled(p.edges, 11 + n) }, size);
    const pos = (l: BrainRadialLayout) => Object.fromEntries(l.nodes.map((x) => [x.id, `${x.x.toFixed(2)},${x.y.toFixed(2)},${x.r.toFixed(2)}`]));
    expect(pos(b)).toEqual(pos(a));
  });
});

describe('labels', () => {
  it.each(cases)('$label: visible labels never overlap and stay 8 px inside the stage', ({ label }) => {
    const l = layouts.get(label)!;
    const vis = l.labels.filter((x) => x.visible);
    for (const x of vis) {
      expect(x.x).toBeGreaterThanOrEqual(LABEL.margin);
      expect(x.y).toBeGreaterThanOrEqual(LABEL.margin);
      expect(x.x + x.w).toBeLessThanOrEqual(l.size.w - LABEL.margin);
      expect(x.y + x.h).toBeLessThanOrEqual(l.size.h - LABEL.margin);
    }
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) expect(boxesOverlap(vis[i], vis[j])).toBe(false);
  });

  it('keeps the label orbit inside the stage with 8 px to spare at the 560 px minimum height', () => {
    for (const w of [1440, 1280, 1024]) {
      const l = brainRadial(synthetic(8), { w, h: 560 });
      // The 12 o'clock label sits where the orbit puts it, unclamped, with 8 px above it.
      const top = l.labels[0];
      const natural = l.centre.y + RING_R.labels * l.R * Math.sin(-Math.PI / 2) - LABEL.h;
      expect(top.y).toBeCloseTo(natural, 6);
      expect(natural).toBeGreaterThanOrEqual(LABEL.margin);
      // And the 6 o'clock label below.
      const bottom = l.labels[4];
      expect(l.centre.y + RING_R.labels * l.R + LABEL.h).toBeLessThanOrEqual(560 - LABEL.margin);
      expect(bottom.visible).toBe(true);
      expect(l.labels.every((x) => x.visible)).toBe(true);
    }
  });
});

describe('canopy (W06-18)', () => {
  it.each(cases)('$label: every canopy dot lies between 0.76R and 0.90R', ({ label }) => {
    const l = layouts.get(label)!;
    for (const x of l.nodes.filter((n) => n.kind === 'file')) {
      const r = Math.hypot(x.x - l.centre.x, x.y - l.centre.y);
      expect(r).toBeGreaterThanOrEqual(RING_R.files[0] * l.R - 1e-9);
      expect(r).toBeLessThanOrEqual(RING_R.files[1] * l.R + 1e-9);
    }
  });

  it('puts the most-linked files in the canopy first', () => {
    const p = load('brain-530.json');
    const l = brainRadial(p, { w: 1440, h: 900 });
    const sales = l.seats[0].id.slice('department:'.length);
    const drawn = new Set(l.nodes.filter((x) => x.kind === 'file' && x.dept === 0).map((x) => x.id));
    const canopy = p.nodes.filter((n) => n.kind === 'knowledge_page' && n.data.department_id === sales && n.data.placement === 'canopy');
    expect(drawn.size).toBe(24);
    for (const n of canopy) expect(drawn.has(n.id)).toBe(true);
  });
});

describe('timing', () => {
  it('lays out brain-230 in 3 ms and brain-530 in 8 ms in Node (median of 20)', () => {
    const med = (name: string) => {
      const p = load(name);
      const ts: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        brainRadial(p, { w: 1440, h: 900 });
        ts.push(performance.now() - t0);
      }
      return ts.sort((a, b) => a - b)[10];
    };
    expect(med('brain-230.json')).toBeLessThanOrEqual(3);
    expect(med('brain-530.json')).toBeLessThanOrEqual(8);
  });
});

describe('sub-lines', () => {
  it("are the tagline's first 3 words, never ending on a joining word or a comma", () => {
    expect(subLine('Pipeline and closing')).toBe('Pipeline and closing');
    expect(subLine('Hiring and the team')).toBe('Hiring');
    expect(subLine('Books, billing and cash')).toBe('Books, billing');
    expect(subLine('Inbox, calls and posts')).toBe('Inbox, calls');
    expect(subLine('Work that matters here')).toBe('Work that matters');
  });
});
