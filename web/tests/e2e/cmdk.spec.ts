import { expect, test, waitForScreen } from './fixtures';
import { withBrain } from './mocks/brain';
import { mockComputer, withCompute } from './mocks/compute';
import { withW13 } from './mocks/w13';

/**
 * M07-U09: global search, Cmd K (spec/modules/M07-brain.md §3.6, SPEC R8):
 * the palette opens from every page, its Brain group loads asynchronously,
 * "Ask the brain" lands on /brain/ask?q=, Enter on a hit opens the preview,
 * Recent remembers what was opened, and Escape gives focus back. On the
 * library's command-palette block (P10 sweep).
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.describe('live brain', () => {
  test.use({ apiOptions: withBrain({ searchDelayMs: 400 }, { connections: 'live' }) });

  for (const path of ['/', '/brain/files', '/compute']) {
    test(`opens with Cmd K on ${path}`, async ({ page }) => {
      await page.goto(path);
      await waitForScreen(page);
      await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
      const dialog = page.getByRole('dialog', { name: 'Command palette' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('group', { name: 'Navigation' })).toContainText('Brain');
      await expect(dialog.getByRole('group', { name: 'Actions' })).toContainText('Upload to brain');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
  }

  test('the Brain group loads async, and Enter on a hit opens the preview', async ({ page }) => {
    await page.goto('/');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await page.keyboard.type('growth');
    const group = dialog.getByRole('group', { name: 'Brain' });
    // The search is announced while it runs (the block's live status; its group shows once rows land).
    await expect(dialog.getByRole('status').filter({ hasText: 'Searching' })).toHaveCount(1);
    const hits = group.getByRole('option').filter({ hasNotText: 'Ask the brain' });
    await expect(hits.first()).toBeVisible();
    expect(await hits.count()).toBeLessThanOrEqual(6);
    // The last row asks the brain.
    await expect(group.getByRole('option').last()).toHaveText('Ask the brain: growth');
    // The first hit is the active row; Enter opens its preview.
    await expect(hits.first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('brain-preview')).toBeVisible();
    await expect(page.getByTestId('brain-preview-content')).toContainText('growth retainer');
  });

  test('"Ask the brain" lands on /brain/ask?q= and asks', async ({ page }) => {
    await page.goto('/compute');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await page.keyboard.type('onboarding');
    await dialog.getByRole('option', { name: 'Ask the brain: onboarding' }).click();
    await expect(page).toHaveURL(/\/brain\/ask\?q=onboarding$/);
    await expect(page.getByTestId('brain-answer')).toHaveAttribute('data-status', 'done');
  });

  test('Escape gives focus back to where it was', async ({ page }) => {
    // Not /work: there the conductor bar replaces the chat dock and its toggle (2.2 CR80).
    await page.goto('/usage');
    await waitForScreen(page);
    const toggle = page.getByTestId('chat-dock-toggle');
    await toggle.focus();
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  test('Recent remembers what was opened, per user', async ({ page }) => {
    await page.goto('/');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await page.keyboard.type('compute');
    await dialog.getByRole('option', { name: 'Compute' }).first().click();
    await expect(page).toHaveURL(/\/compute$/);
    // The closing palette hands focus back first; open it again once it has gone.
    await expect(dialog).toBeHidden();
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    await expect(dialog.getByRole('group', { name: 'Recent' })).toContainText('Compute');
    expect(await page.evaluate(() => localStorage.getItem('fos-recent:user-e2e'))).toContain('/compute');
  });
});

test.describe('brain not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }) });
  test('the Brain group is one row with the state, and it leads to Set up', async ({ page, api }) => {
    await page.goto('/');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await page.keyboard.type('pricing');
    const group = dialog.getByRole('group', { name: 'Brain' });
    const setup = group.getByRole('option', { name: /^The brain is not set up/ });
    await expect(setup).toBeVisible();
    await expect(group.getByRole('option')).toHaveCount(1);
    expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/brain/search')).toBe(false);
    await setup.click();
    await expect(page).toHaveURL(/\/connections#optimalengine$/);
  });
});

test.describe('brain down', () => {
  test.use({ apiOptions: withBrain({ state: 'down' }, { connections: 'live' }) });
  test('the Brain group says why, and searches nothing', async ({ page, api }) => {
    await page.goto('/');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    // The palette takes focus when it opens; type once it has it.
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    await page.keyboard.type('pricing');
    const group = page.getByRole('dialog', { name: 'Command palette' }).getByRole('group', { name: 'Brain' });
    const row = group.getByRole('option', { name: /^The brain is down/ });
    await expect(row).toContainText('connection refused');
    await expect(row).toHaveAttribute('aria-disabled', 'true');
    await expect(group.getByRole('option')).toHaveCount(1);
    expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/brain/search')).toBe(false);
  });
});

// W13-36: the Desktop, Canopy and IDE entries (W13 §4.5).
test.describe('W13 entries', () => {
  const box = mockComputer({ id: 'sb1', name: 'Render box', kind: 'miosa_sandbox', status: 'running' });
  const off = mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped' });

  test.describe('in the app, the operator', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' } }, withCompute({ source: 'fake', computers: [box, off] })) });
    test('desktop, canopy and ide entries', async ({ page }) => {
      await page.goto('/');
      await waitForScreen(page);
      await page.keyboard.press(`${MOD}+k`);
      const actions = page.getByRole('dialog', { name: 'Command palette' }).getByRole('group', { name: 'Actions' });
      for (const name of ['Open Desktop', 'Open Desktop: Terminal', 'Open Canopy', 'This Mac: Terminal', 'Terminal on Render box', 'Edit files on Render box']) {
        await expect(actions.getByRole('option', { name, exact: true }), name).toBeVisible();
      }
      // A computer that isn't running has no IDE entry.
      await expect(actions.getByRole('option', { name: 'Terminal on Edit desk' })).toHaveCount(0);
      await actions.getByRole('option', { name: 'Edit files on Render box', exact: true }).click();
      await expect(page).toHaveURL(/\/compute\/sb1\?tab=editor$/);
      await expect(page.getByTestId('editor')).toBeVisible();
    });
  });

  test.describe('in a browser', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [box] }) });
    test('operator entries absent in a browser', async ({ page }) => {
      await page.goto('/');
      await waitForScreen(page);
      await page.keyboard.press(`${MOD}+k`);
      const actions = page.getByRole('dialog', { name: 'Command palette' }).getByRole('group', { name: 'Actions' });
      await expect(actions.getByRole('option', { name: 'Open Desktop', exact: true })).toBeVisible();
      await expect(actions.getByRole('option', { name: 'Open Canopy', exact: true })).toBeVisible();
      await expect(actions.getByRole('option', { name: 'Terminal on Render box', exact: true })).toBeVisible();
      await expect(actions.getByRole('option', { name: 'Open Desktop: Terminal' })).toHaveCount(0);
      await expect(actions.getByRole('option', { name: 'This Mac: Terminal' })).toHaveCount(0);
    });
  });
});
