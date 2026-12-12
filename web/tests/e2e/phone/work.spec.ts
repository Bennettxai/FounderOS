import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { win } from '../canvas/helpers';
import { forModes, openPhone } from './modes';

/**
 * C-69 (C §3.11): below 600 px, Work is the Chat view plus a Windows list,
 * and the canvas isn't drawn. The list names every window with its kind and
 * state (a closed window says closed). No rail, and none of the canvas's
 * controls: views, Simple and Pro, layouts.
 */

const WINDOWS = [
  win('notes', { title: 'Launch plan' }),
  win('browser_embed', { title: 'Pricing page', props: { url: 'https://example.test/' } }),
  win('notes', { title: 'Old draft', state: 'docked' }),
];

test.use({ apiOptions: withCanvas({ windows: WINDOWS }) });

forModes(() => {
  test('the Chat view and a Windows list, no canvas', async ({ page }) => {
    await openPhone(page, '/work');
    await expect(page.locator('[data-work]')).toHaveAttribute('data-view', 'chat');
    await expect(page.locator('[data-chat-view]')).toBeVisible();
    const list = page.locator('[data-windows-list]');
    await expect(list).toBeVisible();
    await expect(list.locator('[data-window-row]')).toHaveCount(3);
    await expect(list).toContainText('Launch plan');
    await expect(list.locator(`[data-window-row="${WINDOWS[1]!.id}"]`)).toContainText('Web page');
    await expect(list.locator(`[data-window-row="${WINDOWS[2]!.id}"]`)).toContainText('closed');
    await expect(page.locator('[data-canvas-stage], [data-window]')).toHaveCount(0);
    // Nothing that only means something on a canvas.
    await expect(page.locator('[data-work-topbar] :is([data-views], [data-mode], [data-layouts-menu])')).toHaveCount(0);
    await expect(page.locator('[data-slot="sidebar"]:not([data-mobile])')).toHaveCount(0);
    // Nothing sideways: the page fits the phone.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
