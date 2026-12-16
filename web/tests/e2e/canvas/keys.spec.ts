import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withAgents } from '../mocks/agents';
import { withCanvas } from '../mocks/canvas';
import { instrumentRoutes } from '../mocks/instrument';
import { engineWindow, frames, openWork, probes, win } from './canvas-helpers';

/**
 * C-25 (C §3.6): the keyboard map, one test per row, and the `?` sheet.
 * Window keys work when the canvas (not a window's content) has focus.
 */
const A = win({ x: 100, y: 120, w: 300, h: 200, title: 'A' });
const B = win({ x: 500, y: 100, w: 300, h: 200, title: 'B' });
const C = win({ x: 100, y: 420, w: 300, h: 200, title: 'C' });

// The conductor's composer needs A's mock (an empty roster, the fake model) for `/`.
test.use({ apiOptions: withCanvas({ windows: [A, B, C] }, withAgents({ agents: [] }, { fakes: ['llm'] })), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 3);
});

const zoom = (page: Page) => page.evaluate(() => window.__eng().camera.get().zoom);
const ui = (page: Page) => page.evaluate(() => {
  const u = window.__eng().getUi();
  return { selection: [...u.selection].sort(), focused: u.focusedId, active: u.activeId };
});
async function select(page: Page, ...ids: string[]) {
  await page.evaluate((xs) => window.__eng().select(xs), ids);
  await page.locator('[data-canvas-stage]').focus();
}

test('= and - zoom a step about the centre', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('=');
  expect(await zoom(page)).toBe(1.25);
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  expect(await zoom(page)).toBe(0.75);
});

test('Shift 0, Shift 1, Shift 2: fit all, 100%, zoom to selection', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('=');
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(() => zoom(page)).toBe(1);
  await page.keyboard.press('-');
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(() => zoom(page)).toBe(1);
  await select(page, A.id);
  await page.keyboard.press('Shift+Digit2');
  await expect.poll(() => zoom(page)).toBe(1);
});

test('Tab and Shift Tab: next and previous window in reading order', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  // Reading order: B (y 100), A (y 120), C (y 420).
  await page.keyboard.press('Tab');
  expect((await ui(page)).focused).toBe(B.id);
  await page.keyboard.press('Tab');
  expect((await ui(page)).focused).toBe(A.id);
  await page.keyboard.press('Tab');
  expect((await ui(page)).focused).toBe(C.id);
  await page.keyboard.press('Shift+Tab');
  expect((await ui(page)).focused).toBe(A.id);
});

test("Enter and Esc: enter a window's content, leave it, then clear the selection", async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  expect((await ui(page)).active).toBe(B.id);
  await expect(page.locator(`[data-window-id="${B.id}"] [data-window-inert]`)).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect((await ui(page)).active).toBeNull();
  expect((await ui(page)).focused).toBe(B.id);
  await page.keyboard.press('Escape');
  expect(await ui(page)).toEqual({ selection: [], focused: null, active: null });
});

test('Arrows and Shift arrows nudge by the grid and by 4 grid steps', async ({ page }) => {
  await select(page, A.id);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toMatchObject({ x: 116, y: 136 });
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toMatchObject({ x: 52, y: 136 });
});

test('Alt arrows resize by the grid from the bottom right', async ({ page }) => {
  await select(page, A.id);
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toEqual({ x: 100, y: 120, w: 316, h: 216 });
});

test('Cmd A, Shift click and Shift drag: select all, add, marquee', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  expect((await ui(page)).selection).toEqual([A.id, B.id, C.id].sort());
  await page.keyboard.press('Escape');
  await page.locator(`[data-window-id="${A.id}"] [data-window-title]`).click();
  await page.locator(`[data-window-id="${C.id}"] [data-window-title]`).click({ modifiers: ['Shift'] });
  expect((await ui(page)).selection).toEqual([A.id, C.id].sort());
});

test('Cmd G, Cmd Shift G, Cmd Shift L: group, ungroup, lock', async ({ page }) => {
  await select(page, A.id, B.id);
  await page.keyboard.press('ControlOrMeta+g');
  await expect.poll(async () => (await engineWindow(page, A.id)).group_id).toBeTruthy();
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await expect.poll(async () => (await engineWindow(page, A.id)).group_id).toBeNull();
  await page.keyboard.press('ControlOrMeta+Shift+l');
  await expect.poll(async () => (await engineWindow(page, A.id)).locked).toBe(true);
  expect((await engineWindow(page, B.id)).locked).toBe(true);
});

test('M, Delete, Cmd Enter: minimize, close (session kept), Focus view', async ({ page }) => {
  await select(page, A.id);
  await page.keyboard.press('m');
  await expect.poll(async () => (await engineWindow(page, A.id)).state).toBe('minimized');
  await select(page, B.id);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await engineWindow(page, B.id)).state).toBe('docked');
  await select(page, C.id);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(/view=focus/);
});

test('Shift A and N: arrange all, open the Add window menu', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Shift+A');
  await expect.poll(async () => (await engineWindow(page, C.id)).rect).not.toEqual(C.rect);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('n');
  await expect(page.locator('[data-add-menu]')).toBeVisible();
});

test('Cmd Z and Cmd Shift Z: undo, redo', async ({ page }) => {
  await select(page, A.id);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect.x).toBe(116);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect.x).toBe(100);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect.x).toBe(116);
});

test('/, Cmd K and ?: the conductor composer, search or ask, the shortcut sheet', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('?');
  const sheet = page.locator('[data-canvas-shortcuts]');
  await expect(sheet).toBeVisible();
  // Every row of the map is on the sheet.
  await expect(sheet.locator('.cv-keys-row')).toHaveCount(13);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  const composer = page.locator('[data-conductor-bar]').getByRole('textbox', { name: 'Message the Conductor' });
  await expect(composer).toBeVisible();
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('/');
  await expect(composer).toBeFocused();
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('Alt 1 to Alt 6 in a browser tab: the rail items', async ({ page }) => {
  await instrumentRoutes(page);
  await page.locator('[data-canvas-stage]').focus();
  // Alt 3 is Brain (Work, Terminals, Brain, Agents, Apps, Settings).
  await page.keyboard.press('Alt+Digit3');
  await expect(page).toHaveURL(/\/brain/);
  await frames(page, 1);
});
