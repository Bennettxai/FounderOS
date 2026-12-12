import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/**
 * M05-U07, the work tabs (§3.4): Review (reject needs a reason), Tasks,
 * Schedules (the cron preview shows 3 times; paused when the job worker
 * isn't running), Activity, the broadcast dialog, and a dispatch's one
 * receipt in the chat.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.describe('with work to review', () => {
  test.use({ apiOptions: team({ deliverables: [{ agent_id: 'agent-bo', title: 'Launch email', summary: 'Three drafts are ready.' }, { agent_id: 'agent-cy', title: 'Market scan', summary: 'Ten competitors found.' }] }) });

  test('Review: reject needs a reason; approve clears the card', async ({ page }) => {
    await page.goto('/agents?tab=review');
    await expect(page.getByTestId('tab-review')).toContainText('Review (2)');
    const cards = page.getByTestId('deliverable');
    await expect(cards).toHaveCount(2);
    await cards.filter({ hasText: 'Launch email' }).getByRole('button', { name: 'Reject' }).click();
    const dialog = page.getByTestId('reject-deliverable');
    await expect(dialog.getByTestId('reject-submit')).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Why are you rejecting it?' }).fill('Too long');
    await expect(dialog.getByTestId('reject-submit')).toBeEnabled();
    await dialog.getByTestId('reject-submit').click();
    await expect(cards).toHaveCount(1);
    await cards.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('review-empty')).toBeVisible();
    // Decisions land in Activity.
    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(page.getByTestId('activity-item').filter({ hasText: 'Approved: Market scan' })).toBeVisible();
    await expect(page.getByTestId('activity-item').filter({ hasText: 'Rejected: Launch email' })).toBeVisible();
  });
});

test.describe('tasks, schedules and broadcast', () => {
  test.use({ apiOptions: team() });

  test('Tasks: add an agent task and run it now', async ({ page }) => {
    await page.goto('/agents?tab=tasks');
    await page.getByTestId('add-task').click();
    const form = page.getByTestId('task-form');
    await form.getByRole('textbox', { name: 'Title' }).fill('Write the FAQ');
    await form.getByTestId('task-owner').click();
    await page.getByRole('option', { name: 'Bo' }).click();
    await form.getByTestId('task-form-save').click();
    const row = page.getByRole('row').filter({ hasText: 'Write the FAQ' });
    await expect(row).toContainText('Bo');
    await row.getByTestId('task-run').click();
    await expect(row).toContainText('done');
  });

  test('Schedules: the cron preview shows the reading and three times', async ({ page }) => {
    await page.goto('/agents?tab=schedules');
    await page.getByTestId('add-schedule').click();
    const form = page.getByTestId('schedule-form');
    await form.getByTestId('schedule-agent').click();
    await page.getByRole('option', { name: 'Ada' }).click();
    await form.getByRole('textbox', { name: 'Prompt' }).fill('Plan the week');
    await expect(form.getByTestId('cron-text')).toHaveText('Every weekday at 09:00 (UTC)');
    await expect(form.getByTestId('cron-next')).toHaveCount(3);
    await form.getByRole('textbox', { name: 'Cron' }).fill('every day');
    await expect(form.getByTestId('cron-preview')).toContainText('5 cron fields');
    await expect(form.getByTestId('schedule-form-save')).toBeDisabled();
    await form.getByRole('textbox', { name: 'Cron' }).fill('0 9 * * 1');
    await expect(form.getByTestId('cron-text')).toHaveText('Every Monday at 09:00 (UTC)');
    await form.getByTestId('schedule-form-save').click();
    await expect(page.getByTestId('schedule-cron-text')).toHaveText('Every Monday at 09:00 (UTC)');
  });

  test('Broadcast sends to every active agent, and the replies land in the team thread', async ({ page }) => {
    await page.goto('/agents');
    await page.getByTestId('broadcast-open').click();
    const dialog = page.getByTestId('broadcast-dialog');
    await expect(dialog).toContainText('Goes to 4 active agents');
    await expect(dialog.getByTestId('broadcast-send')).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Message' }).fill('What did you ship?');
    await dialog.getByTestId('broadcast-send').click();
    await expect(dialog).toBeHidden();
    await page.goto('/chat');
    await expect(page.locator('[data-role="assistant"][data-status="done"]').filter({ hasText: 'Broadcast reply from Ada' })).toBeVisible();
  });

  test('/dispatch shows exactly one receipt', async ({ page }) => {
    await page.goto('/chat');
    const box = page.getByRole('textbox', { name: 'Message Team' });
    await box.fill('/dispatch @bo Write the pricing page');
    await box.press('Enter');
    const receipts = page.getByTestId('receipt');
    await expect(receipts).toHaveCount(1);
    await expect(receipts).toContainText('Sent to Bo as a task');
    await expect(receipts.getByRole('link', { name: 'Open' })).toHaveAttribute('href', /agent=agent-bo/);
    await page.waitForTimeout(400);
    await expect(receipts).toHaveCount(1);
  });

  void MOD;
});

test.describe('the job worker is not running', () => {
  test.use({ apiOptions: team({ scheduler: 'paused' }) });

  test('Schedules say they are paused once one is enabled', async ({ page }) => {
    await page.goto('/agents?tab=schedules');
    await expect(page.getByTestId('schedules-paused')).toHaveCount(0);
    await page.getByTestId('add-schedule').click();
    const form = page.getByTestId('schedule-form');
    await form.getByTestId('schedule-agent').click();
    await page.getByRole('option', { name: 'Ada' }).click();
    await form.getByRole('textbox', { name: 'Prompt' }).fill('Plan');
    await expect(form.getByTestId('cron-next')).toHaveCount(3);
    await form.getByTestId('schedule-form-save').click();
    await expect(page.getByTestId('schedules-paused')).toContainText('Schedules are paused: the job worker is not running');
  });
});
