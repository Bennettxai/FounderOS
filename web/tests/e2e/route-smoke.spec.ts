import { E2E_WORKSPACE, ROUTES, expect, test, waitForScreen } from './fixtures';

// SPEC §6.15: every web route renders with no console errors. The fixtures fail
// any test that logs a console error, throws, or calls an API route the mock
// does not answer.

/** Routes whose module has landed: they render a real screen, not the placeholder. */
const BUILT = new Set(['/settings', '/chat', '/studio', '/connections', '/compute', '/usage', '/agents', '/brain', '/brain/files', '/brain/ask', '/skills', '/funnel', '/funnel/attribution', '/funnel/journeys', '/funnel/archive', '/funnel/lead-magnets', '/blueprint', '/lab', '/home']);

// 2.2 (P-apps.md §7): Home moved to /home; / redirects to the landing (P-16 covers it).
const visit = (path: string) => (path === '/' ? '/home' : path);

for (const route of ROUTES) {
  test(`${visit(route.path)} renders`, async ({ page }) => {
    await page.goto(visit(route.path));
    await waitForScreen(page);
    await expect(page.getByRole('heading', { level: 1, name: route.title })).toBeVisible();
    // Built modules carry their own screen tests (settings-*.spec.ts for M12, connections-*.spec.ts for M10).
    if (BUILT.has(visit(route.path))) return;
    await expect(page.getByTestId('module-placeholder')).toContainText("isn't built yet");
  });
}

test('/brain/tree (2.0) redirects to the one Brain page (W06-23)', async ({ page }) => {
  await page.goto('/brain/tree');
  await expect(page).toHaveURL(/\/brain$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Brain' })).toBeVisible();
  await expect(page.getByTestId('kg-stage')).toBeVisible();
  await expect(page.locator('[data-testid^="brain-tab-"]')).toHaveCount(0);
});

test('an unknown address renders Page not found', async ({ page }) => {
  await page.goto('/no-such-screen');
  await expect(page.getByTestId('not-found')).toContainText('Page not found');
});

// W06-11: the graph engine's spike page exists only in test builds (VITE_FOS_TEST_HOOKS=1).
test('/__kg-spike renders Page not found without the test-hooks flag', async ({ page }) => {
  await page.goto('/__kg-spike');
  await expect(page.getByTestId('not-found')).toContainText('Page not found');
  await expect(page.getByTestId('kg-spike')).toHaveCount(0);
});

// B-02: the Instrument look-dev page exists only in test builds (VITE_FOS_TEST_HOOKS=1).
test('/__instrument-lookdev renders Page not found without the test-hooks flag', async ({ page }) => {
  await page.goto('/__instrument-lookdev');
  await expect(page.getByTestId('not-found')).toContainText('Page not found');
  await expect(page.getByTestId('instrument-lookdev')).toHaveCount(0);
});

test('appearance is on <html> before the app loads, and the app keeps it', async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'fos-appearance', value: encodeURIComponent('{"ground":"dots","accent":"ember"}'), url: baseURL! }]);
  const attrs = () =>
    page.evaluate(() => {
      const d = document.documentElement.dataset;
      return { ground: d.ground, accent: d.accent, mode: d.mode };
    });

  // With the app bundle stubbed out, only the inline script in index.html runs.
  await page.route('**/src/main.tsx', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/home');
  expect(await attrs()).toEqual({ ground: 'dots', accent: 'ember', mode: 'dark' });

  // With the app: the library provider holds what the pre-paint script set.
  await page.unroute('**/src/main.tsx');
  await page.goto('/home');
  await waitForScreen(page);
  expect(await attrs()).toEqual({ ground: 'dots', accent: 'ember', mode: 'dark' });
});

test('the workspace event stream opens once with credentials and the workspace', async ({ page, api }) => {
  await page.goto('/home');
  await waitForScreen(page);
  await expect.poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/events').length).toBe(1);
  const call = api.calls.find((c) => c.url.pathname === '/api/v1/fos/events')!;
  expect(call.url.searchParams.get('workspace_id')).toBe(E2E_WORKSPACE);
  expect(call.headers['accept']).toContain('text/event-stream');
});

test.describe('without a stored workspace', () => {
  test.use({ withWorkspace: false });
  test('the first workspace is picked and the stream opens for it, once', async ({ page, api }) => {
    await page.goto('/home');
    await waitForScreen(page);
    await expect.poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/events').length).toBe(1);
    expect(api.calls.find((c) => c.url.pathname === '/api/v1/fos/events')!.url.searchParams.get('workspace_id')).toBe(E2E_WORKSPACE);
  });
});

test.describe('signed out', () => {
  test.use({ apiOptions: { signedIn: false } });

  test('/login renders the library login block', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
  });

  test('/register renders the sign-up form', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1, name: 'Create your account' })).toBeVisible();
    for (const label of ['Name', 'Email', 'Password']) await expect(page.getByLabel(label)).toBeVisible();
  });

  for (const route of ROUTES) {
    test(`${route.path} sends a signed-out user to /login`, async ({ page }) => {
      await page.goto(route.path);
      await expect(page).toHaveURL(/\/login\?redirect=/);
    });
  }
});
