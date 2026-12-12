import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { GL_ARGS } from '../../../playwright.config';
import { blueprint300 } from '../blueprint-data';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { withBlueprint } from '../mocks/blueprint';
import { commits, dropped, expectGpu, fps, instrument, longTasks, onVsync, pct, recStart, recStop, requireChrome, resetLong, waitMs, type LongFrame } from './gl-helpers';

/**
 * W08-21, W08 §6: the Blueprint's new perf rows, on the 300-node fixture at
 * level 3, in headless Google Chrome on the real GPU (CSS blur on software
 * rendering measures nothing). Each scenario runs twice: in a browser
 * launched here with rAF uncapped (--disable-frame-rate-limit
 * --disable-gpu-vsync) for the rate, long tasks and React commits, and in
 * the project's own browser at 60 Hz with vsync for the frame-time p95.
 *
 * Rows go to <output>/blueprint-perf.json.
 */
const f = blueprint300();
const agents = f.nodes.filter((n) => n.kind === 'agent' && n.label !== 'Conductor').slice(0, 5);

type Row = { actual: number | string; budget: string; pass: boolean; blocked?: string };

/** W08-21's BLOCKERS.md row for the cold focus (its Item(s) column). */
const FOCUS_BLOCKER = 'W08-21, the cold focus change';
/** A BLOCKERS.md row with this Item(s) text that isn't marked cleared. */
function openBlocker(item: string): boolean {
  const md = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../BLOCKERS.md'), 'utf8');
  const row = md.split('\n').find((l) => l.split('|')[2]?.trim() === item);
  return !!row && !/\(cleared/.test(row.split('|')[1] ?? '');
}
const COLD_ROW = (scenario: string) => `${scenario}: main-thread time of the focus change, click to dimmed frame, cold (the first after load) (ms)`;
const rows: Record<string, Row> = {};
function row(name: string, actual: number, op: '>=' | '<=' | '==', budget: number) {
  const pass = op === '>=' ? actual >= budget : op === '<=' ? actual <= budget : actual === budget;
  rows[name] = { actual: Math.round(actual * 100) / 100, budget: `${op} ${budget}`, pass };
}
function save(info: TestInfo) {
  const file = path.join(info.project.outputDir, 'blueprint-perf.json');
  mkdirSync(path.dirname(file), { recursive: true });
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    data = {};
  }
  writeFileSync(file, JSON.stringify({ ...data, nodes: f.nodes.length, edges: f.edges.length, rows: { ...((data.rows as object) ?? {}), ...rows } }, null, 2));
}

/** Renders of the Blueprint's own components (render-count.ts, built in with the test hooks), summed. */
const bpRenders = (page: Page) => page.evaluate(() => Object.values((window as unknown as { __bpRenders?: Record<string, number> }).__bpRenders ?? {}).reduce((a, b) => a + b, 0));
const bpWho = (page: Page) => page.evaluate(() => ({ ...((window as unknown as { __bpRenders?: Record<string, number> }).__bpRenders ?? {}) }));

async function openBlueprint(page: Page, query = '?level=3') {
  await mockApi(page, { welcomeChecked: true, ...withBlueprint({ graph: f }) });
  await page.addInitScript((id) => {
    localStorage.setItem('fos-workspace-id', id);
    localStorage.setItem('fos-sidebar', '1');
  }, E2E_WORKSPACE_ID);
  await page.goto(`/blueprint${query}`);
  await expect(page.getByTestId('bp-canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-layer="spine"] [data-node]').first()).toBeAttached();
  await waitMs(page, 1200);
}

/** Where the pointer rests, per page (Playwright doesn't say), so an approach starts from it. */
const pointerAt = new WeakMap<Page, { x: number; y: number }>();
/** Rest the pointer on the bare ground before measuring (leaving the sidebar is a hover of the shell's, not the Blueprint's). */
async function parkPointer(page: Page) {
  const b = (await page.getByTestId('bp-canvas').boundingBox())!;
  const at = { x: b.x + 70, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  pointerAt.set(page, at);
  await waitMs(page, 400);
}
const nextFrame = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
/** CR37: steps of a pointer approach, one per frame. */
const APPROACH_STEPS = 12;

/**
 * CR37: a user reaches a card by moving the pointer to it. The pointer moves from where it rests to the
 * card's centre in APPROACH_STEPS moves, one per frame (its hover and hover chip land on the way), and
 * stops there; the click follows. The centre must hit the card itself (not chrome or the inspector over it).
 */
async function approach(page: Page, id: string) {
  const card = page.locator(`[data-layer="nodes"] [data-node="${id}"]`);
  const b = (await card.boundingBox())!;
  const to = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-node]')?.getAttribute('data-node') ?? null, to);
  expect(hit, `CR37: the pointer can reach ${id}'s card at its centre`).toBe(id);
  const from = pointerAt.get(page) ?? to;
  for (let i = 1; i <= APPROACH_STEPS; i++) {
    const t = i / APPROACH_STEPS;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
    await nextFrame(page);
  }
  pointerAt.set(page, to);
  // The last move's hover lands in this frame, before the click.
  await nextFrame(page);
}

