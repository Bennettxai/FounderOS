import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, engineWindow, frames, openWork, probes, titleBar, win } from './canvas-helpers';

/**
 * C-16 (C §3.3): a drag snaps to other windows' edges (with a guide in the
 * screen-space overlay while it runs), holding Cmd (Ctrl elsewhere)
 * disables snapping for that gesture, and the space's `snap: false` setting
 * disables it for the space.
 */
const A = win({ x: 100, y: 100, w: 400, h: 300, title: 'Anchor' });
const M = win({ x: 600, y: 500, w: 300, h: 200, title: 'Mover' });

test.use({ apiOptions: canvas({ windows: [A, M] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
});

/** Drag Mover so its left edge would land `off` px right of Anchor's right edge (500 + off), top at 137. */
async function dragNear(page: Page, off: number, modifiers: string[] = [], midway?: () => Promise<void>) {
  const p = await titleBar(page, M.id);
  const dx = 500 + off - 600;
  const dy = 137 - 500;
  for (const k of modifiers) await page.keyboard.down(k);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(p.x + (dx * i) / 20, p.y + (dy * i) / 20);
    await frames(page, 1);
  }
  await midway?.();
  await page.mouse.up();
  for (const k of modifiers) await page.keyboard.up(k);
  await frames(page, 2);
}

test('snaps to a window edge and draws the guide while dragging', async ({ page }) => {
  await dragNear(page, 5, [], async () => {
    await expect(page.locator('[data-canvas-overlay] [data-guide="edge"]').first()).toBeAttached();
  });
  await expect.poll(async () => (await engineWindow(page, M.id)).rect.x).toBe(500);
  // The guides are gone once the gesture ends.
  await expect(page.locator('[data-canvas-overlay] [data-guide]')).toHaveCount(0);
});

test('Cmd (Ctrl elsewhere) disables snapping for the gesture', async ({ page }) => {
  await dragNear(page, 5, ['ControlOrMeta']);
  await expect.poll(async () => (await engineWindow(page, M.id)).rect.x).toBe(505);
});

test("the space's snap: false disables it", async ({ page }) => {
  // The setting arrives as K3's space.set, the way another member's change would.
  await page.evaluate(() => {
    const e = window.__eng();
    return e.commit([{ k: 'space.set', p: { settings: { snap: false } } }], { label: 'Settings', undoable: false });
  });
  await dragNear(page, 5);
  await expect.poll(async () => (await engineWindow(page, M.id)).rect.x).toBe(505);
});
