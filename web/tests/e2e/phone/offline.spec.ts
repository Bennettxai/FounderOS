import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { E2E_USER } from '../mock-api';
import { withW14, w14States } from '../mocks/w14';
import { barItem } from './modes';

// W14-20 and W14-21 on the production build (the `pwa` project), because an
// offline reload needs the service worker. Offline reads come back from the
// phone's persisted cache with "Last updated"; sign-out clears it; another
// workspace's data is never shown. Ideas captured offline wait in the outbox
// and send once.

async function controlled(page: Page, url = '/') {
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

const idbKeys = (page: Page, db: string) =>
  page.evaluate(
    (name) =>
      new Promise<string[]>((resolve) => {
        const r = indexedDB.open(name, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => {
          const q = r.result.transaction('kv', 'readonly').objectStore('kv').getAllKeys();
          q.onsuccess = () => resolve((q.result as IDBValidKey[]).map(String));
        };
      }),
    db,
  );

/** Offline as the phone sees it: the network goes, and the browser says so. */
async function offline(page: Page, on: boolean) {
  await page.context().setOffline(on);
  await page.evaluate((o) => window.dispatchEvent(new Event(o ? 'offline' : 'online')), on);
}

test.use({ apiOptions: withW14({ ideas: { existing: ['Why I left the agency'] } }), expectedHttpErrors: ['/api/v1/fos/studio/ideas'] });

test('offline reload shows last data with time', async ({ page }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
  // Visit the other phone reads once online, so their chunks and data are on the phone.
  await page.goto('/approvals');
  await expect(page.getByTestId('approval-row').first()).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
  await expect.poll(() => idbKeys(page, 'fos-query-cache')).toEqual([`${E2E_USER.id}:ws-e2e`]);
  await page.waitForTimeout(1500);
  await offline(page, true);
  await page.reload();
  await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
  await expect(page.getByTestId('home-last-updated')).toHaveText(/^Last updated \d{2}:\d{2}$/);
  await page.goto('/approvals');
  await expect(page.getByTestId('approval-row').first()).toBeVisible();
  await expect(page.getByTestId('approvals-last-updated')).toBeVisible();
  await offline(page, false);
});

test('sign-out clears the cache', async ({ page }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
  await expect.poll(() => idbKeys(page, 'fos-query-cache')).toEqual([`${E2E_USER.id}:ws-e2e`]);
  await barItem(page, 'More').click();
  await page.getByTestId('more-signout').click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => idbKeys(page, 'fos-query-cache')).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('fos-persist-key'))).toBeNull();
});

test('other workspace never shown', async ({ page, consoleErrors }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
  await expect.poll(() => idbKeys(page, 'fos-query-cache')).toEqual([`${E2E_USER.id}:ws-e2e`]);
  await page.waitForTimeout(1500);
  // The phone now opens another workspace, offline: nothing of ws-e2e may show there.
  await offline(page, true);
  await page.addInitScript(() => localStorage.setItem('fos-workspace-id', 'ws-other'));
  await page.reload();
  await page.waitForTimeout(1200);
  await expect(page.getByText('$1,240')).toHaveCount(0);
  // With nothing kept for that workspace, the guard sends the phone to sign in; that screen was never
  // opened on this phone, so its code isn't here offline (only the shell is precached). Those load
  // failures are the expected offline case, not the page's fault.
  await expect(page).toHaveURL(/\/login/);
  const unrelated = consoleErrors.filter((e) => !/\/assets\/[^ ]+\.js/.test(e));
  consoleErrors.splice(0, consoleErrors.length, ...unrelated);
  await offline(page, false);
});

