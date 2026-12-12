// The controller's moves, without a GPU: B-29 (rotate-to-six, the short way, no overshoot), B-31 (grow
// timing), B-32 (no blank frame), B-36 (the sweep only between ingest.started and .finished), B-37 (at
// most 32 pulses, the rest in the count), B-38 (Calm cuts every move and stops the loop).
import { describe, expect, it } from 'vitest';
import { buildModel, type Fixture } from '../model';
import type { InstrumentColours } from '../tokens';
import { easeInstrument as easeOf } from '../ease';
import { InstrumentController, shortestTurn } from './controller';

const C = {
  ground: [0, 0, 0, 1],
  ink100: [1, 1, 1, 1],
  ink56: [1, 1, 1, 0.56],
  ink24: [1, 1, 1, 0.24],
  signal: [1, 0.6, 0, 1],
  alert: [1, 0, 0, 1],
  dept: Array.from({ length: 8 }, () => [0.4, 0.5, 0.7, 1]),
  css: {},
  deptCss: [],
  mono: 'monospace',
  display: 'sans-serif',
} as unknown as InstrumentColours;

function fixture(): Fixture {
  const departments = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, name: `Dept ${i}`, position: i, colour_token: null, groups: ['G'] }));
  return {
    fixture: 't',
    now: '2026-12-01T00:00:00Z',
    meta: { nodes: 0, pages_total: 100, docs_cap: 1000 },
    departments,
    agents: departments.flatMap((d, i) =>
      Array.from({ length: 5 }, (_, j) => ({ id: `a${i}-${j}`, name: `A${j}`, department_id: d.id, lead: j === 0, state: 'idle' as const, seed: i * 7 + j, hired_at: '' })),
    ),
    skills: departments.flatMap((d, i) =>
      Array.from({ length: 6 }, (_, j) => ({ id: `s${i}-${j}`, name: `S${j}`, department_id: d.id, agent_id: `a${i}-${j % 5}`, group: 'G', state: 'idle' as const, runs: 0, last_run_at: '' })),
    ),
    documents: Array.from({ length: 100 }, (_, k) => ({ id: `doc${k}`, department: k % 8, age_days: k, degree: k % 5, state: 'indexed' as const })),
  };
}

function ctl() {
  const c = new InstrumentController({ colours: C, measure: (t, s) => t.length * s * 0.6, dpr: 2, W: 1440, H: 900 });
  c.setModel(buildModel(fixture(), C));
  return c;
}

describe('rotate-to-six (§7.6)', () => {
  it('seat 7 of 8 turns 45 degrees, not 315', () => {
    // Slot 7 sits at 180 + 7 * 45 = 495 = 135 degrees: the short way to 180 is +45.
    expect(shortestTurn(135, 180)).toBe(45);
    const c = ctl();
    c.enterDepartment(7, 0);
    expect(c.transition?.kind).toBe('dive');
    expect((c.transition as { turn: number }).turn).toBe(45);
  });
  it('the angle never passes its target, and lands on it', () => {
    const c = ctl();
    c.enterDepartment(3, 0); // 315 to 180: -135
    const tr = c.transition as { rot0: number; turn: number; end: number };
    // Sample the eased turn: monotonic towards the target, never past it.
    let last = 0;
    for (let t = 0; t <= 900; t += 16) {
      const k = Math.abs(tr.turn * easeOf(t / 900));
      expect(k).toBeGreaterThanOrEqual(last - 1e-9);
      expect(k).toBeLessThanOrEqual(Math.abs(tr.turn) + 1e-9);
      last = k;
    }
    for (let t = 0; t <= tr.end + 16; t += 16) c.frame(t);
    expect(c.transition).toBeNull();
    expect(c.rotation).toBeCloseTo((((tr.rot0 + tr.turn) % 360) + 360) % 360, 9);
  });
  it('within 2 degrees, no rotation: the dive runs from 0 and grows from 420', () => {
    const c = ctl();
    c.enterDepartment(0, 0); // Slot 0 already sits at 180.
    const tr = c.transition as { turn: number; diveAt: number; growAt: number };
    expect(tr.turn).toBe(0);
    expect(tr.diveAt).toBe(0);
    expect(tr.growAt).toBe(420);
  });
});

