import { expect, test } from '../fixtures';
import type { MockApi } from '../mock-api';
import { forModes, openPhone } from './modes';

// W14-03: everything that isn't phone-first is view-only below 600 px,
// enforced twice: write controls (data-fos-write) aren't drawn and one line
// says "Editing is on a larger screen."; and the write guard refuses any write
// from a view-only route, so a control nobody marked still can't write.

/** A view-only screen from each module (W14 §4.1). */
const VIEW_ONLY = [
  '/agents',
  '/skills',
  '/brain',
  '/blueprint',
  '/lab',
  '/funnel',
  '/connections',
  '/usage',
  '/usage/budgets',
  '/settings',
  '/settings/people',
  '/studio/library',
  '/studio/queue',
  '/studio/footage',
  '/compute/this-mac',
];

/** Writes a phone may still send: mark read and W05-13's avatar picker (plus capture and sign-out, which no view-only screen holds). */
const ALLOWED = [/^\/api\/v1\/notifications\/[^/]+\/read$/, /^\/api\/v1\/notifications\/read-all$/, /^\/api\/v1\/fos\/agents\/[^/]+\/avatar$/];

function writes(api: MockApi) {
  return api.calls
    .filter((c) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.method) && !c.url.pathname.startsWith('/api/v1/auth/csrf'))
    .filter((c) => !ALLOWED.some((re) => re.test(c.url.pathname)))
    .map((c) => `${c.method} ${c.url.pathname}`);
}

forModes(() => {
  test('no write control on view-only routes', async ({ page }) => {
    test.setTimeout(120_000);
    for (const path of VIEW_ONLY) {
      await openPhone(page, path);
      await expect(page.getByTestId('view-only-line'), path).toHaveText('Editing is on a larger screen.');
      await page.waitForTimeout(400);
      const drawn = await page.locator('[data-fos-write]').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).display !== 'none').length);
      expect(drawn, `${path}: drawn write controls`).toBe(0);
    }
    // A phone-first screen keeps its writes and says nothing.
    await openPhone(page, '/approvals/ap-post');
    await expect(page.getByTestId('view-only-line')).toHaveCount(0);
    await expect(page.getByTestId('approval-approve')).toBeVisible();
  });
});

test('clicking every button sends no write request', async ({ page, api, consoleErrors }) => {
  test.setTimeout(600_000);
  for (const path of VIEW_ONLY) {
    await openPhone(page, path);
    await page.waitForTimeout(400);
    const count = await page.locator('main button:visible').count();
    for (let i = 0; i < Math.min(count, 15); i++) {
      if (!page.url().includes(path)) await openPhone(page, path);
      const b = page.locator('main button:visible').nth(i);
      if (!(await b.isVisible().catch(() => false)) || (await b.isDisabled().catch(() => true))) continue;
      await b.click({ timeout: 2_000, trial: false }).catch(() => undefined);
      // Let whatever the click started (a sheet, a route's code) finish loading before the next step.
      await page.waitForLoadState('networkidle', { timeout: 2_500 }).catch(() => undefined);
      // Whatever opened (a dialog, a sheet, a menu): press its main button if it has one, then leave it.
      const dialog = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible').first();
      if (await dialog.isVisible().catch(() => false)) {
        const go = dialog.locator('button[type="submit"], [data-slot="alert-dialog-action"], button:has-text("Save"), button:has-text("Create"), button:has-text("Delete")').first();
        if (await go.isVisible().catch(() => false)) await go.click({ timeout: 1_500 }).catch(() => undefined);
      }
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 2_500 }).catch(() => undefined);
    }
  }
  expect(writes(api), 'write requests from view-only screens').toEqual([]);
  // WebKit on the dev server: a click that navigates while a route's code is still loading aborts that
  // dynamic import ("Importing a module script failed"). The crawl causes it, not the page; nothing else is excused.
  const rest = consoleErrors.filter((e) => !/Importing a module script failed/.test(e));
  consoleErrors.splice(0, consoleErrors.length, ...rest);
});

test('guard refuses an unmarked write', async ({ page, api }) => {
  // Draw the marked controls anyway, as if someone forgot the mark: the guard still refuses.
  await openPhone(page, '/agents');
  await page.addStyleTag({ content: ':root[data-fos-phone][data-fos-view-only] [data-fos-write] { display: revert !important; }' });
  const add = page.getByTestId('add-agent');
  await expect(add).toBeVisible();
  await add.click();
  // The add dialog opens; its create is refused before any request leaves.
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const name = dialog.getByRole('textbox').first();
  if (await name.isVisible().catch(() => false)) await name.fill('Phone agent');
  await dialog.locator('button[type="submit"], button:has-text("Create"), button:has-text("Add")').last().click();
  await expect(page.getByText('Editing is on a larger screen.').last()).toBeVisible();
  expect(writes(api)).toEqual([]);
});