test('capture offline then sends once', async ({ page }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toBeVisible();
  await offline(page, true);
  await barItem(page, 'Capture').click();
  const sheet = page.getByTestId('capture-sheet');
  await sheet.getByRole('textbox', { name: 'Title' }).fill('Offline idea from the train');
  await sheet.getByRole('button', { name: 'Save idea' }).click();
  await expect(sheet.getByTestId('capture-outcome')).toHaveText("Saved on this phone. It sends when you're back online.");
  expect(await idbKeys(page, 'fos-outbox')).toHaveLength(1);
  expect(w14States.get(page)!.ideas.filter((i) => i.title === 'Offline idea from the train')).toHaveLength(0);
  await offline(page, false);
  await expect.poll(() => w14States.get(page)!.ideas.filter((i) => i.title === 'Offline idea from the train').length).toBe(1);
  await expect.poll(() => idbKeys(page, 'fos-outbox')).toEqual([]);
  // Opening the app again sends nothing more.
  await page.reload();
  await page.waitForTimeout(800);
  expect(w14States.get(page)!.ideaPosts.filter((p) => p.title === 'Offline idea from the train')).toHaveLength(1);
  const idea = w14States.get(page)!.ideas.find((i) => i.title === 'Offline idea from the train')!;
  expect(idea.captured_at).toBeTruthy();
});

test.describe('slow server', () => {
  test.use({ apiOptions: withW14({ ideas: {}, ideaDelayMs: 600 }), expectedHttpErrors: ['/api/v1/fos/studio/ideas'] });
  test('double flush makes one idea', async ({ page, context }) => {
    await controlled(page);
    await expect(page.getByTestId('glance-revenue')).toBeVisible();
    await offline(page, true);
    await barItem(page, 'Capture').click();
    await page.getByTestId('capture-sheet').getByRole('textbox', { name: 'Title' }).fill('Two tabs, one idea');
    await page.getByTestId('capture-sheet').getByRole('button', { name: 'Save idea' }).click();
    await expect(page.getByTestId('capture-outcome')).toContainText('Saved on this phone');
    // A second tab of the app opens while the first comes back online: both flush the same outbox.
    const second = await context.newPage();
    await context.setOffline(false);
    await Promise.all([page.evaluate(() => window.dispatchEvent(new Event('online'))), second.goto('/')]);
    await expect.poll(() => idbKeys(page, 'fos-outbox')).toEqual([]);
    await page.waitForTimeout(1200);
    const st = w14States.get(page)!;
    expect(st.ideas.filter((i) => i.title === 'Two tabs, one idea')).toHaveLength(1);
    const keys = new Set(st.ideaPosts.filter((p) => p.title === 'Two tabs, one idea').map((p) => p.key));
    expect(keys.size).toBe(1);
    await second.close();
  });
});

test('sign-out warns about unsent ideas', async ({ page }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toBeVisible();
  await offline(page, true);
  for (const t of ['First unsent idea', 'Second unsent idea']) {
    await barItem(page, 'Capture').click();
    const sheet = page.getByTestId('capture-sheet');
    await sheet.getByRole('textbox', { name: 'Title' }).fill(t);
    await sheet.getByRole('button', { name: 'Save idea' }).click();
    await expect(sheet.getByTestId('capture-outcome')).toContainText('Saved on this phone');
    await page.keyboard.press('Escape');
  }
  await barItem(page, 'More').click();
  await page.getByTestId('more-signout').click();
  await expect(page.getByTestId('signout-warning')).toContainText("2 ideas haven't sent yet.");
  await page.getByRole('button', { name: 'Keep them' }).click();
  expect(await idbKeys(page, 'fos-outbox')).toHaveLength(2);
  await offline(page, false);
});

test('idea_exists clears the item and says so', async ({ page }) => {
  await controlled(page);
  await expect(page.getByTestId('glance-revenue')).toBeVisible();
  await offline(page, true);
  await barItem(page, 'Capture').click();
  await page.getByTestId('capture-sheet').getByRole('textbox', { name: 'Title' }).fill('Why I left the agency');
  await page.getByTestId('capture-sheet').getByRole('button', { name: 'Save idea' }).click();
  await expect(page.getByTestId('capture-outcome')).toContainText('Saved on this phone');
  await page.keyboard.press('Escape');
  await offline(page, false);
  await expect(page.getByText('You already have this one: Why I left the agency')).toBeVisible();
  await expect.poll(() => idbKeys(page, 'fos-outbox')).toEqual([]);
});
