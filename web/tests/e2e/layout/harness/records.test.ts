// @vitest-environment node
/**
 * W16-01, W16-02, W16-09, W16-16: the record schema and loader, the eleven
 * records, the layout project's server, and the parity doc.
 *
 *   npx vitest run tests/e2e/layout/harness/records.test.ts
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayout } from './checks.ts';
import type { Measurement } from './measure.ts';
import {
  DEFAULT_TOLERANCE,
  KEPT_RECORDS_DIR,
  KEPT_SCREENS,
  PARITY_SCREENS,
  RECORDS_DIR,
  loadRecords,
  parseRecord,
  recordJsonSchema,
  stateDef,
  toleranceFor,
  type LayoutRecord,
} from './record.ts';

const ROOT = new URL('../../../../../', import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, ROOT), 'utf8');
const records = loadRecords();
const byScreen = new Map(records.map((r) => [r.screen, r]));
const kept = loadRecords(KEPT_RECORDS_DIR);

/** A small valid record to break on purpose. */
function minimal(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    screen: 'x',
    owner: 'W16',
    route: '/',
    phase: 'P1',
    status: 'pending',
    source: { glados_sha: '35231b1b2', measured: '2026-11-24', captures: ['x.png'], measures: 'x.json' },
    viewport: { w: 1440, h: 900 },
    content: { w: 1000 },
    states: { ready: 'xMock:ready' },
    regions: [{ id: 'x.a', w: 500 }, { id: 'x.b', w: 500, estimated: true }],
    order: [['x.a'], ['x.b']],
    children_order: {},
    gaps: {},
    scroll: { page: true, inner: [] },
    tolerance: DEFAULT_TOLERANCE,
    overrides: [],
    at390: null,
    ...patch,
  };
}

/** A measurement with these region boxes in a 1000 px content box at x 0. */
function measured(boxes: Record<string, [number, number, number, number]>): Measurement {
  return {
    url: '/',
    viewport: { w: 1440, h: 900 },
    content: { x: 0, y: 0, w: 1000, h: 800 },
    contentFrom: 'main',
    main: { x: 0, y: 0, w: 1000, h: 800 },
    doc: { scrollW: 1440, scrollH: 900, innerW: 1440, innerH: 900, clientW: 1440 },
    page: { tall: false, scrollsBy: null },
    scrollers: [],
    regions: Object.fromEntries(
      Object.entries(boxes).map(([id, [x, y, w, h]]) => [id, { id, count: 1, visible: true, box: { x, y, w, h }, clipped: false, sticky: false, loading: false, cols: null }]),
    ),
  };
}

/** The §3.6 table: owner, phase, captures. */
const TABLE: Record<string, { owner: string; phase: string; captures: string[]; at390: boolean }> = {
  home: { owner: 'W04', phase: 'P5', captures: ['home.png', 'home--full.png', 'home@390.png', 'home--usage-heatmap.png'], at390: false },
  usage: { owner: 'W04', phase: 'P5', captures: ['usage--sample.png'], at390: false },
  brain: { owner: 'W06', phase: 'P2', captures: ['brain.png', 'brain--full.png'], at390: false },
  skills: { owner: 'W07', phase: 'P3', captures: ['skills.png', 'skills--full.png'], at390: false },
  blueprint: { owner: 'W08', phase: 'P3', captures: ['blueprint.png', 'blueprint--everything.png'], at390: false },
  'studio-chat': { owner: 'W09', phase: 'P4', captures: ['studio.png', 'studio--chats-open.png', 'studio--thread.png', 'studio--thread-full.png', 'studio@390.png', 'studio--thread@390.png'], at390: true },
  'studio-library': { owner: 'W09', phase: 'P4', captures: ['studio-library.png', 'studio-library--assets.png', 'studio-library--rules.png', 'studio-library-styles-talking-head-reel.png'], at390: false },
  'studio-queue': { owner: 'W09', phase: 'P4', captures: ['studio-queue.png', 'studio-queue--editor.png'], at390: false },
  'studio-watch': { owner: 'W09', phase: 'P4', captures: ['studio-edit-DEMO-H2B1.png', 'studio-edit-DEMO-H2B1@390.png'], at390: true },
  'lab-top': { owner: 'W10', phase: 'P4', captures: ['lab.png'], at390: false },
  funnel: { owner: 'W11', phase: 'P4', captures: ['funnel.png', 'funnel--full.png', 'funnel--not-set-up.png'], at390: false },
};

/**
 * Checks GladOS's own pages fail, each with its reason. Everything else in every
 * measured capture must pass its record.
 */
