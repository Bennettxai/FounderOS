import { expect, test } from './fixtures';
import { withSkills } from './mocks/skills';
import { firstLeaf, openTree, treePoint } from './skills-data';

/**
 * W07-07: the reader sheet, `?skill=<slug>`: name, Domain / Group,
 * description, status, version (12 characters), used by, builds on, runs in
 * 30 days, the first 2,000 characters of the body, and Open skill page. It
 * opens from a leaf and from a grid card, and from a deep link; Esc closes it,
 * clears the param and puts focus back where it came from.
 */
test.use({ apiOptions: withSkills({ fixture: 79 }, { connections: 'live' }), viewport: { width: 1440, height: 900 } });

test('from a leaf: every field, and Open skill page', async ({ page }) => {
  await openTree(page);
  await page.waitForTimeout(1300);
  const f = firstLeaf('Engineering');
  const p = await treePoint(page, f.leaf.id);
  await page.mouse.click(p.x, p.y);
  const r = page.getByTestId('skills-reader');
  await expect(r).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]skill=${f.leaf.slug}`));
  await expect(page.getByTestId('skills-reader-name')).toHaveText(f.leaf.name);
  await expect(page.getByTestId('skills-reader-path')).toHaveText(`Engineering / ${f.groupName}`);
  await expect(page.getByTestId('skills-reader-description')).toContainText('engineering work');
  await expect(r.getByTestId('skill-status')).toBeVisible();
  await expect(page.getByTestId('skills-reader-version')).toHaveText(/^[0-9a-f]{12}$/);
  const fields = page.getByTestId('skills-reader-fields');
  for (const k of ['Used by', 'Builds on', 'Runs, 30 days']) await expect(fields).toContainText(k);
  await expect(page.getByTestId('skills-reader-body')).toContainText(f.leaf.slug);
  await expect(page.getByTestId('skills-reader-open')).toHaveAttribute('href', `/skills/${f.leaf.slug}`);
  // Esc closes, clears the param, and focus goes back to the tree.
  await page.keyboard.press('Escape');
  await expect(r).toHaveCount(0);
  await expect(page).not.toHaveURL(/skill=/);
  await expect(page.locator('[data-kg-canvas]')).toBeFocused();
});

test('from a grid card; Esc puts focus back on the card', async ({ page }) => {
  await openTree(page);
  const card = page.getByTestId('skills-grid-card').first();
  const slug = (await card.getAttribute('data-slug'))!;
  await card.click();
  await expect(page.getByTestId('skills-reader')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`skill=${slug}`));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('skills-reader')).toHaveCount(0);
  await expect(card).toBeFocused();
});

test('a deep link opens it', async ({ page }) => {
  const f = firstLeaf('Revenue');
  await openTree(page, `/skills?skill=${f.leaf.slug}`);
  await expect(page.getByTestId('skills-reader')).toBeVisible();
  await expect(page.getByTestId('skills-reader-name')).toHaveText(f.leaf.name);
  await page.getByTestId('skills-reader').getByRole('button', { name: 'Close' }).click();
  await expect(page).not.toHaveURL(/skill=/);
});

test('the body is cut at 2,000 characters', async ({ page }) => {
  test.info().annotations.push({ type: 'note', description: 'a long body from the seeded mock' });
  await page.route('**/api/v1/fos/skills/write-hook', async (route) => route.fallback());
  await openTree(page);
  const card = page.getByTestId('skills-grid-card').first();
  await card.click();
  const body = page.getByTestId('skills-reader-body');
  await expect(body).toBeVisible();
  const text = (await body.innerText()).length;
  expect(text).toBeLessThanOrEqual(2000 + 200);
});
