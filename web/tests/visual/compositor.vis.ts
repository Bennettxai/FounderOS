/**
 * The frame passes per route and mode, on one loaded page (W03 §5.1 steps
 * 2, 5 and 6), in this order so each leaves the page as it found it:
 * - idle (W03-15, W03-03): 2 s at rest; more than 1 frame drawn, or any
 *   frame whose damage is the whole viewport, fails, except damage inside an
 *   avatar (W03-20) or inside the route's budgeted stage (§5.4);
 * - scroll (W03-15): top to bottom and back in 120 px wheel steps 16 ms
 *   apart; checkerboarded frames above the route's budget (8) fail; dropped
 *   frames and render passes are reported;
 * - resize (W03-18): the viewport 1400 -> 1024 -> 1400 at 20 px a frame,
 *   traced and screencast; above §5.3's resize row fails, and so does a
 *   canvas that goes blank for one frame;
 * - mode switch (W03-19): grey <-> white through the app's own Appearance
 *   popover; data-ground-shift must be on once, for 550 +/- 60 ms. The page's
 *   leave-and-return pixel score (0.2 %) is reported, not gated, in P1, like
 *   every pixel score (W03-14).
 * The 3-unread idle pass is its own test (it needs the bell's dot).
 */
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { BUDGETS, budget, stageOf } from './budgets';
import { CONTEXT, MODES, UNREAD_3, closePopupWindows, load, prepare, type Ground } from './harness';
import { AVATAR } from './probes/exclusions';
import { PIXEL_FAIL, flickerScore, grow, maskSelector, startScreencast } from './probes/pixels';
import { chromeChanged, chromeOverStage, idleVerdict } from './probes/idle';
import { ignoreDamageIn, scrollPass, traced } from './probes/trace';
import { blankCanvasFrames } from './probes/canvas';
import { resizePassTo } from './probes/resize';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding, type Probe } from './report';
import { PROBED_ROUTES, type VisRoute } from './routes';
import type { Rect } from './probes/agent';

const VP = { width: 1400, height: 900 };

function verdict(info: TestInfo, route: VisRoute, mode: string, probe: Probe, trigger: string, findings: Finding[], measures: Record<string, unknown>, t0: number) {
  const res = ratchet(findings, { probes: [probe], route: route.pattern, mode, triggers: (t) => t === trigger });
  writePart(info, { route: route.pattern, mode, probes: [probe], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures }, t0);
  expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
}

async function idlePass(browser: Browser, page: Page, routePattern: string) {
  const ignored = await ignoreDamageIn(page, AVATAR);
  const stageSel = stageOf(routePattern);
  const stage = stageSel ? ((await page.evaluate((s) => window.__vis.rects(s), stageSel))[0] ?? null) : null;
  // CR24: only a route's named stage brings its frosted chrome into the allowance.
  const chrome = stage ? await chromeOverStage(page, stage) : [];
  const s = await traced(browser, page, () => page.waitForTimeout(2000));
  const v = idleVerdict(s, ignored, stage, budget(routePattern, 'idleFrames'), VP, chrome);
  // The allowance covers a re-blur, never a change: the chrome's own pixels must hold still.
  const changed = chrome.length ? await chromeChanged(page, chrome, AVATAR) : [];
  return { s, v: { ...v, fail: v.fail || changed.length > 0, chromeChanged: changed } };
}

const idleDetail = (v: { drawn: number; full: number; chromeChanged: string[] }) =>
  `${v.drawn} frame(s) drawn in 2 s at rest, ${v.full} whole-viewport${v.chromeChanged.length ? `; frosted chrome beside the stage changed: ${v.chromeChanged.join(', ')}` : ''}`;

const APPEARANCE = '[data-slot=app-topbar] button[aria-label="Appearance"]';

/** The bell's unread dot (app-shell.tsx): `glass-breathe-3`, three 2.4 s breaths from the frame it mounts (L-W03-2). */
const BELL_DOT = '[data-slot=app-topbar] button[aria-label^="Notifications"] .glass-breathe-3';

/**
 * Wait until the bell's finite breathe has rested: 7.5 s (3 x 2.4 s and 300 ms) after the load began, and
 * 7.5 s after the dot's breathe began. The dot mounts when the unread count answers, 150 to 210 ms into a
 * quiet load and 540 ms or more on a busy machine, so 7.5 s from the load alone left the breathe's last
 * breath inside the idle pass (the gate's 22 frames on /settings/danger, grey, 2026-11-26). The wait runs
 * from the breathe's start, never its end, so a breathe longer than three breaths still draws in the idle
 * pass and fails, and so does an infinite one.
 */