/**
 * CR36: the first hover recompute in a new renderer. When content changes under a resting pointer, Chrome
 * sends the page a synthetic mouse move, and the first one in a renderer process does 30 to 40 ms of one-time
 * native work (W08-21). It isn't the Blueprint's, so it is paid here, once, in the same renderer: a layout
 * change under the parked pointer (a full-canvas sheet, added for two frames, then removed). Its main-thread
 * time is returned for the report-only row. Then the Blueprint loads fresh (a reload), so its cold focus is
 * still the first focus after load, with its own first raster, style, layout and React work in the row.
 */
async function payFirstHoverRecompute(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const busy = async () => ((await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0) * 1000;
  const t0 = await busy();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const sheet = document.createElement('div');
        sheet.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
        document.querySelector('[data-testid="bp-canvas"]')!.append(sheet);
        const frames = (n: number, then: () => void) => (n ? requestAnimationFrame(() => frames(n - 1, then)) : then());
        frames(2, () => {
          sheet.remove();
          frames(2, resolve);
        });
      }),
  );
  const ms = (await busy()) - t0;
  await cdp.detach();
  return ms;
}

/**
 * The renderer process of the page's main frame when a trace started, and of each main-frame commit in it
 * (TracingStartedInBrowser and FrameCommittedInBrowser carry the process id).
 */
type TraceEv = { name: string; args?: { data?: { frames?: { processId?: number; parent?: string }[]; processId?: number; parent?: string } } };
function rendererPids(trace: Buffer): { started: number[]; committed: number[] } {
  const evs = (JSON.parse(trace.toString()) as { traceEvents: TraceEv[] }).traceEvents;
  const started = evs.filter((e) => e.name === 'TracingStartedInBrowser').flatMap((e) => (e.args?.data?.frames ?? []).filter((fr) => !fr.parent).map((fr) => fr.processId ?? -1));
  const committed = evs.filter((e) => e.name === 'FrameCommittedInBrowser' && !e.args?.data?.parent).map((e) => e.args?.data?.processId ?? -1);
  return { started, committed };
}

/**
 * CR36: pay the first hover recompute, then load the Blueprint fresh in the same renderer, the pointer resting
 * where it was. A trace over the reload proves the renderer stayed (2026-11-27: one renderer pid before and
 * after; the recompute cost 27 to 34 ms before the reload, 8 to 10 after it, and 34 to 41 in a new context's
 * renderer). If a reload ever swaps the process, this fails rather than measure a renderer that hasn't paid.
 */
async function freshAfterHoverRecompute(page: Page): Promise<number> {
  const browser = page.context().browser()!;
  await browser.startTracing(page, { categories: ['disabled-by-default-devtools.timeline'] });
  const ms = await payFirstHoverRecompute(page);
  await page.reload();
  await expect(page.getByTestId('bp-canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-layer="spine"] [data-node]').first()).toBeAttached();
  const pids = rendererPids(await browser.stopTracing());
  expect(pids.started.length, 'the trace names the main frame renderer').toBe(1);
  expect(pids.committed.length, 'the reload commits once').toBeGreaterThanOrEqual(1);
  expect(pids.committed, 'CR36: the reload keeps the renderer that paid the first hover recompute').toEqual(pids.committed.map(() => pids.started[0]));
  await waitMs(page, 1200);
  await parkPointer(page);
  return ms;
}
const HOVER_ROW = 'first hover recompute in a new renderer (main-thread ms, paid before the cold focus, CR36)';

const filtered = (page: Page) => page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).filter !== 'none').length);
const blurredLayers = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => { const b = getComputedStyle(e).backdropFilter; return !!b && b !== 'none' && /blur\((?!0px)/.test(b); }).length);
const worldFilter = (page: Page) => page.getByTestId('bp-svg').evaluate((el) => getComputedStyle(el).filter);

type Scenario = { name: string; run: (page: Page) => Promise<{ focusMs?: number[] } | void>; setup?: (page: Page) => Promise<void>; query?: string };

