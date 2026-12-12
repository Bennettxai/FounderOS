// B-37 (spec/v3/workstreams/B-brain.md §7.5): a pulse lands on the document, else its band, else the core.
import { describe, expect, it } from 'vitest';
import { layoutDial } from './layout/dial';
import { buildModel, type Fixture } from './model';
import { docIndex, pulseTarget } from './pulse-target';
import type { InstrumentColours } from './tokens';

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
const fx: Fixture = {
  fixture: 't',
  now: '2026-12-01T00:00:00Z',
  meta: { nodes: 0, pages_total: 3, docs_cap: 1000 },
  departments: [0, 1].map((i) => ({ id: `d${i}`, name: `D${i}`, position: i, colour_token: null })),
  documents: [
    { id: 'kp:a', department: 1, age_days: 2, degree: 3, state: 'indexed', uri: 'optimal://d1/a.md' },
    { id: 'kp:u', department: null, age_days: 2, degree: 0, state: 'indexed' },
  ],
};
const m = buildModel(fx, C);
const L = layoutDial(m, 1440, 900);
const idx = docIndex(m);

describe('pulseTarget', () => {
  it('a drawn document: its square (L3) or its band point at its age radius (L1)', () => {
    const band = pulseTarget(m, L, idx, { node: 'kp:a' });
    expect(band.kind).toBe('band');
    const r = Math.hypot(band.point.x, band.point.y);
    expect(r).toBeGreaterThan(0.64 * L.R - 1e-6);
    expect(r).toBeLessThan(0.86 * L.R + 1e-6);
    expect(pulseTarget(m, L, idx, { node: 'kp:a' }, true).kind).toBe('doc');
  });
  it('found by URI as well as by node id', () => expect(pulseTarget(m, L, idx, { uri: 'optimal://d1/a.md' }).doc?.id).toBe('kp:a'));
  it('an unknown or unmapped target lands on the core ring', () => {
    expect(pulseTarget(m, L, idx, { node: 'kp:nope' }).kind).toBe('core');
    expect(pulseTarget(m, L, idx, { node: 'kp:u' }).kind).toBe('core');
    expect(pulseTarget(m, L, idx, undefined).kind).toBe('core');
  });
});