async function bellRested(page: Page, started: number): Promise<number> {
  await page.locator(BELL_DOT).first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => undefined);
  const sinceStart = await page.evaluate(async (sel) => {
    const anims = [...document.querySelectorAll(sel)].flatMap((el) => el.getAnimations());
    await Promise.all(anims.map((a) => a.ready.catch(() => undefined)));
    const starts = anims.flatMap((a) => (a.startTime === null ? [] : [Number(a.startTime)]));
    return starts.length ? performance.now() - Math.max(...starts) : null;
  }, BELL_DOT);
  await page.waitForTimeout(Math.max(0, 7500 - (Date.now() - started), sinceStart === null ? 0 : 7500 - sinceStart));
  return sinceStart === null ? -1 : Math.round(sinceStart);
}

/** Switch the ground through the top bar's Appearance popover; returns the popover's box. */
async function switchGround(page: Page, to: Ground): Promise<Rect | null> {
  const button = page.locator(APPEARANCE);
  if (!(await button.count())) return null;
  await button.click();
  const pop = page.locator('[data-slot=popover-content]').filter({ hasText: /ground/i }).first();
  await pop.waitFor({ state: 'visible', timeout: 3000 });
  const box = await pop.boundingBox();
  await pop.getByRole('radio', { name: new RegExp(`^${to}`, 'i') }).or(pop.getByRole('button', { name: new RegExp(`^${to}`, 'i') })).first().click();
  return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
}

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test.describe(`${route.pattern} · ${mode}`, () => {
      // One page for the four passes, so the group stays on one worker of the sharded frame phase (W03-25, CR20b):
      // 'default' keeps it together and in order. Not serial: a failing pass mustn't skip the rest (the worker
      // restarts and beforeAll reloads).
      test.describe.configure({ mode: 'default' });
      let page: Page;
      test.beforeAll(async ({ browser }) => {
        const context = await browser.newContext(CONTEXT);
        context.setDefaultTimeout(15_000);
        page = await context.newPage();
        await prepare(page, route, { ground: mode });
        closePopupWindows(context);
        await load(page, route);
      });
      test.afterAll(async () => {
        await page?.context().close();
      });

      test('idle, 0 unread', async ({ browser }, info) => {
        const t0 = Date.now();
        const { s, v } = await idlePass(browser, page, route.pattern);
        const findings: Finding[] = v.fail
          ? [{ probe: 'idle', route: route.pattern, mode, trigger: '(idle, 0 unread)', detail: idleDetail(v), data: { ...v, passesPerFrame: s.passesPerFrame } }]
          : [];
        verdict(info, route, mode, 'idle', '(idle, 0 unread)', findings, { ...v, passesPerFrame: s.passesPerFrame, drawMs: s.drawMs }, t0);
      });

      test('scroll', async ({ browser }, info) => {
        const t0 = Date.now();
        let steps = 0;
        const s = await traced(browser, page, async () => {
          steps = await scrollPass(page);
        });
        const max = budget(route.pattern, 'checkerboardFrames');
        const m = { steps, presented: s.presented, dropped: s.dropped, checkerboard: s.checkerboard, passesPerFrame: s.passesPerFrame, drawMs: s.drawMs, budget: max };
        const findings: Finding[] = s.checkerboard > max ? [{ probe: 'scroll', route: route.pattern, mode, trigger: '(scroll)', detail: `${s.checkerboard} checkerboarded frames (budget ${max})`, data: m }] : [];
        verdict(info, route, mode, 'scroll', '(scroll)', findings, m, t0);
      });

      test('resize', async ({ browser }, info) => {
        // W14-04: a phone has no window to drag; the pass widens the page to 1024, past the phone layout.
        test.skip(!!process.env.FOS_VISUAL_PHONE, 'no window resize on a phone');
        const t0 = Date.now();
        const steps: { t: number; canvases: Rect[] }[] = [];
        const sc = await startScreencast(page, { rate: 1 });
        let n = 0;
        const s = await traced(browser, page, async () => {
          n = await resizePassTo(page, 1024, async () => {
            steps.push({ t: Date.now() / 1000, canvases: await page.evaluate(() => window.__vis.rects('canvas')) });
            const before = sc.count();
            for (let i = 0; i < 10 && sc.count() === before; i++) await page.waitForTimeout(15);
          });
        });
        const frames = await sc.stop();
        const canvasesAt = (t: number) => [...steps].reverse().find((x) => x.t <= t + 0.05)?.canvases ?? [];
        const blanks = steps.some((x) => x.canvases.length) ? blankCanvasFrames(frames, canvasesAt) : 0;
        const b = BUDGETS.resize;
        const m = { steps: n, frames: frames.length, presented: s.presented, dropped: s.dropped, passesPerFrame: s.passesPerFrame, drawMs: s.drawMs, blankCanvasFrames: blanks, budget: b };
        const over = s.dropped > b.dropped || s.passesPerFrame > b.passesPerFrame;
        const findings: Finding[] = [];
        if (over) findings.push({ probe: 'resize', route: route.pattern, mode, trigger: '(resize)', detail: `${s.passesPerFrame} render passes a frame (budget ${b.passesPerFrame}), ${s.dropped} dropped (budget ${b.dropped})`, data: m });
        if (blanks) findings.push({ probe: 'resize', route: route.pattern, mode, trigger: '(resize, blank canvas)', detail: `${blanks} blank canvas frame(s)`, data: m });
        verdict(info, route, mode, 'resize', '(resize)', findings.filter((f) => f.trigger === '(resize)'), m, t0);
        expect(blanks, 'canvas frames that went blank during the resize').toBe(0);
      });

      // eslint-disable-next-line no-empty-pattern -- Playwright's way to take testInfo without fixtures
      test('mode switch', async ({}, info) => {
        test.skip(!!route.signedOut, 'signed out: no top bar, so no Appearance popover (the switch is checked on the signed-in routes)');
        // onboarding (/welcome) has no top bar either; count, never wait, for a control that may not exist
        test.skip((await page.locator(APPEARANCE).count()) === 0, 'no Appearance control in a top bar on this route (onboarding)');
        const t0 = Date.now();
        const other: Ground = mode === 'grey' ? 'white' : 'grey';
        const findings: Finding[] = [];
        const runs: Record<string, unknown>[] = [];
        const pixelFlags: string[] = [];
        for (const to of [other, mode]) {
          const marks0 = await page.evaluate(() => window.__vis.shifts.length);
          const trig = await page.locator(APPEARANCE).boundingBox({ timeout: 2000 }).catch(() => null);
          const sc = await startScreencast(page, { rate: 1 });
          const pop = await switchGround(page, to);
          if (!pop) {
            await sc.stop();
            findings.push({ probe: 'mode', route: route.pattern, mode, trigger: '(switch)', detail: 'no Appearance control in the top bar' });
            break;
          }
          await page.waitForTimeout(1400);
          const frames = await sc.stop();
          await page.keyboard.press('Escape');
          await page.waitForTimeout(300);
          const marks = (await page.evaluate(() => window.__vis.shifts)).slice(marks0);
          const ons = marks.filter((x) => x.on);
          const on = ons[0];
          const off = on ? marks.find((x) => !x.on && x.t > on.t) : undefined;
          const ms = on && off ? Math.round(off.t - on.t) : null;
          // the kit's timer fires as late as the page's main thread lets any 550 ms timer fire; that lateness is
          // the page's load (a CR12 stage drawing every frame in software), not the shift's length
          const late = Math.round(on?.late ?? 0);
          const avatars = await maskSelector(page, AVATAR, 2);
          const score = flickerScore(frames, { exclude: [grow(pop, 56), ...(trig ? [grow({ x: trig.x, y: trig.y, width: trig.width, height: trig.height }, 8)] : []), ...avatars] });
          runs.push({ to, sets: ons.length, ms, late, score: Math.round(score.score * 100000) / 1000, frames: frames.length });
          if (ons.length !== 1 || ms === null || Math.abs(ms - late - 550) > 60) {
            findings.push({ probe: 'mode', route: route.pattern, mode, trigger: '(switch, timer)', detail: `to ${to}: data-ground-shift set ${ons.length} time(s), on for ${ms ?? 'n/a'} ms, ${late} ms of it the page's timer lateness (want once, 550 +/- 60)`, data: runs.at(-1) });
          }
          // the pixel half reports only in P1, like every pixel score (W03-14, Q-W03-4)
          if (score.score > PIXEL_FAIL) pixelFlags.push(`to ${to}: ${(score.score * 100).toFixed(3)} % of the page left and came back`);
        }
        // two switches can fail the same way: one finding per trigger
        const uniq = [...new Map(findings.map((f) => [f.trigger, f])).values()];
        const res = ratchet(uniq, { probes: ['mode'], route: route.pattern, mode, triggers: (t) => t.startsWith('(switch') });
        writePart(info, { route: route.pattern, mode, probes: ['mode'], findings: uniq, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { runs, pixelFlags }, notes: pixelFlags.length ? ['pixel flags are report only in P1'] : [] }, t0);
        expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
      });
    });

    test(`${route.pattern} · ${mode} · idle, 3 unread`, async ({ browser }, info) => {
      test.skip(!!route.signedOut, 'signed out: no bell');
      const t0 = Date.now();
      const context = await browser.newContext(CONTEXT);
      const page = await context.newPage();
      try {
        await prepare(page, route, { ground: mode, unread: 3, api: { notifications: UNREAD_3 } });
        closePopupWindows(context);
        const started = Date.now();
        await load(page, route);
        // a finite breathe (L-W03-2: 3 x 2.4 s) must have rested: 7.5 s after the load and after the dot's breathe began
        const dotAgeMs = await bellRested(page, started);
        const { s, v } = await idlePass(browser, page, route.pattern);
        const findings: Finding[] = v.fail
          ? [{ probe: 'idle', route: route.pattern, mode, trigger: '(idle, 3 unread)', detail: idleDetail(v), data: { ...v, passesPerFrame: s.passesPerFrame } }]
          : [];
        verdict(info, route, mode, 'idle', '(idle, 3 unread)', findings, { ...v, passesPerFrame: s.passesPerFrame, drawMs: s.drawMs, dotAgeMs }, t0);
      } finally {
        await context.close();
      }
    });
  }
}
