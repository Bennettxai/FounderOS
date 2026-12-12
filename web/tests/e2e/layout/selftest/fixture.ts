/**
 * The harness self-test's fixture (W16-08): a page shaped like a parity screen,
 * loaded with `page.setContent`, and the record it matches. Each case plants
 * one drift with extra CSS or an edit to the HTML.
 *
 * At 1440 the content box is 1144 px (a 232 px sidebar, 32 px padding), as in
 * GladOS. Fluid widths are percentages, so a drift of N points is `+N%`.
 */
import { DEFAULT_TOLERANCE, parseRecord, type LayoutRecord } from '../harness/record.ts';

export const FIXTURE_RECORD: LayoutRecord = parseRecord(
  {
    screen: 'st',
    owner: 'W16',
    route: '/',
    phase: 'P1',
    status: 'enforced',
    source: { glados_sha: '0000000', measured: '2026-11-24', captures: ['selftest.png'], measures: 'web/tests/e2e/layout/selftest/fixture.ts' },
    viewport: { w: 1440, h: 900 },
    content: { w: 1144 },
    states: { ready: 'selftestMock:ready', empty: { mock: 'selftestMock:empty', keeps: 'ready' } },
    regions: [
      { id: 'st.header' },
      { id: 'st.left', w: 300, row: 'cols' },
      { id: 'st.main', w: 508, row: 'cols' },
      { id: 'st.right', w: 296, row: 'cols' },
      { id: 'st.heroes', parent: 'st.main' },
      { id: 'st.kpis', parent: 'st.main' },
      { id: 'st.usage', parent: 'st.main', w: 508, h: 294 },
      { id: 'st.feed', parent: 'st.right' },
      { id: 'st.stage', bleed: 'content', h_min: 400, pans: true },
      { id: 'st.dialog', fixed: true, w: 480, h: 120, align: 'center' },
      { id: 'st.note', w: 572 },
      { id: 'st.grid', cols: 5 },
      { id: 'st.card', parent: 'st.grid', fixed: 'w', w: 216 },
      { id: 'st.bar', sticky: true, floats: true },
    ],
    order: [['st.header'], ['st.left', 'st.main', 'st.right'], ['st.stage'], ['st.dialog'], ['st.note'], ['st.grid']],
    children_order: { 'st.main': ['st.heroes', 'st.kpis', 'st.usage'] },
    gaps: { cols: 20 },
    scroll: { page: true, inner: ['st.feed'] },
    tolerance: DEFAULT_TOLERANCE,
    overrides: [],
    at390: { states: ['ready'], order: ['st.header', 'st.main', 'st.left', 'st.right'] },
  },
  'selftest fixture',
);

/** A copy of the fixture record with some fields replaced. */
export function recordWith(patch: (r: LayoutRecord) => void): LayoutRecord {
  const r = structuredClone(FIXTURE_RECORD);
  patch(r);
  return parseRecord(r, 'patched selftest fixture');
}

const lines = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `<p>${prefix} ${i + 1}</p>`).join('');

const BASE_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #111214; color: #d8d8dc; font: 14px/20px sans-serif; }
  p { margin: 0; }
  .side { position: fixed; left: 0; top: 0; bottom: 0; width: 232px; background: #1a1b1f; }
  main { margin-left: 232px; padding: 28px 32px 64px; }
  .card { background: #1f2024; border-radius: 12px; }
  [data-layout="st.header"] { height: 80px; }
  .cols { display: grid; grid-template-columns: 300fr 508fr 296fr; column-gap: 20px; align-items: start; margin-top: 24px; }
  [data-layout="st.left"] { height: 600px; }
  [data-layout="st.main"] { display: flex; flex-direction: column; gap: 20px; }
  [data-layout="st.heroes"] { height: 250px; }
  [data-layout="st.kpis"] { height: 76px; }
  [data-layout="st.usage"] { height: 294px; }
  [data-layout="st.right"] { display: flex; flex-direction: column; gap: 20px; }
  [data-layout="st.feed"] { height: 200px; overflow-y: auto; }
  .right-more { height: 100px; }
  [data-layout="st.stage"] { margin-top: 24px; height: 400px; overflow: hidden; position: relative; }
  [data-layout="st.stage"] svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  [data-layout="st.dialog"] { width: 480px; height: 120px; margin: 24px auto 0; }
  [data-layout="st.note"] { width: 50%; height: 60px; margin-top: 24px; }
  [data-layout="st.grid"] { display: grid; grid-template-columns: repeat(5, 1fr); gap: 16px; margin-top: 24px; }
  [data-layout="st.grid"] > div { height: 300px; }
  [data-layout="st.bar"] { position: sticky; bottom: 0; height: 40px; margin-top: 24px; background: #2a2b30; }
  @media (max-width: 600px) {
    .side { width: 48px; }
    main { margin-left: 48px; padding: 16px 16px 48px; }
    .cols { display: flex; flex-direction: column; gap: 20px; }
    [data-layout="st.main"] { order: -1; }
    [data-layout="st.dialog"] { width: 100%; }
    [data-layout="st.grid"] { grid-template-columns: 1fr; }
  }
`;

export type FixtureOptions = {
  /** Extra CSS: the planted drift. */
  css?: string;
  /** An edit to the page's HTML (remove, duplicate or move a region). */
  edit?: (html: string) => string;
  /** Text inside the cards: the same boxes with less in them (an empty state). */
  empty?: boolean;
};

export function fixtureHtml(opts: FixtureOptions = {}): string {
  const fill = (s: string) => (opts.empty ? '' : s);
  const body = `
<aside class="side"></aside>
<main>
  <div class="card" data-layout="st.header"><h1 style="margin:0">Fixture</h1></div>
  <div class="cols">
    <section class="card" data-layout="st.left">${fill(lines(8, 'Agent'))}</section>
    <section data-layout="st.main">
      <div class="card" data-layout="st.heroes">${fill('Revenue')}</div>
      <div class="card" data-layout="st.kpis">${fill('17 systems')}</div>
      <div class="card" data-layout="st.usage">${fill('Usage')}</div>
    </section>
    <section data-layout="st.right">
      <div class="card" data-layout="st.feed">${lines(opts.empty ? 2 : 30, 'Event')}</div>
      <div class="card right-more">${fill('Now')}</div>
    </section>
  </div>
  <section class="card" data-layout="st.stage"><svg viewBox="0 0 100 40" preserveAspectRatio="none"><circle cx="50" cy="20" r="8" fill="#888"/></svg></section>
  <div class="card" data-layout="st.dialog">${fill('Machine')}</div>
  <div class="card" data-layout="st.note">${fill('A note')}</div>
  <div data-layout="st.grid">
    <div class="card" data-layout="st.card">${fill('Style 1')}</div>
    <div class="card"></div><div class="card"></div><div class="card"></div><div class="card"></div>
  </div>
  <div data-layout="st.bar">${fill('Composer')}</div>
</main>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${opts.css ?? ''}</style></head><body>${body}</body></html>`;
  return opts.edit ? opts.edit(html) : html;
}

/** One block where the page should be: the whole-page empty state §3.3 rejects. */
export function oneBlockHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body><aside class="side"></aside><main><div class="card" style="height:240px">Not configured. Set up</div></main></body></html>`;
}
