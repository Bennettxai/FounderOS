import { expect, test } from '../fixtures';
import { E2E_USER, E2E_WORKSPACES } from '../mock-api';
import { E2E_TOTP } from '../mocks/mfa';
import { barItem, forModes } from './modes';

// W14-29: sign-in, MFA and the workspace switcher work at phone width,
// because nothing else does without them.

forModes(() => {
  test.describe('signed out', () => {
    test.use({ apiOptions: { signedIn: false }, withWorkspace: true });
    test('sign in', async ({ page }) => {
      await page.goto('/approvals');
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      for (const label of ['Email', 'Password']) {
        const f = page.getByLabel(label);
        expect(await f.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)), label).toBeGreaterThanOrEqual(16);
        // Layout height (the sign-in card rises in with a scale for a moment).
        expect(await f.evaluate((e) => (e as HTMLElement).offsetHeight), label).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      await page.getByLabel('Email').fill(E2E_USER.email);
      await page.getByLabel('Password').fill(E2E_USER.password);
      const submit = page.getByRole('button', { name: 'Sign in' });
      expect(await submit.evaluate((e) => (e as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(44);
      await submit.click();
      await expect(page).toHaveURL(/\/approvals$/);
      await expect(page.locator('[data-slot="phone-frame"]')).toBeVisible();
    });
  });

  // W01-SEC-06b: the two-step code step at phone width (W14-29).
  test.describe('mfa', () => {
    test.use({ apiOptions: { signedIn: false, mfa: { enrolled: true, required: true } }, withWorkspace: true, expectedHttpErrors: ['/api/v1/fos/auth/mfa/verify'] });
    test('mfa', async ({ page }) => {
      await page.goto('/approvals');
      await expect(page).toHaveURL(/\/login/);
      await page.getByLabel('Email').fill(E2E_USER.email);
      await page.getByLabel('Password').fill(E2E_USER.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      const step = page.getByTestId('mfa-step');
      await expect(step).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Enter the code' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      // Every digit cell and button is a finger's size, and the cells don't zoom the page.
      const cells = page.getByLabel(/digit \d of 6/);
      await expect(cells).toHaveCount(6);
      for (const box of await cells.evaluateAll((els) => els.map((e) => ({ h: (e as HTMLElement).offsetHeight, f: parseFloat(getComputedStyle(e).fontSize) })))) {
        expect(box.h).toBeGreaterThanOrEqual(36);
        expect(box.f).toBeGreaterThanOrEqual(16);
      }
      for (const name of ['Verify', 'Use a recovery code instead', 'Back']) {
        expect(await page.getByRole('button', { name }).evaluate((e) => (e as HTMLElement).offsetHeight), name).toBeGreaterThanOrEqual(36);
      }
      await cells.first().click();
      await page.keyboard.type(E2E_TOTP);
      await expect(page).toHaveURL(/\/approvals$/);
      await expect(page.locator('[data-slot="phone-frame"]')).toBeVisible();
    });
  });

  test.describe('two workspaces', () => {
    test.use({ apiOptions: { workspaces: [...E2E_WORKSPACES, { id: 'ws-acme', name: 'Acme', slug: 'acme', owner_id: E2E_USER.id }] } });
    test('switch workspace clears the cache', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('glance-revenue')).toBeVisible();
      // The phone's reads persist under <user>:<workspace>.
      const keys = () =>
        page.evaluate(
          () =>
            new Promise<string[]>((resolve) => {
              const r = indexedDB.open('fos-query-cache', 1);
              r.onupgradeneeded = () => r.result.createObjectStore('kv');
              r.onsuccess = () => {
                const q = r.result.transaction('kv', 'readonly').objectStore('kv').getAllKeys();
                q.onsuccess = () => resolve((q.result as string[]).map(String));
              };
            }),
        );
      await expect.poll(keys, { timeout: 5000 }).toEqual([`${E2E_USER.id}:ws-e2e`]);
      await barItem(page, 'More').click();
      const sheet = page.getByTestId('more-sheet');
      await sheet.getByTestId('more-workspaces').getByRole('button', { name: /Acme/ }).click();
      await expect.poll(() => page.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe('ws-acme');
      await expect.poll(keys, { timeout: 5000 }).toEqual([`${E2E_USER.id}:ws-acme`]);
      expect(await page.evaluate(() => localStorage.getItem('fos-persist-key'))).toBe(`${E2E_USER.id}:ws-acme`);
    });
  });
});
