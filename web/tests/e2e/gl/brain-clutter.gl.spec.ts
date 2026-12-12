import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { requireChrome } from './gl-helpers';
import { openBrainGl, openCore, pageApi } from './brain-page-gl';

/**
 * W06-25, the clutter rule, on the real page: at rest no file edges (reads
 * appear only on hover and focus), at most 40 DOM labels, files never
 * labelled; the 1,000-page dive keeps to 40 labels; and with everything open
 * at most 12 blurred layers (§5, the library's T9).
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off' });

const reads = (page: Page) => page.evaluate(() => window.__kgStats!.edgesByKind.reads ?? 0);

test.describe('brain-530', () => {
  test.use({ apiOptions: pageApi('brain-530') });

  test('at rest: no reads edges, at most 40 labels, only department labels', async ({ page }) => {
    await openBrainGl(page);
    expect(await reads(page)).toBe(0);
    const labels = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.brain-label')].map((l) => l.dataset.kind));
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThanOrEqual(40);
    expect(new Set(labels)).toEqual(new Set(['department']));
    expect(await page.evaluate(() => window.__kgBrain!.labels())).toBe(labels.length);
  });

  test("a skill's reads edges appear on hover and go when it ends; agent labels only in focus", async ({ page }) => {
    await openBrainGl(page);
    const skill = await page.evaluate(() => window.__kgBrain!.ids('skill')[0]);
    await page.evaluate((id) => window.__kgBrain!.hover(id), skill);
    await expect.poll(() => reads(page)).toBeGreaterThan(0);
    await page.evaluate(() => window.__kgBrain!.hover(null));
    await expect.poll(() => reads(page)).toBe(0);
    await page.evaluate(() => window.__kgBrain!.focus(0));
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.brain-label[data-kind="agent"]')].length)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.querySelectorAll('.brain-label').length)).toBeLessThanOrEqual(40);
  });

  test('with everything open (focus, card, hover chip, sections in view, docked pill): at most 12 blurred layers', async ({ page }) => {
    await openBrainGl(page);
    await page.evaluate(() => window.__kgBrain!.focus(0));
    await page.waitForTimeout(1000);
    const agent = await page.evaluate(() => window.__kgBrain!.ids('agent')[0]);
    const p = await page.evaluate((id) => window.__kgBrain!.nodeAt(id), agent);
    await page.mouse.click(p!.x, p!.y);
    await expect(page.getByTestId('brain-card')).toBeVisible();
    await page.mouse.move(p!.x, p!.y + 1);
    await expect(page.getByTestId('brain-hover-chip')).toBeVisible();
    const count = async () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('body *')].filter((el) => {
          const cs = getComputedStyle(el);
          const f = cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none';
          if (f === 'none' || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
        }).length,
      );
    const atStage = await count();
    expect(atStage, 'blurred layers over the open stage').toBeLessThanOrEqual(12);
    await page.evaluate(() => window.scrollTo(0, 1600));
    await expect(page.getByTestId('brain-docked-pill')).toBeVisible();
    const atSections = await count();
    expect(atSections, 'blurred layers with the sections in view').toBeLessThanOrEqual(12);
    test.info().annotations.push({ type: 'blurred layers', description: `stage open: ${atStage}, sections: ${atSections}` });
  });
});

test.describe('brain-1000', () => {
  test.use({ apiOptions: pageApi('brain-1000') });
  test('the dive: at most 40 labels, no reads edges', async ({ page }) => {
    await openBrainGl(page);
    await openCore(page);
    const n = await page.evaluate(() => document.querySelectorAll('.brain-label').length);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(40);
    expect(await reads(page)).toBe(0);
  });
});
