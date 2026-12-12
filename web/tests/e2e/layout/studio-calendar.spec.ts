/**
 * W09-09: the Calendar stays as 2.0 built it (kit ContentCalendar): the
 * toolbar above, the unplaced list beside the 7-column month, no sideways
 * scroll.
 *
 * "layout: studio-calendar" checks it against W16's recorded 2.0 baseline,
 * records/kept/studio-calendar.json: measured on the 2.0 build at fos-p10 by
 * scripts/fos/parity/capture-founderos-2.0.mjs, and measured here the same way
 * (the same selectors, fixture, month and clock), through the harness's
 * checks. The first test keeps the 2.0 structure checks it had before the
 * record existed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { studioLibrary } from '../studio-helpers';
import { checkLayout, describeFailures } from './harness/checks.ts';
import { measureInPage, type RegionTarget } from './harness/measure.ts';
import { KEPT_RECORDS_DIR, loadRecord, pairName, stateDef } from './harness/record.ts';
import { reportFileName, writeReport } from './harness/report.ts';
import { resolveState } from './harness/states.ts';
import { boxes, sideways } from './studio-sizes.ts';

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

type Kept = { route: string; clock?: string; ready: string; regions: Record<string, string> };
const record = loadRecord('studio-calendar', KEPT_RECORDS_DIR);
const kept = (JSON.parse(readFileSync(new URL('../../../../scripts/fos/parity/founderos-2.0-regions.json', import.meta.url), 'utf8')) as Record<string, Kept>)['studio-calendar']!;
const targets: RegionTarget[] = Object.entries(kept.regions).map(([id, sel]) => ({ id, selectors: [sel] }));

test.describe('layout: studio-calendar', () => {
  test('studio-calendar › ready', async ({ page }) => {
    const resolved = await resolveState(stateDef(record, 'ready').mock);
    expect(resolved.found, resolved.note).toBe(true);
    if (kept.clock) await page.clock.setFixedTime(new Date(kept.clock));
    const api = await mockApi(page, { welcomeChecked: true, ...(resolved.api ?? {}) });
    await page.addInitScript((id) => {
      localStorage.setItem('fos-workspace-id', id);
      localStorage.setItem('fos-sidebar', '1');
    }, E2E_WORKSPACE_ID);
    await page.goto(resolved.path ?? record.route);
    await expect(page.locator(kept.ready)).toBeVisible({ timeout: 15_000 });
    const dock = page.locator('[data-testid="chat-dock-toggle"][aria-pressed="true"]');
    if (await dock.count()) await dock.first().click();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const m = await page.evaluate(measureInPage, { regions: targets, countMatches: true });
    const report = checkLayout(record, m, { state: 'ready', at: 1440 });
    await page.evaluate(() => window.scrollTo(0, 0));
    if (!report.ok) {
      const png = await page.screenshot({ fullPage: true, animations: 'disabled' });
      const file = writeReport(join(test.info().project.outputDir, 'layout', reportFileName(report)), report, { png, w: png.readUInt32BE(16), h: png.readUInt32BE(20) });
      await test.info().attach(reportFileName(report), { path: file, contentType: 'text/html' });
    }
    // The pair's FounderOS side (scripts/fos/parity/capture-founderos.mjs sets this).
    const capture = process.env.FOS_PARITY_CAPTURE;
    if (capture) {
      mkdirSync(capture, { recursive: true });
      await page.screenshot({ path: join(capture, `${pairName(record, 'ready')}.founderos.png`), animations: 'disabled' });
    }
    expect(api.unmocked, 'API calls without a mock').toEqual([]);
    expect(report.ok, describeFailures(report)).toBe(true);
  });
});

test('the 2.0 month, list and toolbar, unchanged', async ({ page }) => {
  await mockApi(page, { welcomeChecked: true, ...studioLibrary() });
  await page.addInitScript((id) => {
    localStorage.setItem('fos-workspace-id', id);
    localStorage.setItem('fos-sidebar', '1');
  }, E2E_WORKSPACE_ID);
  await page.goto('/studio/calendar');
  const month = page.getByRole('table', { name: 'Month' });
  await expect(month).toBeVisible({ timeout: 15_000 });
  const cols = await month.evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
  expect(cols).toBe(7);
  const b = await boxes(page, { cal: '[data-slot="content-calendar"]', month: '[role="table"][aria-label="Month"]', prev: '[aria-label="Previous month"]', list: '[data-slot="calendar-unplaced"]' });
  expect(b.prev!.y).toBeLessThan(b.month!.y);
  if (b.list) expect(b.list.x + b.list.w <= b.month!.x + 1 || b.list.y >= b.month!.y + b.month!.h - 1).toBe(true);
  // One W09 addition sits in the toolbar slot only: New idea.
  await expect(page.getByTestId('new-idea')).toBeVisible();
  expect(await sideways(page)).toBe(false);
});

/**
 * W03-29: the chat dock's collapsed bar is fixed over the page, and the shell
 * keeps the room it covers at every page's foot (dock-reserve.ts), so with the
 * fixture library the month's last row (Austin reel, Austin teaser, Office
 * tour) scrolls clear of the bar and its entries can be pressed and dragged.
 * At the window size the harness found it (1400 x 900) and at the fit size
 * (1024 x 700): scrolled to the end, no entry lies under the bar's top edge,
 * and each entry on screen is what elementFromPoint finds at its centre.
 */
