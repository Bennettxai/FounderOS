import { expect, test } from '../fixtures';
import { activate, addMenu, content, opsCalls, openWork, windowOf } from './helpers';

/**
 * C-44 (C §3.9): the notes window. From the Add window menu (one ops batch),
 * blocks (text, heading, to-do, bullet, code), each saved on its own 500 ms
 * after the last keystroke (last writer wins per block), and a reload shows
 * the same note. The caps are TestNotesBlockCaps.
 */

const blockPuts = (api: { calls: { method: string; url: URL }[] }) => api.calls.filter((c) => c.method === 'PUT' && /\/canvas\/notes\/[^/]+\/blocks\//.test(c.url.pathname));

test('add notes from the menu, write blocks, autosave after 500 ms, kept through a reload', async ({ page, api }) => {
  await openWork(page);
  const menu = await addMenu(page, 'Widgets');
  await menu.locator('[data-add-kind="notes"]').click();
  const notes = windowOf(page, 'notes');
  await expect(notes).toHaveCount(1);
  await expect.poll(() => opsCalls(api).length).toBe(1);
  await expect(page.locator('[data-work-empty]')).toHaveCount(0);
  await activate(notes);
  const c = content(notes);
  await expect(c).toContainText('Empty note. Add a block below.');

  await c.getByRole('toolbar', { name: 'Add a block' }).getByRole('button', { name: 'Heading', exact: true }).click();
  await c.getByRole('toolbar', { name: 'Add a block' }).getByRole('button', { name: 'To-do' }).click();
  await expect.poll(() => blockPuts(api).length).toBe(2); // each new block is written once
  const heading = c.getByRole('textbox', { name: 'Heading', exact: true });
  await heading.pressSequentially('Launch plan', { delay: 20 });
  // Typing saves once, 500 ms after the last key, not per key.
  await page.waitForTimeout(800);
  expect(blockPuts(api).length).toBe(3);
  await c.getByRole('textbox', { name: 'To-do' }).fill('Book the studio');
  await c.getByRole('checkbox', { name: 'Done' }).click();
  await expect.poll(() => blockPuts(api).length).toBeGreaterThanOrEqual(4);
  await page.waitForTimeout(700);

  await page.reload();
  const again = content(windowOf(page, 'notes'));
  await expect(again.getByRole('textbox', { name: 'Heading', exact: true })).toHaveValue('Launch plan');
  await expect(again.getByRole('textbox', { name: 'To-do' })).toHaveValue('Book the studio');
  await expect(again.getByRole('checkbox', { name: 'Done' })).toBeChecked();
});
