import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';
import { team } from './agents-fixtures';

/**
 * M05-U05, the /agents roster (§3.4): stat tiles (absent, not 0, when a
 * source can't say), cards grouped by department then Support, department
 * and status chips in the URL, search, people seated per department, and the
 * empty fresh-install state with only the built-in agents.
 */
test.describe('a workspace with a team', () => {
  test.use({ apiOptions: team() });

  test('stat tiles, groups, filters and search', async ({ page }) => {
    await page.goto('/agents');
    await waitForScreen(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
    const stats = page.getByTestId('agent-stats');
    await expect(stats).toContainText('Total');
    await expect(stats).toContainText('6');
    // runs_7d is null in the mock: the tile is absent, never 0.
    const runs = stats.locator('[data-slot="stat"]').filter({ hasText: 'Runs 7d' });
    await expect(runs).not.toContainText('0');
    const groups = page.getByTestId('roster-group');
    await expect(groups).toHaveCount(3);
    await expect(groups.nth(0)).toHaveAttribute('data-group', 'Growth');
    await expect(groups.nth(1)).toHaveAttribute('data-group', 'Ops');
    await expect(groups.nth(2)).toHaveAttribute('data-group', 'Support');
    await expect(groups.nth(2).getByTestId('agent-card')).toHaveCount(2); // the Conductor and Ed
    await page.getByTestId('dept-chip').filter({ hasText: 'Ops' }).click();
    await expect(page).toHaveURL(/dept=ops/);
    await expect(page.getByTestId('agent-card')).toHaveCount(1);
    await page.getByTestId('dept-chip').filter({ hasText: 'Ops' }).click();
    await expect(page).not.toHaveURL(/dept=/);
    await page.getByTestId('status-chip').filter({ hasText: 'Paused' }).click();
    await expect(page).toHaveURL(/status=paused/);
    await expect(page.getByTestId('agent-card')).toHaveCount(1);
    await expect(page.getByTestId('agent-card')).toHaveAttribute('data-agent', 'agent-ed');
    await page.getByTestId('status-chip').filter({ hasText: 'Paused' }).click();
    await page.getByRole('searchbox', { name: 'Search agents' }).fill('copy');
    await expect(page.getByTestId('agent-card')).toHaveCount(1);
    await expect(page.getByTestId('agent-card')).toContainText('Bo');
  });

  test('a card opens the agent sheet, and the tab lives in the URL', async ({ page }) => {
    await page.goto('/agents');
    await page.getByTestId('agent-card').filter({ hasText: 'Ada' }).click();
    await expect(page).toHaveURL(/agent=agent-ada/);
    await expect(page.getByTestId('agent-sheet')).toBeVisible();
    await page.getByRole('tab', { name: 'Run feed' }).click();
    await expect(page).toHaveURL(/sheet_tab=runs/);
    await page.getByTestId('agent-sheet').getByRole('button', { name: 'Close the agent sheet' }).click();
    await expect(page).not.toHaveURL(/agent=/);
  });

  test('people are seated in a department and removed', async ({ page, api }) => {
    await page.goto('/agents');
    const growth = page.getByTestId('roster-group').filter({ hasText: 'Growth' });
    await growth.getByRole('combobox', { name: 'Seat a person' }).click();
    await page.getByRole('option', { name: 'Ada Founder' }).click();
    await expect(growth.getByTestId('people')).toContainText('Ada Founder');
    expect(api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/agents/people')).toBe(true);
    await growth.getByRole('button', { name: /^Remove Ada Founder/ }).click();
    await expect(growth.getByTestId('people')).toContainText('nobody seated');
  });

  test('Add agent opens the form', async ({ page }) => {
    await page.goto('/agents');
    await page.getByTestId('add-agent').click();
    await expect(page.getByTestId('agent-form')).toBeVisible();
    await expect(page.getByTestId('agent-form-save')).toBeDisabled();
  });
});

test.describe('a fresh install', () => {
  test.use({ apiOptions: withAgents({}, { fakes: ['llm'] }) });

  test('shows the empty state with the built-in agents in Support', async ({ page }) => {
    await page.goto('/agents');
    await waitForScreen(page);
    await expect(page.getByTestId('roster-empty')).toContainText('No agents yet. Add your first agent.');
    const support = page.getByTestId('roster-group');
    await expect(support).toHaveCount(1);
    await expect(support).toHaveAttribute('data-group', 'Support');
    await expect(support.getByTestId('agent-card')).toContainText('Conductor');
    await page.getByRole('tab', { name: 'Review' }).click();
    await expect(page.getByTestId('review-empty')).toContainText('Nothing to review.');
  });
});
