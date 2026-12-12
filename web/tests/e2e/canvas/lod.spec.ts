import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, crossSiteFrames, frameUrl, openWork, probes, win } from './canvas-helpers';

/**
 * C-31 (C §3.7, §3.9): with stub renderers, the levels each window goes
 * through match the table (hot at zoom >= 0.6, warm from 0.6 down to the
 * 0.55 hysteresis, cold under 0.3; over the budget warm), `capture` runs on
 * each demotion to cold and its picture is what the Snapshot shows, and an
 * embed's snapshot is a card (favicon, title and host), never a picture.
 */
const G1 = win({ kind: 'brain', x: 40, y: 40, w: 300, h: 200, title: 'G1' });
const G2 = win({ kind: 'brain', x: 380, y: 40, w: 300, h: 200, title: 'G2' });
const E = win({ kind: 'browser_embed', x: 40, y: 300, w: 300, h: 200, title: 'Docs', props: { url: frameUrl(7) } });

test.use({ apiOptions: canvas({ windows: [G1, G2, E] }), viewport: { width: 1440, height: 900 }, bypassCSP: true });

/** Register stub renderers for `brain` (live cost webgl) with React from the app's own module graph. */
async function stubs(page: Page) {
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => /\/node_modules\/\.vite\/deps\/react\.js(\?|$)/.test(n));
    if (!url) throw new Error('React is not loaded from the dev server');
    const React = (await import(/* @vite-ignore */ url)) as { createElement: (...a: unknown[]) => unknown; default?: { createElement: (...a: unknown[]) => unknown } };
    const h = React.createElement ?? React.default!.createElement;
    const w = window as unknown as { __levels: [string, string, string][]; __captures: string[] };
    w.__levels = [];
    w.__captures = [];
    window.__fosCanvas.registerRenderer({
      kind: 'brain',
      Live: ({ win, level }: { win: { id: string }; level: string }) => h('div', { 'data-stub-live': win.id, 'data-stub-level': level }, `live ${level}`),
      Snapshot: ({ win, snapshot }: { win: { id: string }; snapshot: { type: string; text?: string } | null }) => h('div', { 'data-stub-snap': win.id }, snapshot?.type === 'text' ? snapshot.text : 'no picture'),
      capture: async (win: { title: string }) => {
        w.__captures.push(win.title);
        return { type: 'text', text: `last screen of ${win.title}` };
      },
      onLevel: (from: string, to: string, win: { title: string }) => w.__levels.push([win.title, from, to]),
    } as never);
  });
}
const levels = (page: Page) => page.evaluate(() => (window as unknown as { __levels: [string, string, string][] }).__levels.map((l) => l.join(' ')));
const zoomTo = (page: Page, z: number) => page.evaluate((zz) => window.__eng().camera.set({ zoom: zz }), z);
const level = (page: Page, id: string) => page.locator(`[data-window-id="${id}"]`).getAttribute('data-level');

test('the recorded transitions match the table; capture on demotion; the embed snapshot is a card', async ({ page }) => {
  await probes(page);
  await crossSiteFrames(page);
  await openWork(page, 3);
  await stubs(page);
  for (const g of [G1, G2]) await expect(page.locator(`[data-stub-live="${g.id}"]`)).toHaveText('live hot');

  // 0.58: still hot (hysteresis keeps hot down to 0.55).
  await zoomTo(page, 0.58);
  await page.waitForTimeout(250);
  expect(await levels(page)).toEqual([]);
  // 0.5: warm, at once.
  await zoomTo(page, 0.5);
  await expect.poll(() => levels(page)).toEqual(['G1 hot warm', 'G2 hot warm']);
  await expect(page.locator(`[data-stub-live="${G1.id}"]`)).toHaveText('live warm');
  // 0.2: cold; each demotion captures, and the Snapshot shows the capture.
  await zoomTo(page, 0.2);
  await expect.poll(() => levels(page)).toEqual(['G1 hot warm', 'G2 hot warm', 'G1 warm cold', 'G2 warm cold']);
  expect(await page.evaluate(() => (window as unknown as { __captures: string[] }).__captures)).toEqual(['G1', 'G2']);
  await expect(page.locator(`[data-stub-snap="${G1.id}"]`)).toHaveText('last screen of G1');
  // The embed, cold: a card with its host, no iframe and no picture.
  await expect.poll(() => level(page, E.id)).toBe('cold');
  const embed = page.locator(`[data-window-id="${E.id}"]`);
  await expect(embed.locator('iframe')).toHaveCount(0);
  await expect(embed.locator('img')).toHaveCount(0);
  await expect(embed.locator('[data-window-availability="cold"]')).toContainText(new URL(frameUrl(7)).host);
  // Back to 1: promoted once the camera settles (150 ms), not before.
  await zoomTo(page, 1);
  await page.waitForTimeout(60);
  expect(await levels(page)).toHaveLength(4);
  await expect.poll(() => levels(page)).toEqual(['G1 hot warm', 'G2 hot warm', 'G1 warm cold', 'G2 warm cold', 'G1 cold hot', 'G2 cold hot']);
  await expect(embed.locator('iframe')).toHaveCount(1);
  // Over the budget: one WebGL slot leaves the other window warm (the DOM renderer).
  await page.evaluate(() => window.__eng().setBudgets({ ...window.__eng().budgets, webgl: 1 }));
  await expect.poll(async () => [await level(page, G1.id), await level(page, G2.id)].sort()).toEqual(['hot', 'warm']);
});
