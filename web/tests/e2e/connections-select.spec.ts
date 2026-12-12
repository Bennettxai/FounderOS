import { expect, test } from './fixtures';

// W03-08 (research 05 §1.8): the category select's trigger showed its raw value,
// `__all`, because SelectValue had no labels. It reads the item's label now.

test('the category select shows "Every category", then the chosen category', async ({ page }) => {
  await page.goto('/connections');
  const trigger = page.getByRole('combobox', { name: 'Category' });
  await expect(trigger).toHaveText('Every category');
  await trigger.click();
  await page.getByRole('option', { name: 'Finance' }).click();
  await expect(trigger).toHaveText('Finance');
  await expect(page).toHaveURL(/category=Finance/);
  await expect(trigger).not.toContainText('__');
});

test('a category in the address shows its name on load', async ({ page }) => {
  await page.goto('/connections?category=Marketing');
  await expect(page.getByRole('combobox', { name: 'Category' })).toHaveText('Marketing');
});

test('no select trigger on the page shows a raw `__` value', async ({ page }) => {
  await page.goto('/connections');
  await expect(page.getByRole('combobox', { name: 'Category' })).toBeVisible();
  for (const t of await page.locator('[role=combobox]').all()) await expect(t).not.toContainText('__');
});
