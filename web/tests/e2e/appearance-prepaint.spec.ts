import { expect, test } from './fixtures';

// M12-U05: a choice in Appearance is saved and mirrored in the cookie; with
// the main bundle aborted, the pre-paint script alone puts it on <html>.
test('appearance chosen in Settings is on <html> before the app loads', async ({ page, api }) => {
  await page.goto('/settings/appearance');
  const picker = page.locator('[data-slot="appearance-picker"]');
  await expect(picker).toBeVisible();
  await picker.getByRole('radio', { name: /Black/ }).click();
  await picker.getByRole('radio', { name: /Mint/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'mint');
  await expect.poll(() => api.calls.filter((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/fos/settings/appearance').length).toBeGreaterThan(0);
  const last = api.calls.filter((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/fos/settings/appearance').at(-1);
  expect(last?.body).toMatchObject({ ground: 'black', accent: 'mint' });

  await page.route('**/src/main.tsx', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  const attrs = await page.evaluate(() => ({ ground: document.documentElement.dataset.ground, accent: document.documentElement.dataset.accent }));
  expect(attrs).toEqual({ ground: 'black', accent: 'mint' });
});
