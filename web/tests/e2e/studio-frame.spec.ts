import { expect as base, test } from './fixtures';
import { asMember, studioLibrary } from './studio-helpers';

const expect = base.configure({ timeout: 15_000 });

/** W09-01, W09-02: the Studio frame as GladOS's: one row of title, pill tabs and actions; the queue bar under the tabs. */
test.describe('frame', () => {
  test.use({ apiOptions: studioLibrary() });

  // W09-01's keys 1 to 5 conflict with SPEC §7.3 (digits 1 to 9 jump to sidebar items, frame.spec.ts); waiting on the coordinator (BLOCKERS.md).
  test.fixme('number keys switch the Studio tabs', async () => {});

  test('tabs, order, queue badge', async ({ page }) => {
    await page.goto('/studio');
    const row = page.getByTestId('studio-title-row');
    await expect(row.getByRole('heading', { name: 'Studio', level: 1 })).toBeVisible();
    const tabs = row.getByRole('navigation', { name: 'Studio' }).getByRole('button');
    await expect(tabs).toHaveText([/Chat/, /Library/, /Calendar/, /Footage/, /Queue/]);
    // The fixture has a job waiting on a Mac that can grade and none online: the warning dot, not the count.
    await expect(row.getByTestId('queue-warn')).toBeVisible();
    await expect(row.getByTestId('studio-menu')).toBeVisible();
    // Team, Tracker and Settings stay in the overflow menu as sheets; the Library is a tab now.
    await row.getByTestId('studio-menu').click();
    await expect(page.getByRole('menuitem')).toHaveText(['Team', 'Tracker', 'Settings']);
  });

  test('queue bar on library, calendar, footage; not on chat or queue', async ({ page }) => {
    for (const [path, has] of [
      ['/studio/library', true],
      ['/studio/calendar', true],
      ['/studio/footage', true],
      ['/studio', false],
      ['/studio/queue', false],
    ] as const) {
      await page.goto(path);
      await expect(page.getByTestId('studio-title-row')).toBeVisible();
      await expect(page.getByTestId('queue-bar')).toHaveCount(has ? 1 : 0);
    }
    await page.goto('/studio/library');
    const bar = await page.getByTestId('queue-bar').boundingBox();
    expect(bar!.height).toBeGreaterThanOrEqual(24);
    expect(bar!.height).toBeLessThanOrEqual(32);
  });
});

test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });
  test('Footage is filtered out by role', async ({ page }) => {
    await page.goto('/studio/queue');
    await expect(page.getByRole('navigation', { name: 'Studio' }).getByRole('button')).toHaveText([/Chat/, /Library/, /Calendar/, /Queue/]);
  });
});
