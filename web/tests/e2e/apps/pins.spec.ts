import { expect, test, waitForScreen } from '../fixtures';

// P-10 (P-apps.md §3): pin and unpin, at most 6, kept across a reload (the
// pins are the member's, on the server). The rail's half (pins listed under
// Apps in order) is C's work-rail.spec.ts › pins listed in order (C-64).

test('pin Studio, reload, and it is still pinned; unpin removes it', async ({ page, api }) => {
  await page.goto('/apps');
  await waitForScreen(page);
  const pin = page.locator('[data-app-row="studio"] [data-row-pin]');
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await pin.click();
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => api.calls.filter((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/fos/apps/pins').length).toBe(1);
  expect(api.calls.find((c) => c.method === 'PUT')!.body).toEqual({ pins: ['studio'] });
  await page.reload();
  await waitForScreen(page);
  await expect(page.locator('[data-app-row="studio"] [data-row-pin]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-app-row="studio"] [data-row-pin]').click();
  await expect(page.locator('[data-app-row="studio"] [data-row-pin]')).toHaveAttribute('aria-pressed', 'false');
});

test('a 7th pin is refused and says why', async ({ page }) => {
  await page.goto('/apps');
  await waitForScreen(page);
  for (const id of ['home', 'chat', 'studio', 'contentlab', 'funnel', 'agents']) {
    await page.locator(`[data-app-row="${id}"] [data-row-pin]`).click();
    await expect(page.locator(`[data-app-row="${id}"] [data-row-pin]`)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.locator('[data-app-row="skills"] [data-row-pin]').click();
  await expect(page.getByText('At most 6 apps can be pinned')).toBeVisible();
  await expect(page.locator('[data-app-row="skills"] [data-row-pin]')).toHaveAttribute('aria-pressed', 'false');
});