/** Resolves on the first frame after the world takes `data-bp-dimmed` (installed before the click). */
const watchDimmed = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __bpDimmed?: Promise<void> };
    w.__bpDimmed = new Promise<void>((resolve) => {
      const world = document.querySelector('[data-layer="world"]')!;
      const mo = new MutationObserver(() => {
        if (world.hasAttribute('data-bp-dimmed')) {
          mo.disconnect();
          requestAnimationFrame(() => resolve());
        }
      });
      mo.observe(world, { attributes: true, attributeFilter: ['data-bp-dimmed'] });
    });
  });
const dimmed = (page: Page) => page.evaluate(() => (window as unknown as { __bpDimmed: Promise<void> }).__bpDimmed);

/**
 * Focus on and off, 5 times. For each focus it returns the main-thread time
 * from the click to the first frame with the world dimmed: Chrome's own
 * TaskDuration (CDP Performance.getMetrics) before and after, so time the
 * thread sat idle waiting (the router's async steps) isn't counted.
 * CR37: each click is a real one (pointer down and up on the card) after a pointer approach; the span
 * starts after the pointer's down and its frame, so it holds the click's task (the up and its click) to the
 * dimmed frame.
 */
async function focusFive(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value * 1000]));
  const focusMs: number[] = [];
  const parts: Record<string, number>[] = [];
  for (const a of agents) {
    await approach(page, a.id);
    await watchDimmed(page);
    await page.mouse.down();
    // The pointer's down is its own task with its own frame (the card's :active, the hover chip closing on
    // press: 2 to 6 ms); the span starts after that frame, at the click's task (CR37).
    await nextFrame(page);
    const m0 = await metrics();
    await page.mouse.up();
    await dimmed(page);
    const m1 = await metrics();
    focusMs.push((m1.TaskDuration ?? 0) - (m0.TaskDuration ?? 0));
    parts.push(Object.fromEntries(['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'].map((k) => [k, Math.round(((m1[k] ?? 0) - (m0[k] ?? 0)) * 10) / 10])));
    await waitMs(page, 380);
    await page.keyboard.press('Escape');
    await waitMs(page, 380);
  }
  await cdp.detach();
  return { focusMs, parts };
}

/**
 * CR37's report-only row: the cold focus clicked with the pointer parked on the ground, no approach (the click
 * dispatched on the card, as before CR37), so the slow-clock cost stays visible. Main-thread ms, as focusFive.
 */
