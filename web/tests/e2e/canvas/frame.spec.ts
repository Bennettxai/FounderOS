import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, engineWindow, openWork, probes, win } from './canvas-helpers';

/**
 * C-11 (C §3.2): the frame chrome. A 32 px title bar with the kind icon,
 * the title (double-click to rename, 200 chars), a runtime badge slot and a
 * status slot, then Focus, Minimize, Close and the `···` menu (Lock, Group,
 * Content zoom, Delete window, then items other workstreams register). The
 * focused window gets the focus ring; content zoom runs 50% to 200% in 10%
 * steps, stored as props.content_zoom.
 */
const N = win({ x: 40, y: 40, title: 'Plan' });
const W = win({ kind: 'browser_embed', x: 500, y: 40, title: 'Docs', props: {} });
const L = win({ kind: 'terminal_local', x: 40, y: 400, title: 'Shell' });

test.use({ apiOptions: canvas({ windows: [N, W, L] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 3);
});

const frame = (page: Page, id: string) => page.locator(`[data-window-id="${id}"]`);

test('the title bar: 32 px, icon, title, slots and buttons', async ({ page }) => {
  const f = frame(page, N.id);
  await expect(f).toHaveAttribute('role', 'group');
  await expect(f).toHaveAccessibleName('Plan');
  const bar = f.locator('[data-window-titlebar]');
  expect((await bar.boundingBox())!.height).toBeCloseTo(32, 0);
  await expect(bar.locator('svg').first()).toBeVisible();
  await expect(bar.locator('[data-window-title]')).toHaveText('Plan');
  await expect(bar.locator('[data-window-badges]')).toHaveCount(1);
  for (const a of ['focus', 'minimize', 'close', 'menu']) await expect(bar.locator(`[data-window-action="${a}"]`)).toBeVisible();
  // The runtime badge: Local for a terminal on this Mac.
  await expect(frame(page, L.id).locator('[data-window-runtime]')).toHaveText('Local');
  // The status slot: the renderer's badge (an embed says Web).
  await expect(frame(page, W.id).locator('[data-window-status]')).toHaveText('Web');
});

test('double-click renames, at most 200 chars, one op; Escape cancels', async ({ page, api }) => {
  const title = frame(page, N.id).locator('[data-window-title]');
  await title.dblclick();
  const input = frame(page, N.id).getByRole('textbox', { name: 'Window title' });
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('maxlength', '200');
  await input.fill('x'.repeat(250));
  await expect(input).toHaveValue('x'.repeat(200));
  await input.fill('Launch plan');
  await input.press('Enter');
  await expect(title).toHaveText('Launch plan');
  await expect.poll(async () => (await engineWindow(page, N.id)).title).toBe('Launch plan');
  const ops = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/ops'));
  expect(ops.at(-1)!.body).toMatchObject({ ops: [{ k: 'win.set', id: N.id, p: { title: 'Launch plan' } }] });
  await title.dblclick();
  await frame(page, N.id).getByRole('textbox', { name: 'Window title' }).fill('Nope');
  await page.keyboard.press('Escape');
  await expect(title).toHaveText('Launch plan');
});

test('the focus ring goes to the focused window', async ({ page }) => {
  await frame(page, N.id).locator('[data-window-title]').click();
  await expect(frame(page, N.id)).toHaveAttribute('data-focused', '');
  await expect(frame(page, W.id)).not.toHaveAttribute('data-focused', '');
  const ring = await frame(page, N.id).evaluate((el) => getComputedStyle(el).boxShadow);
  expect(ring).not.toBe('none');
  await frame(page, W.id).locator('[data-window-title]').click();
  await expect(frame(page, W.id)).toHaveAttribute('data-focused', '');
  await expect(frame(page, N.id)).not.toHaveAttribute('data-focused', '');
});

test('the ··· menu: Lock, Group, Content zoom, Delete window, and registered items', async ({ page }) => {
  await page.evaluate(() =>
    window.__fosCanvas.registerWindowMenuItem({ id: 'e2e-share', label: 'Share this window', when: (w: { kind: string }) => w.kind === 'notes', onSelect: () => ((window as unknown as { __shared: boolean }).__shared = true) }),
  );
  await frame(page, N.id).locator('[data-window-action="menu"]').click();
  const menu = page.locator(`[data-window-menu="${N.id}"]`);
  await expect(menu).toBeVisible();
  for (const m of ['lock', 'group', 'content-zoom', 'delete', 'e2e-share']) await expect(menu.locator(`[data-menu="${m}"]`)).toBeVisible();
  await menu.locator('[data-menu="e2e-share"]').click();
  expect(await page.evaluate(() => (window as unknown as { __shared?: boolean }).__shared)).toBe(true);
  // Not on an embed (its `when` says notes only).
  await frame(page, W.id).locator('[data-window-action="menu"]').click();
  await expect(page.locator(`[data-window-menu="${W.id}"] [data-menu="e2e-share"]`)).toHaveCount(0);
});

test('content zoom: 50% to 200% in 10% steps, stored as props.content_zoom', async ({ page }) => {
  await frame(page, N.id).locator('[data-window-action="menu"]').click();
  await page.locator(`[data-window-menu="${N.id}"] [data-menu="content-zoom"]`).click();
  const items = page.locator('[data-content-zoom]');
  await expect(items).toHaveCount(16);
  expect(await items.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-content-zoom'))))).toEqual([0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]);
  await page.locator('[data-content-zoom="1.5"]').click();
  await expect.poll(async () => (await engineWindow(page, N.id)).props.content_zoom).toBe(1.5);
  const t = await frame(page, N.id).locator('.cv-zoom').evaluate((el) => (el as HTMLElement).style.transform);
  expect(t).toBe('scale(1.5)');
});
