/**
 * Drags inside the page (W03-29): on every route, in both modes, every
 * `[draggable=true]` (calendar events, queue rows, Blueprint's nodes),
 * `[data-slot=resizable-handle]` and the sidebar's width handle
 * (`[data-slot=sidebar-rail]`) the crawler's discovery finds is dragged 120 px
 * over 30 frames from its centre and dropped, from a fresh page each time.
 * - bounce 0 on the landmarks (W03-12), read 1.4 s after the press;
 * - dropped frames <= 2 over the 30 drag frames (the compositor trace,
 *   W03-15), which gates; a drag over budget runs once more and the better
 *   run decides (a busy machine costs one run its frames, a real cost
 *   repeats), with both counts in report.json;
 * - pixels outside the dragged item (its start and end boxes and the path
 *   between, plus 8 px) <= 0.2 %: scored and reported, report-only until the
 *   pixel probe gates (W03-14, Q-W03-4).
 * In the solo frame phase (visual-frames-solo): the dropped-frame budget
 * needs the machine to itself. Coverage in report.json: dragged + covered =
 * enumerated, per route, where covered lists a draggable that another layer
 * hides entirely (the chat dock's bar over a calendar's last row), so it
 * can't be pressed at all.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { enumerateTriggers, findTrigger } from './crawl';
import { MODES, atRest, freshPage, load, open, type Ground } from './harness';
import type { Rect, TriggerRead } from './probes/agent';
import { AVATAR, AVATAR_MARGIN_PX } from './probes/exclusions';
import { PIXEL_FAIL, flickerScore, grow, maskSelector, startScreencast, type Score } from './probes/pixels';
import { probed, scoreRead } from './probes/score';
import { DRAGGABLES, POPUP } from './probes/selectors';
import { traced, type TraceSummary } from './probes/trace';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, frameSkipReason, probesFrameHere, studioLibrary, type VisRoute } from './routes';
import type { MockApiOptions } from '../e2e/mock-api';

const PROBES = ['bounce', 'drag'] as const;
const DRAG_ARGS = { triggers: DRAGGABLES, destructive: '(?!)' };
const DRAG_PX = 120;
const DRAG_FRAMES = 30;
/** W03-29: at most 2 frames dropped over the 30 drag frames. */
const MAX_DROPPED = 2;
const DRAG_PREFIX = '(drag) ';

/**
 * Routes whose draggables exist only with data: the Studio fixture library has
 * queued jobs (queue rows reorder by drag) and calendar entries. Used by this
 * test alone, so no other probe's fixture changes.
 */
const DRAG_FIXTURES: Record<string, { api: MockApiOptions; note: string }> = {
  '/studio/queue': { api: studioLibrary(), note: 'The fixture library: two jobs waiting, so their rows drag to reorder' },
  '/studio/calendar': { api: studioLibrary(), note: 'The fixture library: entries on the calendar, which drag between days' },
};
const withFixture = (r: VisRoute): VisRoute => (DRAG_FIXTURES[r.pattern] ? { ...r, api: { ...r.api, ...DRAG_FIXTURES[r.pattern]!.api } } : r);

/** Where to press: the centre if the element (or a plain part of it) is there, else the first plain point on a 5 x 5 grid. */
async function pressPoint(page: Page): Promise<{ x: number; y: number } | { covered: string }> {
  return page.locator('[data-vis-target]').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const plain = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === el || el.contains(hit))) return false;
      // a pan starts on the stage's background, never on a node or a control
      return hit === el || !hit.closest('[data-node], [data-clone-node], button, a, input, [role=button], [data-chrome]') || el.getAttribute('draggable') === 'true';
    };
    const pts: [number, number][] = [[0.5, 0.5]];
    for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) pts.push([fx, fy]);
    let over: Element | null = null;
    for (const [fx, fy] of pts) {
      const x = r.left + r.width * fx;
      const y = Math.max(r.top, 0) + (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * fy;
      if (plain(x, y)) return { x, y };
      const hit = document.elementFromPoint(x, y);
      if (hit && !el.contains(hit)) over ??= hit;
    }
    const layer = over?.closest('[data-slot]') ?? over;
    return { covered: layer ? `${layer.tagName.toLowerCase()}${layer.getAttribute('data-slot') ? `[data-slot=${layer.getAttribute('data-slot')}]` : ''}` : 'nothing plain to press' };
  });
}