for (const size of [
  { width: 1400, height: 900 },
  { width: 1024, height: 700 },
]) {
  test(`the month's last row clears the chat dock at ${size.width} x ${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockApi(page, { welcomeChecked: true, ...studioLibrary() });
    await page.addInitScript((id) => {
      localStorage.setItem('fos-workspace-id', id);
      localStorage.setItem('fos-sidebar', '1');
    }, E2E_WORKSPACE_ID);
    await page.goto('/studio/calendar');
    await expect(page.getByRole('table', { name: 'Month' })).toBeVisible({ timeout: 15_000 });
    const bar = page.getByTestId('chat-dock-bar');
    await expect(bar).toBeVisible();
    await expect(page.locator('[data-slot="content-calendar"] [draggable="true"]', { hasText: 'Office tour' })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    await page.waitForFunction(() => Math.ceil(window.scrollY + innerHeight) >= document.scrollingElement!.scrollHeight - 1);
    const r = await page.evaluate(() => {
      const dockTop = document.querySelector('[data-testid="chat-dock-bar"]')!.getBoundingClientRect().top;
      const topbarBottom = document.querySelector('[data-slot="app-topbar"]')?.getBoundingClientRect().bottom ?? 0;
      const covered: string[] = [];
      const missed: string[] = [];
      const pressed: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('[data-slot="content-calendar"] [draggable="true"]')) {
        const b = el.getBoundingClientRect();
        const name = (el.textContent ?? '').trim().slice(0, 40);
        if (b.bottom > dockTop) covered.push(`${name} bottom ${Math.round(b.bottom)} > dock top ${Math.round(dockTop)}`);
        if (b.top < topbarBottom) continue; // above the fold: it scrolls back down to it
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (hit && el.contains(hit)) pressed.push(name);
        else missed.push(`${name}: ${hit ? hit.closest('[data-slot],[data-testid]')?.getAttribute('data-slot') ?? hit.tagName : 'nothing'}`);
      }
      return { covered, missed, pressed };
    });
    expect(r.covered, 'entries under the dock bar at the end of the scroll').toEqual([]);
    expect(r.missed, 'entries another element covers').toEqual([]);
    for (const name of ['Austin reel', 'Austin teaser', 'Office tour']) expect(r.pressed.some((p) => p.startsWith(name)), `${name} is hit-testable`).toBe(true);
  });
}
