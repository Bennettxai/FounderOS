// @vitest-environment node
/**
 * W16-14: the record generator on a fixture measure (run by web's vitest:
 * `cd web && npx vitest run ../scripts/fos/parity/gen-records.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOLERANCE, parseRecord } from '../../../web/tests/e2e/layout/harness/record.ts';
import { formatJson, generateRecord, specSource } from './gen-records.mjs';

const box = (x: number, y: number, w: number, h: number) => ({ count: 1, visible: true, box: { x, y, w, h }, clipped: false, sticky: false, loading: false, cols: null });

const measurement = (regions: Record<string, ReturnType<typeof box>>, content = { x: 264, y: 80, w: 1144, h: 1600 }) => ({
  url: '/x',
  viewport: { w: 1440, h: 900 },
  content,
  contentFrom: 'main',
  main: { x: 232, y: 52, w: 1208, h: 1700 },
  doc: { scrollW: 1440, scrollH: 1755, innerW: 1440, innerH: 900, clientW: 1440 },
  page: { tall: true, scrollsBy: 'document' },
  scrollers: [],
  regions,
});

const MEASURE = {
  screen: 'demo',
  glados_sha: '35231b1b27a69103f6932a7d69dbbe8191375390',
  measured: '2026-11-24',
  captures: {
    demo: {
      state: 'ready',
      at: 1440,
      url: '/x',
      regions: ['demo.head', 'demo.a', 'demo.b', 'demo.c'],
      measurement: measurement({
        'demo.head': box(264, 80, 1144, 81.4),
        'demo.a': box(264, 185, 300.2, 1139),
        'demo.b': box(584.2, 185, 507.6, 1451),
        'demo.c': box(1111.8, 185, 296.2, 468),
      }),
    },
    'demo--other': {
      state: 'ready',
      at: 1440,
      url: '/x',
      regions: ['demo.b', 'demo.card'],
      measurement: measurement({ 'demo.b': box(584, 185, 508, 1200), 'demo.card': box(584, 1095.4, 508, 293.6) }),
    },
    'demo@390': { state: 'ready', at: 390, url: '/x', regions: ['demo.a'], measurement: measurement({ 'demo.a': box(96, 80, 262, 400) }, { x: 96, y: 80, w: 262, h: 900 }) },
  },
};

const ANNOTATION = {
  screen: 'demo',
  owner: 'W04',
  route: '/x',
  phase: 'P5',
  captures: ['demo.png'],
  states: { ready: { mock: 'homeMock:ready', capture: 'demo.png' } },
  regions: [
    { id: 'demo.head' },
    { id: 'demo.a', row: 'cols', measure: ['w'] },
    { id: 'demo.b', row: 'cols', measure: ['w'] },
    { id: 'demo.c', row: 'cols', measure: ['w'] },
    { id: 'demo.card', parent: 'demo.b', measure: ['w', 'h'] },
  ],
  order: [['demo.head'], ['demo.a', 'demo.b', 'demo.c']],
  children_order: {},
  gaps: { cols: 'measure' },
  scroll: { page: true, inner: [] },
  overrides: [],
  at390: null,
};

const gen = (annotation: object = ANNOTATION, measure: object = MEASURE) =>
  generateRecord({ annotation, measure, captureOrder: ['demo', 'demo--other', 'demo@390'], measuresPath: 'research/v2/layout-measures/gladOS/demo.json', tolerance: DEFAULT_TOLERANCE });

describe('gen-records', () => {
  it('takes sizes, gaps, the content width and hints from the measures', () => {
    const r = parseRecord(gen(), 'generated');
    expect(r.content.w).toBe(1144);
    expect(r.source).toEqual({ glados_sha: '35231b1b2', measured: '2026-11-24', captures: ['demo.png'], measures: 'research/v2/layout-measures/gladOS/demo.json' });
    const g = Object.fromEntries(r.regions.map((x) => [x.id, x]));
    expect(g['demo.a']).toEqual({ id: 'demo.a', row: 'cols', w: 300, gladOS: [0, 105, 300, 1139] });
    expect(g['demo.b']!.w).toBe(508);
    expect(g['demo.c']!.w).toBe(296);
    // Only the sizes the annotation asks for.
    expect(g['demo.head']!.w).toBeUndefined();
    // A region only one capture shows comes from that capture.
    expect(g['demo.card']).toMatchObject({ w: 508, h: 294, gladOS: [320, 1015, 508, 294] });
    // The row gap is the mean of the measured gaps, rounded: (20 + 20) / 2.
    expect(r.gaps).toEqual({ cols: 20 });
    expect(r.status).toBe('pending');
    expect(r.tolerance).toEqual(DEFAULT_TOLERANCE);
  });

  it('keeps the annotations: states, order, kinds, status, tolerance changes', () => {
    const r = gen({ ...ANNOTATION, status: 'enforced', tolerance: { w_pts: 3 }, row_align: { cols: 'center' } });
    expect(r.status).toBe('enforced');
    expect(r.tolerance.w_pts).toBe(3);
    expect(r.tolerance.h_pct).toBe(DEFAULT_TOLERANCE.h_pct);
    expect(r.row_align).toEqual({ cols: 'center' });
    expect(r.order).toEqual(ANNOTATION.order);
    expect(r.states).toEqual(ANNOTATION.states);
  });

  it('fails when a size it asks for was never measured', () => {
    const a = { ...ANNOTATION, regions: [...ANNOTATION.regions, { id: 'demo.ghost', measure: ['w'] }] };
    expect(() => gen(a)).toThrow(/demo.ghost asks for w but no capture shows it/);
    const hidden = structuredClone(MEASURE);
    hidden.captures.demo.measurement.regions['demo.c'].visible = false;
    expect(() => gen(ANNOTATION, hidden)).toThrow(/demo.c asks for w but no capture shows it/);
    const noSize = { ...ANNOTATION, regions: ANNOTATION.regions.map((g) => (g.id === 'demo.c' ? { id: 'demo.c', row: 'cols' } : g)) };
    expect(() => gen(noSize, hidden)).toThrow(/no capture shows every region of row cols/);
  });

  it('writes stable JSON and a thin spec', () => {
    const text = formatJson(gen());
    expect(text).toBe(formatJson(JSON.parse(text)));
    expect(text).toContain('{"id": "demo.a", "row": "cols", "w": 300, "gladOS": [0, 105, 300, 1139]}');
    expect(specSource('demo')).toContain("layoutSpec('demo');");
  });
});
