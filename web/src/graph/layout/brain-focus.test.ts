import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload, Size } from '../types';
import { brainRadial } from './brain-radial';
import { FOCUS_CAPS, brainFocus, focusSteps, rotationToSix } from './brain-focus';
import { MIN_BAND_GAP, wrapPi } from './knowledge';

/**
 * W06-14: the focused department. The ported M07 assertions (sibling gap at
 * least 48, every hop within 45 degrees), the shortest step round the wheel,
 * and the caps (12 agents, all their skills, 60 files).
 */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const load = (name: string) => JSON.parse(readFileSync(resolve(FIX, name), 'utf8')) as GraphPayload;

/** brain-530 plus a crowded department: `agents` agents with `skills` skills each, and 90 files. */
function crowded(agentCount: number, skillCount: number): GraphPayload {
  const p = load('brain-530.json');
  const nodes = [...p.nodes];
  const edges = [...p.edges];
  const dn = 'department:crowded';
  nodes.push({ id: dn, kind: 'department', label: 'Crowded', status: 'idle', data: { position: 99, tagline: 'Too much on' } });
  for (let a = 0; a < agentCount; a++) {
    const aid = `agent:crowded-${String(a).padStart(2, '0')}`;
    nodes.push({ id: aid, kind: 'agent', label: `Crowded ${a}`, parent_id: dn, status: 'idle', data: { department_id: 'crowded', tier: a === 0 ? 'lead' : 'worker', slug: `crowded-${String(a).padStart(2, '0')}` } });
    for (let s = 0; s < skillCount; s++) {
      const sid = `skill:crowded-${a}-${s}`;
      nodes.push({ id: sid, kind: 'skill', label: `s${s}`, parent_id: dn, status: 'idle', data: { slug: `crowded-${String(a).padStart(2, '0')}-${s}` } });
      edges.push({ source: aid, target: sid, kind: 'uses_skill' });
    }
  }
  for (let f = 0; f < 90; f++) nodes.push({ id: `kp:crowded-${f}`, kind: 'knowledge_page', label: `f${f}`, status: 'live', data: { department_id: 'crowded', degree: f % 11, placement: f < 24 ? 'canopy' : 'core' } });
  return { ...p, nodes, edges };
}

const SIZES: Size[] = [
  { w: 1440, h: 900 },
  { w: 1280, h: 800 },
];

function check(p: GraphPayload, size: Size, index: number) {
  const rest = brainRadial(p, size);
  const f = brainFocus({ payload: p, rest, index });
  // Sibling gap on every agent and skill row.
  for (const row of f.rows.filter((r) => r.kind !== 'files')) {
    const xs = row.ids.map((id) => f.poses.get(id)!.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1], `${row.kind} row at ${row.y}`).toBeGreaterThanOrEqual(MIN_BAND_GAP - 1e-9);
  }
  // Every hop within 45 degrees of vertical.
  for (const b of f.branches) {
    if (b.kind === 'trunk') continue;
    const a = f.poses.get(b.from)!;
    const c = f.poses.get(b.to)!;
    expect(Math.abs(c.x - a.x), `${b.from} -> ${b.to}`).toBeLessThanOrEqual(Math.abs(c.y - a.y) + 1e-9);
  }
  expect(f.overflow).toBe(false);
  return { rest, f };
}

describe('the focused tree', () => {
  it.each(SIZES)('keeps 48 px between siblings and every hop within 45 degrees on all 8 departments of brain-530 at $w x $h', (size) => {
    const p = load('brain-530.json');
    for (let i = 0; i < 8; i++) check(p, size, i);
  });

  it.each(SIZES)('holds the rules with 12 agents and their 24 skills at $w x $h, capped at 12 agents and 60 files', (size) => {
    const p = crowded(14, 2);
    const rest = brainRadial(p, size);
    const index = rest.seats.findIndex((s) => s.id === 'department:crowded');
    const { f } = check(p, size, index);
    expect(f.agents).toHaveLength(FOCUS_CAPS.agents);
    expect(f.skills).toHaveLength(24);
    expect(f.files).toHaveLength(FOCUS_CAPS.files);
    expect(f.filesTotal).toBe(90);
    // "+N" stands for the two agents left out.
    expect(f.poses.get('more:department:crowded')!.alpha).toBe(1);
  });

  it('says overflow when 36 skills cannot keep both rules, and still keeps the 48 px gap', () => {
    const p = crowded(14, 3);
    const size = { w: 1440, h: 900 };
    const rest = brainRadial(p, size);
    const f = brainFocus({ payload: p, rest, index: rest.seats.findIndex((s) => s.id === 'department:crowded') });
    expect(f.skills).toHaveLength(36);
    expect(f.overflow).toBe(true);
    for (const row of f.rows.filter((r) => r.kind === 'skills')) {
      const xs = row.ids.map((id) => f.poses.get(id)!.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_BAND_GAP - 1e-9);
    }
  });

  it('puts the seat on the seat band under the centre and the tree above it', () => {
    const p = load('brain-530.json');
    const size = { w: 1440, h: 900 };
    const rest = brainRadial(p, size);
    const f = brainFocus({ payload: p, rest, index: 3 });
    const seat = f.poses.get(rest.seats[3].id)!;
    expect(seat.x).toBeCloseTo(720, 6);
    expect(seat.y).toBeCloseTo(0.76 * 900, 6);
    for (const id of [...f.agents, ...f.skills, ...f.files]) expect(f.poses.get(id)!.y).toBeLessThan(seat.y);
    // The other fans fold (scale 0.35, alpha 0.25); seats keep their size.
    const other = rest.nodes.find((n) => n.dept === 5 && n.kind === 'agent')!;
    expect(f.poses.get(other.id)).toMatchObject({ scale: 0.35, alpha: 0.25 });
  });
});

describe('the wheel', () => {
  it('steps from seat 7 to seat 0 of 8 in 1 step, not 7, and back the same way', () => {
    expect(focusSteps(7, 0, 8)).toBe(1);
    expect(focusSteps(0, 7, 8)).toBe(-1);
    expect(focusSteps(2, 6, 8)).toBe(4);
  });

  it('turns the shortest way to 6 o\'clock, unwrapped from the previous rotation', () => {
    const p = load('brain-530.json');
    const rest = brainRadial(p, { w: 1440, h: 900 });
    const seven = brainFocus({ payload: p, rest, index: 7 });
    expect(Math.abs(wrapPi(rest.seats[7].angle + seven.rotation - Math.PI / 2))).toBeLessThan(1e-9);
    const zero = brainFocus({ payload: p, rest, index: 0, prevRotation: seven.rotation });
    // One seat apart: the turn is one wedge (45 degrees), not seven.
    expect(Math.abs(zero.turn)).toBeCloseTo(Math.PI / 4, 9);
    expect(Math.abs(rotationToSix(0, -Math.PI / 2))).toBeCloseTo(Math.PI, 9);
  });
});
