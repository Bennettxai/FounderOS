import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/** M01-U07: Latest outputs (§3.2). Thumbnails are signed URLs; expiry refetches; a storage error keeps the row. */
test.describe('Latest outputs', () => {
  test('rows newest first, each thumbnail a signed media URL', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const card = page.locator('[data-section="outputs"]');
    const rows = card.locator('[data-row]');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Tour video v3');
    await expect(rows.nth(0)).toContainText('Studio');
    await expect(rows.nth(1)).toContainText('Agents');
    const img = rows.nth(0).locator('img');
    await expect(img).toHaveAttribute('src', /\/api\/v1\/fos\/media\/tok-e1-3\?sig=abc&exp=900$/);
    await expect(rows.nth(0)).toHaveAttribute('href', '/studio/videos/e1');
    // a deliverable has no thumbnail and still shows
    await expect(rows.nth(1).locator('[data-thumb="none"]')).toBeVisible();
  });

  test('when the first signed URL expires, outputs refetch (and only outputs)', async ({ page }) => {
    const m = richHome();
    m.sections.outputs!.data!.thumbs_expire_at = new Date(Date.now() + 31_000).toISOString();
    await routeHome(page, m);
    await page.goto('/home');
    await expect(page.locator('[data-section="outputs"] [data-row]')).toHaveCount(3);
    m.sections.outputs!.data!.rows[0]!.thumb_url = m.sections.outputs!.data!.rows[0]!.thumb_url!.replace('sig=abc', 'sig=fresh');
    await expect(page.locator('[data-section="outputs"] [data-row]').first().locator('img')).toHaveAttribute('src', /sig=fresh/, { timeout: 8000 });
    expect(m.gets.some((q) => q.get('sections') === 'outputs')).toBe(true);
  });

  test.describe('storage', () => {
    test.use({ expectedHttpErrors: ['/api/v1/fos/media/tok-broken'] });
    test('a storage error drops the thumbnail, never the row', async ({ page }) => {
      const m = richHome();
      m.sections.outputs!.data!.rows[0]!.thumb_url = 'http://127.0.0.1:8801/api/v1/fos/media/tok-broken?sig=x';
      await routeHome(page, m);
      await page.goto('/home');
      const row = page.locator('[data-section="outputs"] [data-row]').first();
      await expect(row).toContainText('Tour video v3');
      await expect(row.locator('[data-thumb="none"]')).toBeVisible();
      await expect(row.locator('img')).toHaveCount(0);
    });
  });

  test('nothing yet offers Start an edit', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const card = page.locator('[data-section="outputs"]');
    await expect(card).toContainText('No renders or deliverables yet.');
    await expect(card.getByRole('button', { name: 'Start an edit' })).toHaveAttribute('href', '/studio');
  });
});
