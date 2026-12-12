import { expect, test } from './fixtures';

// M10-U02: the sheet (spec/modules/M10-connections.md §3.2).

test.describe('workspace keys', () => {
  test.use({ apiOptions: { connections: 'not_set_up', connectionsOptions: { fakes: ['zernio'] } } });
  // The remove round trip's first answer is a 412 (the browser logs it).
  test.use({ expectedHttpErrors: ['/api/v1/fos/connections/zernio/secrets/ZERNIO_API_KEY'] });

  test('save a key: Key saved, then the check flips it; the value never comes back', async ({ page, api }) => {
    const key = 'attio_secret_value_0123456789';
    await page.goto('/connections#attio');
    const sheet = page.getByTestId('connection-sheet');
    await expect(sheet).toHaveAttribute('data-slug', 'attio');
    await expect(sheet).toContainText('Not set up');
    const input = sheet.getByLabel('API key');
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveAttribute('placeholder', 'Not saved');
    await input.fill(key);
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveAttribute('data-state', 'key_saved');
    await expect(input).toHaveValue('');
    await expect(input).toHaveAttribute('placeholder', 'Saved, ends 6789');
    await expect(page.getByTestId('sheet-source')).toHaveText('Workspace key');
    // The queued check lands and the event-free refetch shows it.
    await expect(sheet).toHaveAttribute('data-state', 'live', { timeout: 5000 });
    await expect(page.getByTestId('last-check')).toContainText('Checked');
    // Nowhere in the DOM.
    expect(await page.content()).not.toContain(key);
    const put = api.calls.find((c) => c.method === 'PUT' && c.url.pathname.endsWith('/connections/attio/secrets'));
    expect(put?.body).toEqual({ values: { ATTIO_API_KEY: key } });
  });

  test('a short key keeps no ending', async ({ page }) => {
    await page.goto('/connections#apify');
    const sheet = page.getByTestId('connection-sheet');
    await sheet.getByLabel('API token').fill('short-key');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet.getByLabel('API token')).toHaveAttribute('placeholder', 'Saved');
  });

  test('remove asks through the 412 and shows the loss sentence', async ({ page, api }) => {
    await page.goto('/connections#zernio');
    const sheet = page.getByTestId('connection-sheet');
    await sheet.getByLabel('API key').fill('zernio_key_000000000001');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveAttribute('data-state', 'key_saved');
    await expect(sheet.getByText('Fake', { exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('loss-sentence')).toContainText('Studio stops posting through Zernio.');
    await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
    await expect(sheet).toHaveAttribute('data-state', 'not_set_up');
    const deletes = api.calls.filter((c) => c.method === 'DELETE' && c.url.pathname.endsWith('/zernio/secrets/ZERNIO_API_KEY'));
    expect(deletes.map((d) => d.body)).toEqual([{}, { confirm: true }]);
  });
});

test.describe('checks and scopes', () => {
  test.use({ apiOptions: { connectionsOptions: { states: { stripe: 'key_saved', optimalengine: 'live', gmail: 'not_set_up' }, afterCheck: 'error' } } });

  test('Test runs the check and shows the real error', async ({ page }) => {
    await page.goto('/connections#stripe');
    const sheet = page.getByTestId('connection-sheet');
    await expect(sheet).toHaveAttribute('data-state', 'key_saved');
    await sheet.getByRole('button', { name: 'Test' }).click();
    await expect(sheet).toHaveAttribute('data-state', 'error');
    await expect(page.getByTestId('last-check')).toContainText('The provider refused the key (HTTP 401).');
  });

  test('install scope shows the env names and no form', async ({ page }) => {
    await page.goto('/connections');
    await page.locator('[id="optimalengine"]').getByRole('button', { name: 'Test' }).click();
    const scope = page.getByTestId('install-scope');
    await expect(scope).toContainText('OPTIMAL_ENGINE_URL');
    await expect(scope).toContainText('OPTIMAL_BOOTSTRAP_KEY');
    await expect(scope).toContainText("Set these in the install's .env and restart. See docs/founderos/SETUP.md, Connections.");
    await expect(page.getByTestId('connection-sheet').locator('input')).toHaveCount(0);
  });

  test('a catalogue-only entry has nothing to connect', async ({ page }) => {
    await page.goto('/connections#canva');
    const sheet = page.getByTestId('connection-sheet');
    await expect(sheet).toContainText('No connector in FounderOS yet, so there is nothing to connect.');
    await expect(sheet.getByRole('button')).toHaveCount(0);
  });

  test('OAuth: Connect asks for the consent URL with the return path', async ({ page, api }) => {
    await page.addInitScript(() => {
      (window as unknown as { __opened: string[] }).__opened = [];
      window.open = (u?: string | URL) => {
        (window as unknown as { __opened: string[] }).__opened.push(String(u));
        return null;
      };
    });
    await page.goto('/connections?return=/studio#gmail');
    const sheet = page.getByTestId('connection-sheet');
    await expect(page.getByTestId('connected-members')).toHaveText('0 members connected');
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened.length)).toBe(1);
    const start = api.calls.find((c) => c.url.pathname.endsWith('/connections/gmail/oauth/start'));
    expect(start?.body).toEqual({ return_to: '/studio' });
  });
});
