import { expect, test } from '../fixtures';
import { canvas, engineWindow, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-23 (C §3.5): Close (×, Delete or Backspace) sets state docked and keeps
 * the session: the renderer unmounts and nothing ends the resource it shows.
 * Closed windows reopen at their last rect. Delete window (the menu, with a
 * confirm) is a soft win.delete, restorable.
 */
const T = win({ kind: 'agent_chat', x: 100, y: 100, title: 'Research thread', ref: { type: 'thread', id: '01900000-0000-7000-8000-0000000c1a51' } });
const N = win({ x: 700, y: 100, title: 'Notes' });

test.use({ apiOptions: canvas({ windows: [T, N] }), viewport: { width: 1440, height: 900 } });

test('close keeps the session; the mock records no session-ending call', async ({ page, api }) => {
  await probes(page);
  await openWork(page, 2);
  const from = api.calls.length;
  const f = page.locator(`[data-window-id="${T.id}"]`);
  await f.locator('[data-window-action="close"]').click();
  await expect(f).toBeHidden();
  await expect.poll(async () => (await engineWindow(page, T.id)).state).toBe('docked');
  await page.waitForTimeout(300);
  const after = api.calls.slice(from);
  // Exactly the one ops request; no DELETE, and no other write anywhere (threads, agents, sessions).
  const writes = after.filter((c) => c.method !== 'GET');
  expect(writes.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([`POST ${opsRequests(api).at(-1)!.url.pathname}`]);
  expect((writes[0]!.body as { ops: unknown[] }).ops).toEqual([{ k: 'win.set', id: T.id, p: { state: 'docked' } }]);
  // The ref is untouched; reopening brings it back at its last rect.
  const closed = await engineWindow(page, T.id);
  expect(closed.ref).toEqual(T.ref);
  await page.evaluate((id) => window.__fosCanvas.focusWindow(id), T.id);
  await expect(f).toBeVisible();
  expect((await engineWindow(page, T.id)).rect).toEqual(T.rect);
});

test('Delete and Backspace close the selection', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  await page.evaluate((id) => window.__eng().select([id]), N.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await engineWindow(page, N.id)).state).toBe('docked');
  await page.evaluate((id) => window.__fosCanvas.focusWindow(id), N.id);
  await page.evaluate((id) => window.__eng().select([id]), N.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await engineWindow(page, N.id)).state).toBe('docked');
});

test('delete window: a confirm, a soft win.delete, then restore', async ({ page, api }) => {
  await probes(page);
  await openWork(page, 2);
  await page.locator(`[data-window-id="${N.id}"] [data-window-action="menu"]`).click();
  await page.locator(`[data-window-menu="${N.id}"] [data-menu="delete"]`).click();
  const dialog = page.locator(`[data-window-delete-confirm="${N.id}"]`);
  await expect(dialog).toContainText('restore it for 30 days');
  await dialog.getByRole('button', { name: 'Delete window' }).click();
  await expect(page.locator(`[data-window-id="${N.id}"]`)).toHaveCount(0);
  expect((opsRequests(api).at(-1)!.body as { ops: unknown[] }).ops).toEqual([{ k: 'win.delete', id: N.id }]);
  await page.evaluate((id) => window.__eng().restoreWindow(id), N.id);
  await expect(page.locator(`[data-window-id="${N.id}"]`)).toBeVisible();
  expect((opsRequests(api).at(-1)!.body as { ops: unknown[] }).ops).toEqual([{ k: 'win.restore', id: N.id }]);
});

// C-23's space menu (Work app): Closed windows reopen at their last rect; Trash lists Go's deleted windows
// (GET /trash) and restores them; the Windows list names every window with its kind, state and level.
test('the space menu: Closed windows reopens one at its last rect', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  await page.locator(`[data-window-id="${T.id}"] [data-window-action="close"]`).click();
  await expect(page.locator(`[data-window-id="${T.id}"]`)).toBeHidden();
  await page.locator('[data-space-menu]').click();
  await page.locator(`[data-closed-window="${T.id}"]`).click();
  await expect(page.locator(`[data-window-id="${T.id}"]`)).toBeVisible();
  expect((await engineWindow(page, T.id)).rect).toEqual(T.rect);
  await page.locator('[data-space-menu]').click();
  await expect(page.locator('[data-closed-windows]')).toContainText('None closed');
});

test.describe('trash from Go', () => {
  const GONE = { ...win({ x: 100, y: 500, title: 'Old plan' }), deleted_at: '2026-12-10T10:00:00Z' };
  test.use({ apiOptions: canvas({ windows: [T, N, GONE] }) });

  test('the space menu: Trash lists a window deleted before this visit and restores it', async ({ page, api }) => {
    await probes(page);
    await openWork(page, 2);
    await page.locator('[data-space-menu]').click();
    await page.getByRole('menuitem', { name: 'Trash' }).click();
    const sheet = page.locator('[data-space-sheet="trash"]');
    await expect(sheet.locator(`[data-trash-window="${GONE.id}"]`)).toContainText('Old plan');
    await sheet.locator(`[data-trash-window="${GONE.id}"]`).getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => opsRequests(api).flatMap((c) => (c.body as { ops: unknown[] }).ops)).toContainEqual({ k: 'win.restore', id: GONE.id });
    await expect(page.locator(`[data-window-id="${GONE.id}"]`)).toBeVisible({ timeout: 15_000 });
  });
});

test('the space menu: the Windows list names every window, its kind, state and level', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  await page.locator(`[data-window-id="${N.id}"] [data-window-action="minimize"]`).click();
  await page.locator('[data-space-menu]').click();
  await page.getByRole('menuitem', { name: 'Windows' }).click();
  const list = page.locator('[data-space-sheet="windows"] [data-canvas-windows-list]');
  await expect(list.locator(`[data-windows-list-item="${T.id}"]`)).toContainText('Research thread, Chat, open');
  await expect(list.locator(`[data-windows-list-item="${N.id}"]`)).toContainText('Notes, Notes, minimized, snapshot');
});
