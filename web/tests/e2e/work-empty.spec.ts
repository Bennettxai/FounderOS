import { expect, test, waitForScreen } from './fixtures';
import { E2E_WORKSPACE } from './fixtures';
import { API_URL, sentOps } from './canvas/helpers';
import { defaultHomeWidgets } from '../../src/modules/apps/widgets/map';

/**
 * C-68 (C §3.11): first visit and empty states. The member's default space
 * is made once, named Work and empty; the empty state reads "Talk to the
 * conductor, or add a window" with the Add window menu; "Add your Home
 * widgets" places exactly the widgets P's defaultHomeWidgets returns for the
 * fixture member, in its order, with no overlap.
 */

test('the default space is made once and starts empty', async ({ page, api }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-space-menu]')).toHaveText('Work');
  await expect(page.locator('[data-work-empty]')).toContainText('Talk to the conductor, or add a window');
  await expect(page.locator('[data-work-empty]').getByRole('button', { name: 'Add window' })).toBeVisible();
  await expect(page.locator('[data-window]')).toHaveCount(0);
  expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/canvas/spaces/default')).toHaveLength(1);
  // Add window from the empty state opens the menu.
  await page.locator('[data-work-empty]').getByRole('button', { name: 'Add window' }).click();
  await expect(page.locator('[data-add-menu]')).toBeVisible();
});

test("add your Home widgets places defaultHomeWidgets' list, in order, with no overlap", async ({ page, api }) => {
  await page.goto('/work');
  await waitForScreen(page);
  // The fixture member's prefs and Home payload, as the app reads them.
  const [prefs, home] = await page.evaluate(
    async ([base, ws]) => {
      const get = async (p: string) => (await fetch(`${base}${p}`, { credentials: 'include', headers: { 'X-Workspace-ID': ws } })).json();
      return [await get('/api/v1/fos/home/prefs'), await get('/api/v1/fos/home')];
    },
    [API_URL, E2E_WORKSPACE] as const,
  );
  const want = defaultHomeWidgets(prefs, home.sections ?? null).slice(0, 12);
  expect(want.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Add your Home widgets' }).click();
  await expect(page.locator('[data-window][data-kind="widget"]')).toHaveCount(want.length);
  const created = sentOps(api).filter((o) => o.k === 'win.create').map((o) => o.window as { props: { widget: string }; title: string; rect: { x: number; y: number; w: number; h: number } });
  expect(created.map((w) => w.props.widget)).toEqual(want.map((w) => w.key));
  expect(created.map((w) => w.title)).toEqual(want.map((w) => w.title));
  for (let i = 0; i < created.length; i++)
    for (let j = i + 1; j < created.length; j++) {
      const a = created[i]!.rect, b = created[j]!.rect;
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${created[i]!.title} and ${created[j]!.title} overlap`).toBe(false);
    }
  await expect(page.locator('[data-work-empty]')).toHaveCount(0);
});
