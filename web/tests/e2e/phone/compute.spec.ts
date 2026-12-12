import { expect, test } from '../fixtures';
import { mockComputer, withCompute } from '../mocks/compute';
import { forModes, openPhone } from './modes';

// W14-15: Compute status on a phone: the summary row, machine cards, M06's
// 412 confirm as a bottom sheet with the cost statement (live only), and the
// detail's tools say "Open on a larger screen".

const COMPUTE = withCompute({
  source: 'live',
  computers: [
    mockComputer({ id: 'cmp-cloud', name: 'Render box', kind: 'miosa_computer', status: 'stopped' }),
    mockComputer({ id: 'cmp-mac', name: 'the mini', kind: 'own_machine', status: 'running' }),
  ],
});

forModes(() => {
  // The probe's 412 carries the statement (the browser logs the status).
  test.use({ apiOptions: COMPUTE, expectedHttpErrors: ['/api/v1/fos/compute/computers/cmp-cloud/actions/start'] });

  test('start states cost then starts', async ({ page, api }) => {
    await openPhone(page, '/compute');
    await expect(page.getByTestId('compute-summary')).toBeVisible();
    const card = page.locator('[data-testid="compute-card"][data-computer="cmp-cloud"]');
    await expect(card.getByTestId('compute-rate')).not.toBeEmpty();
    await card.getByTestId('compute-start').click();
    const sheet = page.getByTestId('compute-confirm');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('compute-confirm-line').first()).not.toBeEmpty();
    await sheet.getByTestId('compute-confirm-go').click();
    await expect(sheet).toBeHidden();
    await expect
      .poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/computers/cmp-cloud/actions/start')).map((c) => (c.body as { confirm_token?: string } | null)?.confirm_token ?? null))
      .toEqual([null, 'tok-start-cmp-cloud']);
    // A Mac has no lifecycle buttons on the phone.
    await expect(page.locator('[data-testid="compute-card"][data-computer="cmp-mac"]').getByRole('button')).toHaveCount(0);
  });

  test('offline disables actions', async ({ page, context }) => {
    await openPhone(page, '/compute');
    const start = page.locator('[data-testid="compute-card"][data-computer="cmp-cloud"]').getByTestId('compute-start');
    await expect(start).toBeEnabled();
    await context.setOffline(true);
    await expect(start).toBeDisabled();
    await expect(page.getByText('Actions need a live connection.').first()).toBeVisible();
    await context.setOffline(false);
    await expect(start).toBeEnabled();
  });

  test('ide tabs say larger screen', async ({ page }) => {
    await openPhone(page, '/compute/cmp-cloud');
    const tools = page.getByTestId('phone-larger-screen');
    await expect(tools).toHaveCount(4);
    for (const t of ['Desktop viewer', 'Terminal', 'Files', 'Editor']) await expect(tools.filter({ hasText: t })).toContainText('Open on a larger screen.');
    await expect(page.getByTestId('phone-bar')).toHaveCount(0);
  });
});
