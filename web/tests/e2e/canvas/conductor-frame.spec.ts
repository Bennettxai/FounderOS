import { expect, test } from '../fixtures';
import { withAgents } from '../mocks/agents';
import { addMenu, openWork } from './helpers';

/**
 * C-66 (C §3.1): the conductor bar's frame. Bottom centre of the stage,
 * clamp(480px, 50vw, 760px) wide, the Add window button to its right, `/`
 * focuses the composer from anywhere on Work that isn't typing, and the
 * stage keeps a 96 px safe area under it: Fit and new windows never land
 * there. A fills the bar (A-01's conductor-bar.spec.ts).
 */

test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withAgents({ agents: [] }, { fakes: ['llm'] }) });

test('bottom centre, clamped width, Add window to its right', async ({ page }) => {
  await openWork(page);
  const stage = (await page.locator('[data-canvas-stage]').boundingBox())!;
  const bar = (await page.locator('[data-conductor-bar]').boundingBox())!;
  const want = Math.min(760, Math.max(480, 1600 / 2));
  expect(Math.abs(bar.width - want)).toBeLessThanOrEqual(1);
  expect(stage.y + stage.height - (bar.y + bar.height)).toBeGreaterThanOrEqual(0);
  expect(stage.y + stage.height - (bar.y + bar.height)).toBeLessThanOrEqual(32);
  const add = (await page.locator('[data-conductor-frame] [data-add-window]').boundingBox())!;
  expect(add.x).toBeGreaterThanOrEqual(bar.x + bar.width);
  // Centred in the stage, give or take the Needs you pill and the Add button around it.
  const frame = (await page.locator('[data-conductor-frame]').boundingBox())!;
  expect(Math.abs(frame.x + frame.width / 2 - (stage.x + stage.width / 2))).toBeLessThanOrEqual(2);
});

test('/ focuses the composer, but not while typing', async ({ page }) => {
  await openWork(page);
  const box = page.locator('[data-conductor-bar]').getByRole('textbox', { name: 'Message the Conductor' });
  await page.locator('[data-canvas-stage]').click({ position: { x: 300, y: 200 } });
  await page.keyboard.press('/');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
  // In the Add menu's address bar, / is a character.
  const menu = await addMenu(page, 'Browser');
  const address = menu.getByRole('textbox', { name: 'Web address' });
  await address.fill('example.test');
  await address.press('/');
  await expect(address).toHaveValue('example.test/');
});

test('the safe area: new windows and Fit keep clear of the bar', async ({ page }) => {
  await openWork(page);
  for (let i = 0; i < 5; i++) {
    const menu = await addMenu(page, 'Widgets');
    await menu.locator('[data-add-kind="notes"]').click();
    await expect(page.locator('[data-window]')).toHaveCount(i + 1);
  }
  const stage = (await page.locator('[data-canvas-stage]').boundingBox())!;
  const safeTop = stage.y + stage.height - 96;
  const clear = async () => (await page.locator('[data-window]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom))).every((b) => b <= safeTop + 1);
  await expect.poll(clear).toBe(true);
  // Fit all (Shift 0) frames every window above the safe area too.
  await page.locator('[data-canvas-stage]').click({ position: { x: 20, y: 20 } });
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(clear).toBe(true);
});
