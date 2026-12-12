import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { API_URL } from '../mock-api';
import { forModes, openPhone } from './modes';

// W14-25: push is turned on only from a tap (Settings, then Notifications,
// "Turn on for this phone", or the Home card); in a Safari tab on iPhone the
// button explains adding the app to the Home Screen first; the per-kind
// switches save to upstream's preferences (type_settings).

/** A real-shaped P-256 public key (65 bytes, base64url), as upstream serves VAPID_PUBLIC_KEY. */
const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';

/** Count permission asks and stand in for the browser's push service (no real push service in tests). */
async function stubPush(page: Page, o: { iphoneTab?: boolean } = {}) {
  await page.route(`${API_URL}/api/v1/notifications/push/vapid-public-key`, (r) =>
    r.fulfill({ status: 200, headers: { 'access-control-allow-origin': r.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' }, body: JSON.stringify({ public_key: VAPID, enabled: true }) }),
  );
  await page.addInitScript((iphoneTab) => {
    const w = window as unknown as Record<string, unknown>;
    w.__permAsks = 0;
    let permission: NotificationPermission = 'default';
    let sub: Record<string, unknown> | null = null;
    const fakeSub = {
      endpoint: 'https://push.example.test/send/e2e-device',
      getKey: (k: string) => new Uint8Array(k === 'p256dh' ? 65 : 16).fill(7).buffer,
      unsubscribe: async () => ((sub = null), true),
    };
    class FakeNotification {
      static get permission() {
        return permission;
      }
      static async requestPermission() {
        (w.__permAsks as number)++;
        permission = 'granted';
        return permission;
      }
    }
    w.Notification = FakeNotification;
    if (!('PushManager' in window)) w.PushManager = function PushManager() {};
    const reg = {
      pushManager: {
        getSubscription: async () => sub,
        subscribe: async () => ((sub = fakeSub), fakeSub),
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => reg, register: async () => reg, addEventListener() {}, controller: null } });
    // The installed app: an iPhone runs push only from the Home Screen (standalone); a Safari tab is iphoneTab.
    Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => !iphoneTab });
    if (iphoneTab) {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
    }
  }, o.iphoneTab ?? false);
}

forModes(() => {
  test.use({ apiOptions: { settings: { push: true } } });

  test('permission asked only after a tap', async ({ page, api }) => {
    await stubPush(page);
    await openPhone(page, '/');
    const card = page.getByTestId('home-push-card');
    await expect(card).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __permAsks: number }).__permAsks)).toBe(0);
    await openPhone(page, '/settings/notifications');
    await expect(page.getByTestId('push-device')).toHaveAttribute('data-state', 'off');
    expect(await page.evaluate(() => (window as unknown as { __permAsks: number }).__permAsks)).toBe(0);
    await page.getByTestId('push-turn-on').click();
    await expect(page.getByTestId('push-device')).toHaveAttribute('data-state', 'on');
    expect(await page.evaluate(() => (window as unknown as { __permAsks: number }).__permAsks)).toBe(1);
    const sub = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/notifications/push/subscribe');
    expect(sub?.body).toMatchObject({ endpoint: 'https://push.example.test/send/e2e-device' });
    expect((sub?.body as { p256dh: string }).p256dh).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  });

  test('safari tab explains add to home screen', async ({ page }) => {
    await stubPush(page, { iphoneTab: true });
    await openPhone(page, '/settings/notifications');
    await expect(page.getByTestId('push-device')).toHaveAttribute('data-state', 'needs-home-screen');
    await expect(page.getByTestId('push-device-line')).toContainText('Add to Home Screen');
    await expect(page.getByTestId('push-turn-on')).toHaveCount(0);
    await openPhone(page, '/');
    await expect(page.getByTestId('home-push-card')).toContainText('Add to Home Screen');
    await expect(page.getByTestId('home-push-on')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __permAsks: number }).__permAsks)).toBe(0);
  });

  test('switches save to preferences', async ({ page, api }) => {
    await stubPush(page);
    await openPhone(page, '/settings/notifications');
    const sw = page.getByRole('switch', { name: 'Push: Approvals' });
    await expect(sw).toBeChecked();
    await sw.click();
    await page.getByRole('switch', { name: 'Push: Usage alerts' }).click();
    await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden();
    const put = api.calls.filter((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/notifications/preferences').pop();
    const ts = (put?.body as { type_settings: Record<string, { push: boolean }> }).type_settings;
    expect(ts['fos.approval.requested']).toEqual({ push: false });
    expect(ts['fos.chat.reply']).toEqual({ push: true });
    expect(ts['fos.budget.alert']).toEqual({ push: false });
    expect(ts['fos.compute.ttl']).toEqual({ push: false });
  });
});