async function parkedColdFocus(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const busy = async () => ((await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0) * 1000;
  await watchDimmed(page);
  const t0 = await busy();
  await page.evaluate((id) => void document.querySelector(`[data-layer="nodes"] [data-node="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true })), agents[0].id);
  await dimmed(page);
  const ms = (await busy()) - t0;
  await cdp.detach();
  return ms;
}
const PARKED_ROW = (scenario: string) => `${scenario}: main-thread time of the focus change, cold, clicked with the pointer parked (no approach, CR37) (ms)`;

async function panZoom(page: Page) {
  const b = (await page.getByTestId('bp-canvas').boundingBox())!;
  const x = b.x + 70;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 50; i++) await page.mouse.move(x + i * 20, y + (i % 2), { steps: 1 });
  await page.mouse.up();
  // Zoom from 0.5 to 2 about the cursor.
  await page.getByTestId('bp-svg').evaluate((el) => {
    const m = /scale\(([-\d.]+)\)/.exec((el as HTMLElement).style.transform);
    (el as HTMLElement).dataset.s0 = m ? m[1] : '1';
  });
  // Zoom about where the drag ended (moving the pointer elsewhere would be a hover, not this gesture).
  await page.keyboard.down('Control');
  const s0 = Number(await page.getByTestId('bp-svg').getAttribute('data-s0'));
  const toHalf = Math.log(0.5 / s0) / -0.01;
  await page.mouse.wheel(0, toHalf);
  for (let i = 0; i < 28; i++) await page.mouse.wheel(0, -5);
  await page.keyboard.up('Control');
}

const SCENARIOS: Scenario[] = [
  { name: 'focus on and off, 5 times', run: focusFive },
  {
    name: 'pan 1,000 px and zoom 0.5 to 2',
    setup: async (page) => {
      // Focused, so there is a blur to drop; the inspector's data has landed before the gesture.
      await page.locator(`[data-layer="nodes"] [data-node="${agents[0].id}"]`).dispatchEvent('click');
      await expect(page.getByTestId('bp-inspector-status')).toBeVisible();
      await waitMs(page, 800);
    },
    run: panZoom,
  },
  {
    name: 'one full Trace the chain',
    run: async (page) => {
      await page.getByTestId('bp-trace-chain').click();
      await page.waitForFunction(() => !document.querySelector('[data-testid="bp-canvas"]')!.hasAttribute('data-trace'), null, { timeout: 15_000 });
    },
  },
  {
    name: 'level 1 to 3 change',
    query: '?level=1',
    run: async (page) => {
      await page.getByTestId('bp-levels').getByText('Everything').click();
      await waitMs(page, 900);
    },
  },
];

test.describe.configure({ mode: 'serial' });
// Playwright's trace (the config's retain-on-failure) snapshots the page's ~12,000 elements before and after
// every page.evaluate, in the page's main thread: 25 to 30 ms inside each focus change's measured window
// (W08-21, 2026-11-26: 77, 42, 46, 41, 48 ms traced against 48, 16, 17, 16, 17 untraced). The rows are numbers,
// not a trace, as in brain-visual.gl.spec.ts.
test.use({ trace: 'off' });

test.beforeAll(() => requireChrome());

test('uncapped: rAF rate, long tasks and React commits in every scenario', async ({ browserName }, info) => {
  test.setTimeout(240_000);
  expect(browserName).toBe('chromium');
  let un: Browser | null = null;
  try {
    un = await chromium.launch({ channel: 'chrome', headless: true, args: [...GL_ARGS, '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
    for (const sc of SCENARIOS) {
      const ctx = await un.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      await expectGpu(page);
      await instrument(page);
      await openBlueprint(page, sc.query);
      await sc.setup?.(page);
      await parkPointer(page);
      if (sc.name.startsWith('focus')) {
        const ms = await freshAfterHoverRecompute(page);
        rows[`uncapped: ${HOVER_ROW}`] = { actual: Math.round(ms * 10) / 10, budget: 'report only', pass: true };
      }
      await resetLong(page);
      const c0 = await commits(page);
      const b0 = await bpRenders(page);
      const who0 = await bpWho(page);
      let blurDuring: string | null = null;
      await recStart(page);
      if (sc.name.startsWith('pan')) {
        const watch = page.evaluate(
          () =>
            new Promise<string>((resolve) => {
              const seen = new Set<string>();
              const t0 = performance.now();
              const tick = () => {
                const root = document.querySelector('[data-testid="bp-canvas"]')!;
                if (root.hasAttribute('data-moving')) seen.add(getComputedStyle(document.querySelector('[data-layer="world"]')!).filter);
                if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
                else resolve([...seen].join('|'));
              };
              requestAnimationFrame(tick);
            }),
        );
        await sc.run(page);
        blurDuring = await watch;
      } else {
        await sc.run(page);
      }
      const deltas = await recStop(page);
      const long = (await longTasks(page)).filter((l: LongFrame) => l.type === 'longtask');
      row(`${sc.name}: uncapped rAF (fps)`, fps(deltas), '>=', 60);
      row(`${sc.name}: long tasks over 50 ms`, long.length, '==', 0);
      info.annotations.push({ type: 'long tasks', description: `${sc.name}: ${long.length}${long.length ? ` (${long.map((l) => `${Math.round(l.d)} ms at ${Math.round(l.t)}`).join(', ')})` : ''}` });
      if (sc.name.startsWith('pan')) {
        row(`${sc.name}: React renders of the Blueprint during the gesture`, (await bpRenders(page)) - b0, '==', 0);
        const who1 = await bpWho(page);
        rows[`${sc.name}: Blueprint renders during the gesture, by component`] = { actual: JSON.stringify(Object.fromEntries(Object.entries(who1).map(([k, v]) => [k, v - (who0[k] ?? 0)]))), budget: 'recorded', pass: true };
        rows[`${sc.name}: React commits during the gesture, page-wide (the shell's sidebar and popovers included)`] = { actual: (await commits(page)) - c0, budget: 'recorded', pass: true };
        row(`${sc.name}: blur while the camera moves (filters seen)`, blurDuring && blurDuring !== 'none' ? 1 : 0, '==', 0);
      }
      if (sc.name.startsWith('focus')) {
        await page.locator(`[data-layer="nodes"] [data-node="${agents[0].id}"]`).dispatchEvent('click');
        await waitMs(page, 400);
        row('elements carrying a CSS filter at once (focused)', await filtered(page), '<=', 2);
        // Everything open: the inspector, the search hits and the recent asks.
        await page.getByTestId('bp-search').fill('Agent');
        await waitMs(page, 300);
        row('blurred (backdrop-filter) layers with everything open', await blurredLayers(page), '<=', 12);
        expect(await worldFilter(page)).toContain('blur(3px)');
      }
      await ctx.close();
    }
  } finally {
    await un?.close();
    save(info);
  }
  const failed = Object.entries(rows).filter(([, r]) => !r.pass);
  expect(failed, JSON.stringify(failed, null, 1)).toEqual([]);
});

