import { expect, test } from './fixtures';
import { withSkills } from './mocks/skills';
import { TREE } from './skills-data';

/** M08-U03: the library list (facets, the unused filter, a row opens the page), and the smoke of every /skills route. */
test.describe('the Skills list', () => {
  test.use({ apiOptions: withSkills(TREE) });

  test('facets, Unused only and a row that opens the skill page', async ({ page }) => {
    await page.goto('/skills?view=list');
    const list = page.getByTestId('skills-list');
    await expect(list.locator('tbody tr')).toHaveCount(4);
    // The group facet.
    await list.getByRole('button', { name: 'Group' }).click();
    await page.getByRole('option', { name: 'Sales / Calls' }).click();
    await page.keyboard.press('Escape');
    await expect(list.locator('tbody tr')).toHaveCount(1);
    await expect(list.locator('tbody tr').first()).toContainText('pitch');
    await list.getByRole('button', { name: 'Reset' }).click();
    // The status facet.
    await list.getByRole('button', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Draft' }).click();
    await page.keyboard.press('Escape');
    await expect(list.locator('tbody tr')).toHaveCount(1);
    await expect(list.locator('tbody tr').first()).toContainText('lonely');
    await list.getByRole('button', { name: 'Reset' }).click();
    // Unused only: research and lonely.
    await page.getByTestId('skills-unused-only').click();
    await expect(list.locator('tbody tr')).toHaveCount(2);
    await page.getByTestId('skills-unused-only').click();
    await list.locator('tbody tr').filter({ hasText: 'invoice' }).click();
    await expect(page).toHaveURL(/\/skills\/invoice$/);
    await expect(page.getByTestId('skill-title')).toHaveText('invoice');
  });

  test('the view switch moves between the tree and the list', async ({ page }) => {
    await page.goto('/skills');
    await expect(page.getByTestId('skills-stage')).toBeVisible();
    await page.getByTestId('skills-view-list').click();
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByTestId('skills-list')).toBeVisible();
    await page.getByTestId('skills-view-tree').click();
    await expect(page.getByTestId('skills-stage')).toBeVisible();
  });
});

test.describe('smoke on a fresh install', () => {
  for (const path of ['/skills', '/skills?view=list', '/skills/new', '/skills/import']) {
    test(`${path} renders`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main [data-slot="page"][data-module="skills"]').first()).toBeVisible();
    });
  }
});
