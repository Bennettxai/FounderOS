import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, waitForScreen } from '../fixtures';
import { visit } from './params';

const here = dirname(fileURLToPath(import.meta.url));

// P-07 (P-apps.md §5): every manifest route answers with its module's
// screen, with no route error and no Page not found. Param routes load the
// ids and mock worlds the W03 harness uses (params.ts); the gate's
// production-build run uses the demo workspace's (W12).

const DIR = join(here, '../../../../desktop/backend-go/internal/founderos/modules/manifests');
const ROUTES = readdirSync(DIR).flatMap((f) => (JSON.parse(readFileSync(join(DIR, f), 'utf8')) as { id: string; routes: { path: string }[] }).routes.map((r) => ({ module: f.replace('.json', ''), path: r.path })));
// Blueprint's 2.1 screen has no [data-module] (P doesn't edit module screens), so its ask bar stands in.
const MARKER: Record<string, string> = { blueprint: '[data-testid="bp-ask"]' };

test('the manifests list 50 routes', () => {
  expect(ROUTES).toHaveLength(50);
});

for (const r of ROUTES) {
  test.describe(`${r.module} ${r.path}`, () => {
    const v = visit(r.path);
    if (v?.api) test.use({ apiOptions: v.api });
    test('renders its screen', async ({ page }) => {
      expect(v, `${r.path} has an id the mocks know`).toBeTruthy();
      await page.goto(v!.path);
      await waitForScreen(page);
      await expect(page.locator(MARKER[r.module] ?? '[data-module]').first()).toBeAttached();
      await expect(page.getByTestId('not-found')).toHaveCount(0);
      await expect(page.getByTestId('error-state')).toHaveCount(0);
    });
  });
}
