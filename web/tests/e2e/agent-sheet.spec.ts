import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/**
 * M05-U06, the agent sheet (§3.5): 560 px over any page from ?agent=, six
 * tabs, Works with pushes agents onto a stack (Back pops), the auto-approve
 * switch only where it can be on (never for send or destroy), honest
 * Connected to, and the edit form.
 */
test.use({ apiOptions: team() });

test('opens over any page from ?agent= with its six tabs', async ({ page }) => {
  await page.goto('/compute?agent=agent-ada');
  const sheet = page.getByTestId('agent-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('sheet-title')).toHaveText('Ada');
  const box = await sheet.boundingBox();
  expect(Math.round(box!.width)).toBe(560);
  for (const name of ['Chat', 'Work', 'What it does', 'Connected to', 'Works with', 'Run feed']) {
    await expect(sheet.getByRole('tab', { name, exact: true })).toBeVisible();
  }
  // The chat tab is the agent's direct thread.
  await expect(sheet.getByTestId('agent-thread')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/compute$/);
});

test('Works with pushes three levels and Back pops them', async ({ page }) => {
  await page.goto('/agents?agent=agent-ada&sheet_tab=works_with');
  const sheet = page.getByTestId('agent-sheet');
  const title = sheet.getByTestId('sheet-title');
  await expect(title).toHaveText('Ada');
  await expect(sheet.getByTestId('sheet-back')).toHaveCount(0);
  for (const [name, next] of [
    ['Bo', 'Bo'],
    ['Cy', 'Cy'],
    ['Di', 'Di'],
  ] as const) {
    await sheet.getByTestId('works-with-item').filter({ hasText: name }).click();
    await expect(title).toHaveText(next);
  }
  await expect(sheet.locator('[data-depth="4"]')).toBeVisible();
  for (const back of ['Cy', 'Bo', 'Ada']) {
    await sheet.getByTestId('sheet-back').click();
    await expect(title).toHaveText(back);
  }
  await expect(sheet.getByTestId('sheet-back')).toHaveCount(0);
});

test('the auto-approve switch shows for write tools, never for send', async ({ page }) => {
  await page.goto('/agents?agent=agent-ada&sheet_tab=what');
  const tools = page.getByTestId('sheet-tools');
  await expect(tools.locator('[data-tool="agents_demo_write"]').getByTestId('auto-approve')).toBeVisible();
  await expect(tools.locator('[data-tool="agents_demo_send"]')).toBeVisible();
  await expect(tools.locator('[data-tool="agents_demo_send"]').getByTestId('auto-approve')).toHaveCount(0);
  await expect(tools.locator('[data-tool="agents_list"]').getByTestId('auto-approve')).toHaveCount(0);
  await expect(page.getByTestId('sheet-skills-empty')).toBeVisible();
});

test('Connected to is honest: Not set up with a Set up link, never Live', async ({ page }) => {
  await page.goto('/agents?agent=agent-ada&sheet_tab=connected');
  const c = page.getByTestId('sheet-connected');
  const unset = c.locator('[data-tool="agents_demo_unset"]');
  await expect(unset).toHaveAttribute('data-state', 'not_set_up');
  await expect(unset.getByText('Not set up')).toBeVisible();
  await expect(unset.locator('a[href$="/connections#zernio"]')).toBeVisible();
  await expect(c.locator('[data-state="none"]').first()).toContainText('No connection needed');
  await expect(c.getByText('Live', { exact: true })).toHaveCount(0);
});

test('Run now, then the Run feed shows the run with its steps', async ({ page }) => {
  await page.goto('/agents?agent=agent-bo&sheet_tab=work');
  const sheet = page.getByTestId('agent-sheet');
  await sheet.getByRole('button', { name: 'Run now' }).click();
  await page.getByRole('textbox', { name: 'What to do' }).fill('Draft three subject lines');
  await page.getByRole('button', { name: 'Run now' }).last().click();
  await expect(sheet.getByTestId('sheet-runs')).toBeVisible();
  const row = sheet.getByTestId('run-row').first();
  await expect(row).toContainText('stub reply: Draft three subject lines');
  await row.getByRole('button').first().click();
  await expect(row).toContainText('Steps');
});

/**
 * Deterministic under load (P10 flakes): each step waits on the app, never on
 * time. Edit and Pause are enabled only once the members query says the
 * viewer is a manager; the closed form hands focus back on the next frame,
 * and a menu opened before that loses the focus and shuts; Pause is done when
 * its PATCH answers.
 */
test('the edit form opens from the actions menu, and Pause changes the state', async ({ page }) => {
  await page.goto('/agents?agent=agent-cy');
  const sheet = page.getByTestId('agent-sheet');
  await expect(sheet.getByTestId('agent-facts')).toHaveAttribute('data-state', 'active');
  await sheet.getByTestId('agent-actions').click();
  const edit = page.getByRole('menuitem', { name: 'Edit' });
  await expect(edit).toBeEnabled();
  await edit.click();
  await expect(page.getByTestId('agent-form')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Cy');
  await page.getByTestId('agent-form').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('agent-form')).toHaveCount(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await sheet.getByTestId('agent-actions').click();
  const pause = page.getByRole('menuitem', { name: 'Pause' });
  await expect(pause).toBeEnabled();
  const patched = page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/agents/agent-cy'));
  await pause.click();
  expect((await patched).status()).toBe(200);
  await expect(sheet.getByTestId('sheet-status')).toHaveText('Paused');
});
