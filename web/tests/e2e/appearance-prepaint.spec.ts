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

test('wallpaper and sidebar choices persist locally and stay out of synced settings', async ({ page, api }) => {
  await page.goto('/settings/appearance');
  const photo = page.getByRole('img', { name: 'Current wallpaper' });
  const agents = page.getByRole('navigation', { name: 'FounderOS navigation' }).getByText('Agents', { exact: true });
  await expect(agents).toBeVisible();
  await page.getByLabel('Wallpaper file').setInputFiles({
    name: 'sample.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  });
  await expect(photo).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.getByRole('slider', { name: 'Transparency' }).press('End');
  await page.getByRole('slider', { name: 'Light to dark' }).press('Home');
  await page.getByRole('switch', { name: 'Agents' }).click();
  await expect(agents).toHaveCount(0);
  await page.reload();
  await expect(photo).toBeVisible();
  await expect(agents).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-wallpaper', 'on');
  await expect(page.getByRole('slider', { name: 'Transparency' })).toHaveAttribute('aria-valuenow', '50');
  await expect(page.getByRole('slider', { name: 'Light to dark' })).toHaveAttribute('aria-valuenow', '0');
  await page.getByRole('switch', { name: 'Agents' }).click();
  await expect(agents).toBeVisible();
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-wallpaper', 'on');
  expect(api.calls.filter((call) => call.method !== 'GET').some((call) => JSON.stringify(call.body)?.includes('data:image'))).toBe(false);
});
