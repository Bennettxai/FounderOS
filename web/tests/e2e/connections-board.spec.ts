import { expect, test } from './fixtures';
import { settingsState } from './mocks/settings';

// M10-U01: the board (spec/modules/M10-connections.md §3.1) on the library's connections block (D21).

test.describe('with a few tools set up', () => {
  test.use({
    apiOptions: {
      connections: 'not_set_up',
      connectionsOptions: {
        states: {
          llm: 'live',
          attio: 'key_saved',
          stripe: 'error',
          zernio: 'key_saved',
        },
        fakes: ['zernio'],
      },
    },
  });

  test('sections: Core first, your tools, popular not set up, then categories', async ({ page }) => {
    await page.goto('/connections');
    const core = page.locator('[data-section="core"]');
    await expect(core).toBeVisible();
    await expect(core.locator('[data-slug]')).toHaveCount(4);
    await expect(core.locator('[data-slug]').first()).toHaveAttribute('id', 'optimalengine');
    const yours = page.locator('[data-section="yours"] [data-slug]');
    await expect(yours).toHaveCount(3);
    await expect(page.locator('[data-section="yours"] [id="stripe"]')).toContainText('Error');
    await expect(page.locator('[data-section="yours"] [id="zernio"]')).toContainText('Fake');
    await expect(page.locator('[data-section="popular"] [id="gmail"]')).toContainText('Connect');
    await expect(page.locator('[data-section="categories"] [data-category="Creative"] [id="figma"]')).toBeVisible();
    // The four §6.7 labels come in as props.
    await expect(page.locator('[id="llm"]')).toContainText('Live');
    await expect(page.locator('[id="attio"]')).toContainText('Key saved');
    await expect(page.locator('[id="gmail"]')).toContainText('Not set up');
    // A catalogue-only card says so and has no action.
    const zoom = page.locator('[id="zoom"]');
    await expect(zoom).toContainText('No connector yet');
    await expect(zoom.getByRole('button')).toHaveCount(0);
    // Each entry has exactly one card, and the states read only the four labels.
    await expect(page.locator('main [data-slug]')).toHaveCount(69);
    await expect(page.locator('main').getByText('Connected', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();
    await expect(page.locator('main [data-slot="page-header"]')).toContainText('1 live · 2 key saved · 1 error · 65 not set up');
  });

  test('search and the state chips are the block\'s; the category is a typed search param', async ({ page }) => {
    await page.goto('/connections');
    await expect(page.locator('[data-section="core"]')).toBeVisible();
    const chips = page.getByRole('group', { name: 'Filter by state' });
    await chips.getByRole('button', { name: /^Error/ }).click();
    await expect(page.locator('main [data-slug]')).toHaveCount(1);
    await expect(page.locator('main [id="stripe"]')).toBeVisible();
    await chips.getByRole('button', { name: /^Error/ }).click();
    await expect(page.locator('main [data-slug]')).toHaveCount(69);
    await page.getByRole('searchbox', { name: 'Search tools' }).fill('notion');
    await expect(page.locator('main [data-slug]')).toHaveCount(1);
    await page.getByRole('searchbox', { name: 'Search tools' }).fill('zzzz');
    await expect(page.locator('main')).toContainText('No tools match');
    // A typed URL filters on load; a bad value is ignored.
    await page.goto('/connections?category=Finance');
    await expect(page.locator('main [data-slug]')).toHaveCount(6);
    await expect(page.locator('main [id="stripe"]')).toBeVisible();
    await page.goto('/connections?category=Bogus');
    await expect(page.locator('main [data-slug]')).toHaveCount(69);
    await page.getByRole('combobox', { name: 'Category' }).click();
    await page.getByRole('option', { name: 'Finance' }).click();
    await expect(page).toHaveURL(/[?&]category=Finance/);
    await expect(page.locator('main [data-slug]')).toHaveCount(6);
  });

  test('the Fakes on badge names the fakes', async ({ page }) => {
    await page.goto('/connections');
    await expect(page.locator('main').getByText('Fakes on: zernio')).toBeVisible();
  });
});

test.describe('as a member', () => {
  const state = settingsState({
    owner: { id: 'user-owner', name: 'Olu Owner', email: 'olu@example.com' },
  });
  state.members.push({
    user_id: 'user-e2e',
    name: 'Ada Founder',
    email: 'ada@example.com',
    role: 'member',
    status: 'active',
    joined_at: '2026-11-22T10:00:00Z',
    last_active_at: '2026-11-22T10:00:00Z',
  });
  test.use({
    apiOptions: {
      settings: { state },
      connectionsOptions: { states: { attio: 'key_saved' } },
    },
  });

  test('sees states but no forms', async ({ page }) => {
    await page.goto('/connections');
    await page.locator('[id="attio"]').getByRole('button', { name: 'Test' }).click();
    const sheet = page.getByTestId('connection-sheet');
    await expect(sheet).toHaveAttribute('data-slug', 'attio');
    await expect(sheet).toContainText('Key saved');
    await expect(page.getByTestId('key-form-locked')).toContainText('Admins save keys');
    await expect(sheet.locator('input')).toHaveCount(0);
    // Members can't test (manager and up).
    await expect(sheet.getByRole('button', { name: 'Test' })).toHaveCount(0);
  });
});

test.describe('when the list fails', () => {
  test.use({ expectedHttpErrors: ['/api/v1/fos/connections'] });

  test('a failure shows the real error with Retry', async ({ page }) => {
    let fail = true;
    await page.route('**/api/v1/fos/connections', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (fail) {
        return route.fulfill({
          status: 502,
          headers: {
            'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
            'access-control-allow-credentials': 'true',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            error: {
              code: 'upstream_failed',
              message: 'The database is restarting.',
              ref: 'e2e_x',
            },
          }),
        });
      }
      return route.fallback();
    });
    await page.goto('/connections');
    await expect(page.getByText('The database is restarting.')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.locator('[data-section="core"]')).toBeVisible();
  });
});