const GLADOS_EXCEPTIONS: Record<string, string> = {};

describe('W16 layout records', () => {
  it('schema', () => {
    expect(records.length).toBeGreaterThan(0);
    for (const r of records) expect(() => parseRecord(r, r.screen)).not.toThrow();
    // records.schema.json is the zod schema as JSON Schema, current.
    expect(JSON.parse(readFileSync(`${RECORDS_DIR}/records.schema.json`, 'utf8'))).toEqual(JSON.parse(JSON.stringify(recordJsonSchema())));
    // Kinds: fluid by default, fixed in px, bleed, centred, panning.
    expect(() => parseRecord(minimal({ regions: [{ id: 'x.a', fixed: true }] }))).toThrow(/fixed width but no w/);
    expect(() => parseRecord(minimal({ regions: [{ id: 'x.a', bleed: 'everywhere' }] }))).toThrow(/bleed/);
    expect(() => parseRecord(minimal({ regions: [{ id: 'y.a' }], order: [] }))).toThrow(/must start with "x."/);
    expect(() => parseRecord(minimal({ order: [['x.zzz']] }))).toThrow(/unknown region x.zzz/);
    expect(() => parseRecord(minimal({ regions: [{ id: 'x.a' }, { id: 'x.a' }], order: [] }))).toThrow(/duplicate region x.a/);
    expect(() => parseRecord(minimal({ states: { ready: 'nope' } }))).toThrow(/<module>Mock:<state>/);
    expect(() => parseRecord(minimal({ states: { ready: 'xMock:ready', empty: { mock: 'xMock:empty', keeps: 'gone' } } }))).toThrow(/unknown state gone/);
    expect(() => parseRecord(minimal({ surprise: 1 }))).toThrow();
  });

  it('override without reason fails', () => {
    expect(() => parseRecord(minimal({ overrides: [{ region: 'x.a', check: 'width', tolerance: 5 }] }))).toThrow(/reason/);
    expect(() => parseRecord(minimal({ overrides: [{ region: 'x.a', check: 'width', tolerance: 5, reason: 'short' }] }))).toThrow(/needs a reason/);
    expect(() => parseRecord(minimal({ overrides: [{ region: 'x.a', check: 'width', reason: 'a reason with no effect at all' }] }))).toThrow(/tolerance or skip/);
    const ok = parseRecord(minimal({ overrides: [{ region: 'x.a', check: 'width', tolerance: 5, reason: 'GladOS wraps this card at 1440' }] }));
    expect(toleranceFor(ok, 'w_pts', { check: 'width', region: 'x.a' })).toEqual({ value: 5, skip: false, source: 'override', reason: 'GladOS wraps this card at 1440' });
    // The override widens the check it names and nothing else.
    const r = checkLayout(ok, measured({ 'x.a': [0, 0, 540, 10], 'x.b': [0, 20, 500, 10] }), { state: 'ready' });
    expect(r.failures).toEqual([]);
  });

  it('estimated doubles tolerance', () => {
    const r = parseRecord(minimal());
    expect(toleranceFor(r, 'w_pts', { check: 'width', region: 'x.a' }).value).toBe(2.5);
    expect(toleranceFor(r, 'w_pts', { check: 'width', region: 'x.b' })).toEqual({ value: 5, skip: false, source: 'estimated' });
    // 4 points off: the estimated region passes, the measured one fails.
    const run = checkLayout(r, measured({ 'x.a': [0, 0, 540, 10], 'x.b': [0, 20, 540, 10] }), { state: 'ready' });
    expect(run.failures.map((f) => `${f.check} ${f.region}`)).toEqual(['width x.a']);
    expect(run.results.find((x) => x.region === 'x.b' && x.check === 'width')!.message).toContain('estimated');
  });

  it('every parity screen has a record', () => {
    expect([...byScreen.keys()].sort()).toEqual([...PARITY_SCREENS].sort());
    for (const [screen, row] of Object.entries(TABLE)) {
      const r = byScreen.get(screen)!;
      expect({ screen, owner: r.owner, phase: r.phase, at390: r.at390 !== null }).toEqual({ screen, owner: row.owner, phase: row.phase, at390: row.at390 });
      for (const c of row.captures) expect(r.source.captures, `${screen} lists ${c}`).toContain(c);
      // W16 §3.5: records start pending; the owner flips one to enforced in the commit that lands its screen.
      expect(['pending', 'enforced'], `${screen} is pending or enforced (W16 §3.5)`).toContain(r.status);
      expect('glados_sha' in r.source ? r.source.glados_sha : null, `${screen} is measured on GladOS`).toMatch(/^[0-9a-f]{9}$/);
    }
    // CR7: Home has no 390 record.
    expect(byScreen.get('home')!.at390).toBeNull();
  });

  it('record matches its measure file', async () => {
    const { diffRecords } = await import('../../../../../scripts/fos/parity/gen-records.mjs');
    expect(await diffRecords()).toEqual([]);
  });

  it('every kept screen has a record from the 2.0 build (W09-09)', () => {
    expect(kept.map((r) => r.screen).sort()).toEqual([...KEPT_SCREENS].sort());
    for (const r of kept) {
      expect(r.source, `${r.screen} is measured on the 2.0 build`).toMatchObject({ founderos_tag: 'fos-p10', measures: `research/v2/layout-measures/founderos-2.0/${r.screen}.json` });
      expect(r.status, `${r.screen}: kept screens are enforced from the start`).toBe('enforced');
      expect(r.overrides, `${r.screen}: a kept screen matches 2.0 with no overrides`).toEqual([]);
    }
  });

  it("2.0's own measures pass each kept record, and a changed Calendar fails it", () => {
    const cal = kept.find((r) => r.screen === 'studio-calendar')!;
    const measures = JSON.parse(read(cal.source.measures)) as { captures: Record<string, { state: string; measurement: Measurement }> };
    const m = measures.captures['studio-calendar']!.measurement;
    expect(checkLayout(cal, m, { state: 'ready', at: 1440 }).failures).toEqual([]);
    // The month 20% shorter, and the list moved beside it: both fail, by name.
    const changed: Measurement = structuredClone(m);
    changed.regions['studio-calendar.month']!.box!.h *= 0.8;
    const list = changed.regions['studio-calendar.list']!.box!;
    const month = changed.regions['studio-calendar.month']!.box!;
    Object.assign(list, { x: month.x + month.w - 300, y: month.y, w: 300 });
    month.w -= 320;
    const failed = checkLayout(cal, changed, { state: 'ready', at: 1440 }).failures.map((f) => `${f.check} ${f.region}`);
    expect(failed).toEqual(expect.arrayContaining(['height studio-calendar.month', 'width studio-calendar.month', 'width studio-calendar.list']));
  });

  it("GladOS's own measures pass each record", () => {
    const failures: string[] = [];
    for (const r of records) {
      const measures = JSON.parse(read(r.source.measures)) as { captures: Record<string, { state: string; at: 1440 | 390; regions: string[]; measurement: Measurement }> };
      const caps = Object.entries(measures.captures);
      for (const [id, c] of caps) {
        const def = stateDef(r, c.state);
        const ready = def.keeps ? caps.find(([, x]) => x.state === def.keeps && x.at === c.at)?.[1].measurement : undefined;
        if (def.keeps && !ready) continue;
        const run = checkLayout(r, c.measurement, { state: c.state, at: c.at, ready, only: c.regions });
        for (const f of run.failures) {
          const key = `${r.screen} ${id} ${f.check} ${f.region ?? '(page)'}`;
          if (!GLADOS_EXCEPTIONS[key]) failures.push(`${key}: ${f.message}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('layout project uses preview server', async () => {
    const { default: config, LAYOUT_BASE_URL } = await import('../../../../playwright.config.ts');
    const project = config.projects!.find((p) => p.name === 'layout')!;
    expect(project.testDir).toBe('./tests/e2e/layout');
    expect(project.use).toMatchObject({ baseURL: LAYOUT_BASE_URL, headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce' });
    const servers = [config.webServer].flat();
    const preview = servers.find((s) => s!.url === LAYOUT_BASE_URL)!;
    expect(preview.command).toMatch(/vite build --outDir (\S+) .*&& npx vite preview --outDir \1$/);
    expect(preview.command).not.toMatch(/--outDir dist\b/);
    // The other projects never pick up the layout specs.
    const chromium = config.projects!.find((p) => p.name === 'chromium')!;
    expect([chromium.testIgnore].flat().some((re) => re instanceof RegExp && re.test('/x/web/tests/e2e/layout/home.spec.ts'))).toBe(true);
  });

  it('doc lists every parity screen', () => {
    const doc = read('docs/founderos/PARITY.md');
    for (const s of [...PARITY_SCREENS, ...KEPT_SCREENS]) expect(doc, `PARITY.md names ${s}`).toContain(`\`${s}\``);
    for (const s of ['data-layout', 'pending', 'enforced', 'gen-records.mjs', 'capture-gladOS.mjs', 'capture-founderos-2.0.mjs', 'APPROVALS.md']) expect(doc).toContain(s);
  });
});

export type { LayoutRecord };
