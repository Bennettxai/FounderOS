import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, waitForScreen } from '../fixtures';

const here = dirname(fileURLToPath(import.meta.url));
import { withApps } from '../mocks/apps';
import { visit } from './params';

// P-17 (P-apps.md §7, Q-P-1): every 2.1 route still resolves. The list is
// generated once from fos21-p9's route tree (tests/fixtures/apps/routes-2.1.json).
// Params get ids the e2e mocks know (params.ts); none shows the router's
// Page not found.

const ROUTES = (JSON.parse(readFileSync(join(here, '../../fixtures/apps/routes-2.1.json'), 'utf8')) as { routes: string[] }).routes;
// Routes a signed-in member leaves on purpose (the session guard), so their own page isn't the end state.
const LEAVES = new Set(['/login', '/register', '/mfa', '/connect', '/join', '/join/$token', '/welcome', '/']);

for (const route of ROUTES) {
  test.describe(route, () => {
    const v = visit(route);
    test.use({ apiOptions: withApps({ landing: 'home' }, v?.api ?? {}) });
    test('resolves', async ({ page }) => {
      expect(v, `${route} has an id the mocks know`).toBeTruthy();
      await page.goto(v!.path);
      if (!LEAVES.has(route)) await waitForScreen(page);
      await expect(page.getByTestId('not-found')).toHaveCount(0);
    });
  });
}
