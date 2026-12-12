/**
 * The scrim lock (W03-04, research 05 §1.4), on Connections' Notifications
 * sheet:
 * - frost change: widgets outside the sheet whose backdrop-filter changes,
 *   69 today -> 0;
 * - raster during one open and close: 176-197 ms with the lock -> <= 110 ms;
 * - on the Dots ground, pixels left of the sheet's travel that leave and come
 *   back (animations at 0.1 speed): 0.12 % -> <= 0.01 %.
 * All three wait on L-W03-3 (after L-W03-1) and sit in the ratchet.
 */
import { expect, test } from '@playwright/test';
import { VISUAL_ONLY } from './env';
import { open, type Ground } from './harness';
import { flickerScore, grow, maskSelector, startScreencast } from './probes/pixels';
import { AVATAR } from './probes/exclusions';
import { traced } from './probes/trace';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { VIS_ROUTES } from './routes';

const route = VIS_ROUTES.find((r) => r.pattern === '/connections')!;
const BELL = '[data-slot=app-topbar] button[aria-label="Notifications"]';

for (const mode of ['grey', 'white'] as Ground[]) {
  test(`/connections · ${mode} · overlay: the Notifications sheet's frost and raster`, async ({ page, browser }, info) => {
    test.skip(!!VISUAL_ONLY && !VISUAL_ONLY.includes('/connections'), 'route not in FOS_VISUAL_ONLY');
    const t0 = Date.now();
    await open(page, route, { ground: mode });
    await page.evaluate(() => window.__vis.arm());
    let frostChanged = 0;
    const s = await traced(browser, page, async () => {
      await page.locator(BELL).click();
      await page.waitForTimeout(1400);
      frostChanged = (await page.evaluate(() => window.__vis.read())).frostChanged.length;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(1000);
    });
    const findings: Finding[] = [];
    if (frostChanged > 0) findings.push({ probe: 'overlay', route: route.pattern, mode, trigger: '(sheet frost)', detail: `${frostChanged} widget(s) outside the sheet changed frost`, data: { frostChanged } });
    if (s.rasterMs > 110) findings.push({ probe: 'overlay', route: route.pattern, mode, trigger: '(sheet raster)', detail: `raster ${s.rasterMs} ms over one open and close (gate 110)`, data: { rasterMs: s.rasterMs } });
    const res = ratchet(findings, { probes: ['overlay'], route: route.pattern, mode, triggers: (t) => t.startsWith('(sheet') });
    writePart(info, { route: route.pattern, mode, probes: ['overlay'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { frostChanged, rasterMs: s.rasterMs, dropped: s.dropped, passesPerFrame: s.passesPerFrame } }, t0);
    expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
  });
}

test('/connections · dots · overlay: pixels that flash under the Notifications sheet', async ({ page }, info) => {
  test.skip(!!VISUAL_ONLY && !VISUAL_ONLY.includes('/connections'), 'route not in FOS_VISUAL_ONLY');
  const t0 = Date.now();
  await open(page, route, { ground: 'dots' });
  const bell = (await page.locator(BELL).boundingBox())!;
  // Open and close are scored apart: across both, the scrim's own dim and undim leaves and returns by design.
  const openSc = await startScreencast(page, { rate: 0.1 });
  await page.locator(BELL).click();
  await page.waitForTimeout(3500);
  const opening = await openSc.stop();
  const sheet = await page.locator('[data-slot=sheet-content]').boundingBox();
  const closeSc = await startScreencast(page, { rate: 0.1 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2500);
  const closing = await closeSc.stop();
  const left = sheet ? Math.max(0, sheet.x - 56) : 900;
  const avatars = await maskSelector(page, AVATAR, 2);
  const opts = { region: { x: 0, y: 56, width: left, height: 900 - 56 }, exclude: [grow({ x: bell.x, y: bell.y, width: bell.width, height: bell.height }, 8), ...avatars] };
  const a = flickerScore(opening, opts);
  const b = flickerScore(closing, opts);
  const score = a.score >= b.score ? a : b;
  const frames = [...opening, ...closing];
  const pct = Math.round(score.score * 1e6) / 1e4;
  const findings: Finding[] = score.score > 0.0001 ? [{ probe: 'overlay', route: route.pattern, mode: 'dots', trigger: '(sheet pixels)', detail: `${pct} % of the page left of the sheet flashed (gate 0.01 %)`, data: { pct, frames: score.frames } }] : [];
  const res = ratchet(findings, { probes: ['overlay'], route: route.pattern, mode: 'dots', triggers: (t) => t === '(sheet pixels)' });
  writePart(info, { route: route.pattern, mode: 'dots', probes: ['overlay'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { pct, open: Math.round(a.score * 1e6) / 1e4, close: Math.round(b.score * 1e6) / 1e4, frames: frames.length, considered: score.considered } }, t0);
  expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
});