const frame = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

type DragResult =
  | { skip: string }
  | { covered: string }
  | { read: TriggerRead; trace: TraceSummary; axis: 'x' | 'y' }
  | { score: Score };

/**
 * One drag of the draggable `key` from a fresh page: 120 px over 30 frames from
 * a plain point on it, along its axis (a list row or a vertical handle moves
 * up and down, everything else sideways). `trace` arms the DOM probes and
 * traces the drag; `pixels` screencasts it and scores what left and came back
 * outside the dragged item (its start and end boxes and the path, plus 8 px).
 */
async function dragOnce(browser: Browser, r: VisRoute, mode: Ground, key: string, kind: 'trace' | 'pixels'): Promise<DragResult> {
  const fresh = await freshPage(browser, r, { ground: mode });
  const page = fresh.page;
  try {
    await load(page, r);
    if (!(await findTrigger(page, key, DRAG_ARGS))) return { skip: 'not found after a fresh load' };
    await atRest(page, 1500);
    const box = await page.locator('[data-vis-target]').boundingBox();
    if (!box) return { skip: 'no box' };
    const start = await pressPoint(page);
    if ('covered' in start) return start;
    const target = page.locator('[data-vis-target]');
    const vertical = (await target.getAttribute('data-panel-group-direction')) === 'vertical' || (await target.evaluate((el) => el.tagName === 'LI' || ['listitem', 'option', 'row'].includes(el.getAttribute('role') ?? '')));
    const step = { x: vertical ? 0 : DRAG_PX / DRAG_FRAMES, y: vertical ? DRAG_PX / DRAG_FRAMES : 0 };
    await page.mouse.move(start.x, start.y);
    await atRest(page, 1000);
    const drag = async () => {
      await page.mouse.down();
      for (let i = 1; i <= DRAG_FRAMES; i++) {
        await page.mouse.move(start.x + step.x * i, start.y + step.y * i);
        await frame(page);
      }
      await page.mouse.up();
      await frame(page);
    };
    if (kind === 'trace') {
      let trace: TraceSummary | null = null;
      const read = await probed(page, async () => void (trace = await traced(browser, page, drag)));
      return { read, trace: trace!, axis: vertical ? 'y' : 'x' };
    }
    const avatars = await maskSelector(page, AVATAR, AVATAR_MARGIN_PX);
    const sc = await startScreencast(page, { rate: 1 });
    await drag();
    await page.waitForTimeout(600);
    const frames = await sc.stop();
    const popups = await page.evaluate((sel) => window.__vis.rects(sel), POPUP);
    const endBox = await target.boundingBox().catch(() => null);
    const startRect: Rect = { x: box.x, y: box.y, width: box.width, height: box.height };
    const moved: Rect = { ...startRect, x: startRect.x + step.x * DRAG_FRAMES, y: startRect.y + step.y * DRAG_FRAMES };
    const item = grow(union(union(startRect, moved), endBox ? { x: endBox.x, y: endBox.y, width: endBox.width, height: endBox.height } : startRect), 8);
    return { score: flickerScore(frames, { exclude: [item, ...popups.map((x) => grow(x, 56)), ...avatars] }) };
  } finally {
    await fresh.close();
  }
}

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · drags: bounce, dropped frames, pixels`, async ({ page: first, browser }, info) => {
      const t0 = Date.now();
      const r = withFixture(route);
      await open(first, r, { ground: mode });
      const found = (await enumerateTriggers(first, DRAG_ARGS)).filter((t) => t.skip !== 'disabled');
      // CR30: the shared frame's handles (the sidebar's width handle) are dragged once per module
      const items = found.filter((t) => probesFrameHere(route.pattern, t.landmark));
      const frameSkipped = found.filter((t) => !items.includes(t)).map((t) => ({ key: t.key, reason: frameSkipReason(route.pattern) }));
      await first.close();

      const findings: Finding[] = [];
      const dragged: string[] = [];
      const skipped: { key: string; reason: string }[] = [];
      const covered: { key: string; by: string }[] = [];
      const runs: Record<string, unknown>[] = [];
      const pixelFlags: string[] = [];
      for (const it of items) {
        // two drags from fresh pages: one traced (the dropped-frame count and the DOM probes), one screencast (pixels),
        // so the screencast's frame copies never cost the traced drag its frames
        const traceRun = await dragOnce(browser, r, mode, it.key, 'trace');
        if ('skip' in traceRun) {
          skipped.push({ key: it.key, reason: traceRun.skip });
          continue;
        }
        if ('covered' in traceRun) {
          covered.push({ key: it.key, by: traceRun.covered });
          continue;
        }
        if (!('trace' in traceRun)) continue;
        // A busy machine can cost one drag its frames; a real cost repeats. Over budget, the drag runs once more
        // from a fresh page and the verdict is the better run; both counts are recorded.
        const counts = [traceRun.trace.dropped];
        if (traceRun.trace.dropped > MAX_DROPPED) {
          const again = await dragOnce(browser, r, mode, it.key, 'trace');
          if ('trace' in again) {
            counts.push(again.trace.dropped);
            if (again.trace.dropped < traceRun.trace.dropped) traceRun.trace = again.trace;
          }
        }
        const pixRun = await dragOnce(browser, r, mode, it.key, 'pixels');
        const score = 'score' in pixRun ? pixRun.score : null;
        const t = traceRun.trace;
        dragged.push(it.key);
        const at = { route: route.pattern, mode, trigger: `${DRAG_PREFIX}${it.key}` };
        findings.push(...scoreRead(traceRun.read, at, { when: 'overlay' }).filter((f) => f.probe === 'bounce'));
        const m = { key: it.key, axis: traceRun.axis, dropped: t.dropped, droppedRuns: counts, presented: t.presented, passesPerFrame: t.passesPerFrame, drawMs: t.drawMs, pixels: score ? Math.round(score.score * 1e5) / 1e3 : null, considered: score?.considered ?? 0, frames: score?.frames ?? 0, pathAfter: traceRun.read.pathAfter };
        runs.push(m);
        if (t.dropped > MAX_DROPPED) findings.push({ probe: 'drag', ...at, detail: `${t.dropped} frames dropped over ${DRAG_FRAMES} drag frames (budget ${MAX_DROPPED}), ${t.passesPerFrame} render passes a frame`, data: m });
        if (score && score.score > PIXEL_FAIL) pixelFlags.push(`${it.key}: ${(score.score * 100).toFixed(3)} % outside the dragged item left and came back`);
      }

      const res = ratchet(findings, { probes: [...PROBES], route: route.pattern, mode, triggers: (k) => k.startsWith(DRAG_PREFIX) });
      writePart(
        info,
        {
          route: route.pattern,
          mode,
          probes: [...PROBES],
          findings,
          known: res.known.map((f) => `${f.probe}|${f.trigger}`),
          stale: res.stale.map((k) => `${k.probe}|${k.trigger}`), flaky: flakyOf(res),
          coverage: { enumerated: found.length, exercised: dragged.length, skipped: [...skipped, ...frameSkipped] },
          measures: { kind: 'drag', runs, covered, pixelFlags, fixture: DRAG_FIXTURES[route.pattern]?.note ?? null },
          notes: pixelFlags.length ? ['pixel flags are report only until the pixel probe gates (W03-14)'] : [],
        },
        t0,
      );
      for (const c of covered) info.annotations.push({ type: 'covered', description: `${c.key} sits wholly under ${c.by}: it can't be pressed, so it isn't dragged` });
      // W03-29: dragged + covered = enumerated
      expect(skipped, 'draggables found but not dragged').toEqual([]);
      expect(dragged.length + covered.length, 'dragged + covered = enumerated').toBe(items.length);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
