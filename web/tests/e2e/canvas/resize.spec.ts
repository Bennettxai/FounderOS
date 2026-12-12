import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { box, canvas, engineWindow, frames, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-12 (C §3.2): eight resize handles (edges 6 px, corners 12 px), K2's min
 * and max, a renderer's aspect, Shift for any window's aspect, and a left or
 * top handle moves the origin. One ops request per resize.
 */
// notes: min 240 x 200, max 1200 x 2000. computer: 16:9, min 480 x 270.
const N = win({ x: 300, y: 200, w: 400, h: 300, title: 'Notes' });
const C = win({ kind: 'computer', x: 720, y: 0, w: 480, h: 270, title: 'Desk' });

test.use({ apiOptions: canvas({ windows: [N, C] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
});

async function pull(page: Page, id: string, handle: string, dx: number, dy: number, modifiers: string[] = []) {
  const h = page.locator(`[data-window-id="${id}"] [data-resize-handle="${handle}"]`);
  const b = (await h.boundingBox())!;
  const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  for (const k of modifiers) await page.keyboard.down(k);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(from.x + (dx * i) / 10, from.y + (dy * i) / 10);
    await frames(page, 1);
  }
  await page.mouse.up();
  for (const k of modifiers) await page.keyboard.up(k);
  await frames(page, 2);
}

test('eight handles: edges 6 px, corners 12 px', async ({ page }) => {
  const sizes = await page.locator(`[data-window-id="${N.id}"] [data-resize-handle]`).evaluateAll((els) => els.map((e) => [e.getAttribute('data-resize-handle'), e.getBoundingClientRect().width, e.getBoundingClientRect().height] as const));
  expect(sizes.map((s) => s[0]).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  for (const [h, w, hh] of sizes) {
    if (h!.length === 2) expect([w, hh], h!).toEqual([12, 12]);
    else expect(h === 'e' || h === 'w' ? w : hh, h!).toBe(6);
  }
});

test('the bottom-right corner grows the window; one ops request', async ({ page, api }) => {
  const before = opsRequests(api).length;
  // Cmd/Ctrl off-snaps, so the size is the drag exactly.
  await pull(page, N.id, 'se', 120, 90, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, N.id)).rect).toEqual({ x: 300, y: 200, w: 520, h: 390 });
  await expect.poll(() => opsRequests(api).length - before).toBe(1);
});

test('a left or top handle moves the origin; the opposite edge stays', async ({ page }) => {
  await pull(page, N.id, 'nw', -60, -40, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, N.id)).rect).toEqual({ x: 240, y: 160, w: 460, h: 340 });
  await pull(page, N.id, 'w', 100, 0, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, N.id)).rect).toEqual({ x: 340, y: 160, w: 360, h: 340 });
});

test('the kind minimum and maximum hold', async ({ page }) => {
  await pull(page, N.id, 'se', -400, -400, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, N.id)).rect).toEqual({ x: 300, y: 200, w: 240, h: 200 });
  // A top drag past the minimum stops with the bottom edge where it was.
  await pull(page, N.id, 'n', 0, 300, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, N.id)).rect).toEqual({ x: 300, y: 200, w: 240, h: 200 });
});

test("a renderer's aspect: the computer stays 16:9", async ({ page }) => {
  // The bottom-left corner, out and a little down: width leads, height follows at 16:9, the right edge stays.
  await pull(page, C.id, 'sw', -160, 10);
  await expect.poll(async () => (await engineWindow(page, C.id)).rect.w).toBeGreaterThan(480);
  const r = (await engineWindow(page, C.id)).rect;
  expect(Math.abs(r.w / r.h - 16 / 9)).toBeLessThan(0.01);
  expect(r.x + r.w).toBe(1200);
  expect(r.y).toBe(0);
});

test('Shift keeps any window aspect', async ({ page }) => {
  await pull(page, N.id, 'e', 200, 0, ['Shift']);
  const r = (await engineWindow(page, N.id)).rect;
  expect(r.w).toBe(600);
  expect(r.h).toBe(450);
  const b = await box(page, N.id);
  expect(b.width / b.height).toBeCloseTo(4 / 3, 2);
});