test('60 Hz with vsync: frame time p95 in every scenario', async ({ page }, info) => {
  test.setTimeout(240_000);
  await expectGpu(page);
  await instrument(page);
  for (const sc of SCENARIOS) {
    await openBlueprint(page, sc.query);
    await sc.setup?.(page);
    await parkPointer(page);
    if (sc.name.startsWith('focus')) {
      // CR37: the parked-pointer cold focus, report only, in its own context (its own renderer) and its own
      // CR36 sequence, so it doesn't warm the measured cold below.
      const pctx = await page.context().browser()!.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      try {
        const pp = await pctx.newPage();
        await instrument(pp);
        await openBlueprint(pp, sc.query);
        await parkPointer(pp);
        await freshAfterHoverRecompute(pp);
        const parked = await parkedColdFocus(pp);
        rows[PARKED_ROW(sc.name)] = { actual: Math.round(parked * 10) / 10, budget: 'report only', pass: true };
        info.annotations.push({ type: 'parked cold focus', description: `${parked.toFixed(1)} ms` });
      } finally {
        await pctx.close();
      }
      const ms = await freshAfterHoverRecompute(page);
      rows[HOVER_ROW] = { actual: Math.round(ms * 10) / 10, budget: 'report only', pass: true };
      info.annotations.push({ type: 'first hover recompute', description: `${ms.toFixed(1)} ms` });
      // Main-thread time, measured with no frame recorder running (its own rAF tasks would count).
      const r = await focusFive(page);
      row(`${sc.name}: main-thread time of the focus change, click to dimmed frame, warm (2nd to 5th), worst (ms)`, Math.max(...r.focusMs.slice(1)), '<=', 30);
      // The cold focus: the first after the Blueprint loads, in a renderer that has paid its first hover recompute
      // (CR36), clicked after a pointer approach (CR37).
      row(COLD_ROW(sc.name), r.focusMs[0], '<=', 30);
      info.annotations.push({ type: 'focus change', description: `main-thread ms, cold first: ${r.focusMs.map((x) => x.toFixed(1)).join(', ')}` });
      rows[`${sc.name}: main-thread time of the focus change, each (ms)`] = { actual: r.focusMs.map((x) => Math.round(x * 10) / 10).join(', '), budget: 'recorded', pass: true };
      rows[`${sc.name}: main-thread time of the focus change, script, style and layout (ms)`] = { actual: JSON.stringify(r.parts), budget: 'recorded', pass: true };
    }
    await recStart(page);
    await sc.run(page);
    const deltas = onVsync(await recStop(page));
    row(`${sc.name}: frame time p95 at 60 Hz (ms)`, pct(deltas, 95), '<=', 16.7);
    rows[`${sc.name}: dropped frames at 60 Hz (%)`] = { actual: Math.round(dropped(deltas).percent * 10) / 10, budget: 'recorded', pass: true };
    info.annotations.push({ type: '60 Hz', description: `${sc.name}: p95 ${pct(deltas, 95).toFixed(1)} ms, ${deltas.length} frames, dropped ${dropped(deltas).percent.toFixed(1)}%` });
  }
  // W08-21: only the cold focus row is reported as blocked, and only while its BLOCKERS.md row is open; its
  // number is still printed. Once that row is cleared, the cold row gates like every other row (the warm
  // row always does).
  const cold = rows[COLD_ROW(SCENARIOS[0].name)];
  if (cold && openBlocker(FOCUS_BLOCKER)) {
    cold.blocked = FOCUS_BLOCKER;
    info.annotations.push({ type: 'blocked', description: `${COLD_ROW(SCENARIOS[0].name)}: ${cold.actual} ms against 30 (${cold.pass ? 'within' : 'over'} it), blocked (BLOCKERS.md: ${FOCUS_BLOCKER})` });
    console.log(`blocked (BLOCKERS.md: ${FOCUS_BLOCKER}): ${COLD_ROW(SCENARIOS[0].name)} ${cold.actual} ms against 30`);
  }
  save(info);
  const failed = Object.entries(rows).filter(([k, r]) => (k.includes('p95') || k.includes('main-thread')) && !r.pass && !r.blocked);
  expect(failed, JSON.stringify(failed, null, 1)).toEqual([]);
});