describe('no blank frame (B-32)', () => {
  it('every 16 ms of every level change draws at least one creature or shape', () => {
    const c = ctl();
    const run = (start: number) => {
      let t = start;
      do {
        const f = c.frame(t);
        if (f.transition) expect(f.blank, `t=${t}`).toBe(false);
        t += 16;
      } while (c.transition);
      return t;
    };
    c.enterDepartment(3, 0);
    let t = run(0);
    c.neighbour(1, t);
    t = run(t);
    c.back(t);
    t = run(t);
    c.enterCore(t);
    t = run(t);
    c.back(t);
    run(t);
  });
});

describe('the sweep (§7.4)', () => {
  it('runs only between ingest.started and ingest.finished, one arm for concurrent ingests', () => {
    const c = ctl();
    expect(c.sweepActive).toBe(false);
    c.feed({ type: 'ingest.progress', at: '', ingest_id: 'x', done: 1, total: 2 }, 0);
    // A progress with no start still opens the arm: K6 sends started first; the arm follows the ingest set.
    c.feed({ type: 'ingest.finished', at: '', ingest_id: 'x' }, 10);
    expect(c.sweepActive).toBe(false);
    c.feed({ type: 'ingest.started', at: '', ingest_id: 'a', source: 'uploads', done: 0, total: 10 }, 100);
    c.feed({ type: 'ingest.started', at: '', ingest_id: 'b', source: 'drive', done: 0, total: 5 }, 120);
    expect(c.sweepActive).toBe(true);
    c.feed({ type: 'ingest.finished', at: '', ingest_id: 'a' }, 200);
    expect(c.sweepActive).toBe(true);
    c.feed({ type: 'ingest.finished', at: '', ingest_id: 'b' }, 300);
    expect(c.sweepActive).toBe(false);
  });
  it('60 s with no events keeps it off', () => {
    const c = ctl();
    for (let t = 0; t < 60_000; t += 1000) c.frame(t);
    expect(c.sweepActive).toBe(false);
  });
});

describe('pulses (§7.5)', () => {
  it('40 reads give at most 32 at once; the rest collapse into the count', () => {
    const c = ctl();
    for (let k = 0; k < 40; k++) c.feed({ type: 'knowledge.read', at: '', agent_id: `a${k % 8}-${k % 5}`, target: { node: `doc${k}` } }, 1000);
    expect(c.pulses.length).toBe(32);
    expect(c.overflow).toBe(8);
    expect(c.frame(1250).pulses).toBe(32);
    expect(c.frame(1600).pulses).toBe(0);
  });
  it('no pulses when OE is down, none or a snapshot; none without an agent on the dial', () => {
    const c = ctl();
    c.feed({ type: 'knowledge.read', at: '', agent_id: 'nobody', target: {} }, 0);
    expect(c.pulses.length).toBe(0);
    for (const state of ['down', 'none', 'snapshot'] as const) {
      c.oe = { state };
      c.feed({ type: 'knowledge.read', at: '', agent_id: 'a0-0', target: {} }, 0);
      expect(c.pulses.length).toBe(0);
    }
  });
  it('node.* and graph.changed ask for a refetch', () => {
    const c = ctl();
    expect(c.feed({ type: 'graph.changed', at: '' }, 0)).toBe('refetch');
    expect(c.feed({ type: 'node.added', at: '' }, 0)).toBe('refetch');
  });
});

describe('Calm (§7.1, B-38)', () => {
  it('every move is an instant cut, and a settled frame stops the loop', () => {
    const c = ctl();
    c.setCalm(true, 0);
    c.enterDepartment(3, 0);
    expect(c.transition).toBeNull();
    expect(c.level).toBe('department');
    expect(c.rotation).toBeCloseTo(225, 9);
    const f = c.frame(10);
    expect(f.animating).toBe(false);
    expect(c.busy(10)).toBe(false);
    c.back(20);
    expect(c.transition).toBeNull();
    expect(c.level).toBe('dial');
  });
  it('pulses under Calm are 600 ms static highlights', () => {
    const c = ctl();
    c.setCalm(true, 0);
    c.feed({ type: 'knowledge.write', at: '', agent_id: 'a0-0', target: { node: 'doc0' } }, 0);
    expect(c.frame(550).pulses).toBe(1);
    expect(c.frame(650).pulses).toBe(0);
  });
});
