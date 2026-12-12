import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { approval, withW14 } from './mocks/w14';

// W14-16 to W14-19 and W14-24 on the production build (the `pwa` project:
// vite preview on 127.0.0.1, a trustworthy origin; the dev server never
// registers a service worker). Push uses CDP's ServiceWorker.deliverPushMessage:
// no real push service is ever called.

const DIST = path.resolve(import.meta.dirname, '../../node_modules/.cache/fos-pwa-dist');

async function swReady(page: Page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { scope: reg.scope, script: reg.active?.scriptURL ?? '' };
  });
}

/** Load until the page is controlled by the service worker (the first load only installs it). */
async function controlled(page: Page, url = '/') {
  await page.goto(url);
  await swReady(page);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

test('sw registers on 127.0.0.1', async ({ page }) => {
  await page.goto('/');
  const r = await swReady(page);
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
  expect(r.scope).toBe(new URL('/', page.url()).href);
  expect(r.script).toMatch(/\/sw\.js$/);
});

test('no api response in cache storage', async ({ page }) => {
  await controlled(page);
  for (const p of ['/approvals', '/notifications', '/chat', '/compute']) {
    await page.goto(p);
    await page.waitForTimeout(400);
  }
  const cached = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) out.push(req.url);
    return out;
  });
  expect(cached.length).toBeGreaterThan(0);
  const origin = new URL(page.url()).origin;
  expect(cached.filter((u) => !u.startsWith(origin) || new URL(u).pathname.startsWith('/api/'))).toEqual([]);
});

test('canopy path not intercepted', async ({ page }) => {
  await controlled(page);
  const app = await page.goto('/approvals');
  expect(app!.fromServiceWorker(), 'an app route is the precached shell').toBe(true);
  for (const p of ['/canopy/', '/canopy/sessions', '/api/v1/fos/system', '/fos-worker/x', '/fos-hooks/x', '/uploads/x']) {
    const res = await page.goto(p).catch(() => null);
    expect(res?.fromServiceWorker() ?? false, p).toBe(false);
  }
});

test('manifest served with its type', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  const res = await request.get('/manifest.webmanifest');
  expect(res.ok()).toBe(true);
  expect(res.headers()['content-type']).toMatch(/application\/manifest\+json/);
  const m = await res.json();
  expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', name: 'FounderOS' });
  for (const p of ['/icon-192.png', '/badge-72.png', '/apple-touch-icon.png', '/icon-512.png', '/icon-maskable-512.png']) {
    const r = await request.get(p);
    expect(r.ok(), p).toBe(true);
    expect(r.headers()['content-type'], p).toMatch(/image\/png/);
  }
});

test('installable', async ({ baseURL }, info) => {
  // A persistent profile: Playwright's usual contexts are off the record, and
  // Chromium reports every off-the-record page as "in-incognito".
  fs.mkdirSync(info.outputDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(info.outputDir, 'profile-'));
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chromium', headless: true, viewport: { width: 390, height: 844 } });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(`${baseURL}/login`);
    await swReady(page);
    const cdp = await ctx.newCDPSession(page);
    const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
    expect(installabilityErrors.map((e) => e.errorId)).toEqual([]);
    const m = (await cdp.send('Page.getAppManifest')) as { errors: unknown[]; url: string };
    expect(m.errors).toEqual([]);
    expect(m.url).toMatch(/\/manifest\.webmanifest$/);
  } finally {
    await ctx.close();
  }
});

test.describe('push', () => {
  test.use({
    apiOptions: withW14({
      approvals: [approval('ap-1', { summary: 'Post "Night routine"' }), approval('ap-2', { summary: 'Start the render Mac', estimate_cents: null })],
      targets: { 'n-1': '/approvals/ap-1', 'n-2': '/approvals/ap-2' },
    }),
  });

  async function deliver(page: Page, id: string, title: string, body: string) {
    const cdp = await page.context().newCDPSession(page);
    const regs = new Promise<string>((resolve) => {
      cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: { registrationId: string; scopeURL: string; isDeleted: boolean }[] }) => {
        const r = e.registrations.find((x) => !x.isDeleted && x.scopeURL.startsWith(new URL(page.url()).origin));
        if (r) resolve(r.registrationId);
      });
    });
    await cdp.send('ServiceWorker.enable');
    const registrationId = await regs;
    // Upstream's payload (webpush_service.go SendNotification): its tag is the type, its url is "/".
    const data = JSON.stringify({ title, body, icon: '/icon-192.png', badge: '/badge-72.png', tag: 'fos.approval.requested', data: { notification_id: id, type: 'fos.approval.requested', url: '/' } });
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(page.url()).origin, registrationId, data });
  }

  const shown = (page: Page) =>
    page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, data: n.data as unknown })));

  test('two approvals show two notifications', async ({ page }) => {
    await controlled(page);
    await expect
      .poll(async () => {
        const tags = (await shown(page)).map((n) => n.tag);
        if (!tags.includes('fos:n-1')) await deliver(page, 'n-1', 'Approval needed', 'Post "Night routine". About $0.42');
        if (!tags.includes('fos:n-2')) await deliver(page, 'n-2', 'Approval needed', 'Start the render Mac. Cost not given');
        return (await shown(page)).map((n) => n.tag).sort();
      }, { timeout: 20_000 })
      .toEqual(['fos:n-1', 'fos:n-2']);
    const list = await shown(page);
    expect(list.find((n) => n.tag === 'fos:n-1')).toMatchObject({ title: 'Approval needed', body: 'Post "Night routine". About $0.42', data: { notification_id: 'n-1' } });
  });

  test('push click opens the approval', async ({ page, context }) => {
    await controlled(page);
    // Deliver until it shows: a push sent while the worker is still settling is dropped (a resend has the same tag, so it replaces).
    await expect
      .poll(async () => {
        if (!(await shown(page)).length) await deliver(page, 'n-1', 'Approval needed', 'Post "Night routine". About $0.42');
        return (await shown(page)).length;
      }, { timeout: 20_000 })
      .toBe(1);
    // The browser can't click an OS notification here, so the SW's own click
    // handler runs on its notification, as the OS would call it.
    const sw = context.serviceWorkers().find((w) => w.url().endsWith('/sw.js'))!;
    await sw.evaluate(async () => {
      const scope = self as unknown as { registration: ServiceWorkerRegistration; dispatchEvent(e: Event): boolean };
      const [n] = await scope.registration.getNotifications();
      const Ev = (self as unknown as { NotificationEvent: new (t: string, i: { notification: Notification }) => Event }).NotificationEvent;
      try {
        scope.dispatchEvent(new Ev('notificationclick', { notification: n! }));
      } catch {
        /* waitUntil refuses an untrusted event; the handler's work has started */
      }
    });
    await expect(page).toHaveURL(/\/approvals\/ap-1$/);
    await expect(page.getByTestId('approval-cost')).toHaveText('About $0.42');
    await expect.poll(async () => (await shown(page)).length).toBe(0);
  });
});

test.describe('updates', () => {
  // A static server over the same build whose sw.js we can change: a new build without rebuilding.
  let server: http.Server;
  let build = 1;
  let base = '';
  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      let file = path.join(DIST, u.pathname);
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
      const ext = path.extname(file);
      const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.map': 'application/json' }[ext] ?? 'application/octet-stream';
      let body: Buffer | string = fs.readFileSync(file);
      if (u.pathname === '/sw.js') body = `${body.toString()}\n// build ${build}\n`;
      res.writeHead(200, { 'content-type': type, 'cache-control': ext === '.html' || u.pathname === '/sw.js' ? 'no-cache' : 'public, max-age=31536000, immutable' });
      res.end(body);
    });
    await new Promise<void>((r) => server.listen(Number(process.env.FOS_E2E_PWA_UPDATE_PORT || 5334), '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

  test('new build prompts, no auto reload', async ({ page }) => {
    build = 1;
    await controlled(page, `${base}/`);
    await page.evaluate(() => ((window as unknown as { __mark: string }).__mark = 'same page'));
    build = 2;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    const toast = page.getByText('A new version is ready.');
    await expect(toast).toBeVisible();
    await page.waitForTimeout(1500);
    // Nothing reloaded by itself.
    expect(await page.evaluate(() => (window as unknown as { __mark?: string }).__mark)).toBe('same page');
    // Reload: the waiting worker takes over and the page reloads once.
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload' }).click()]);
    expect(await page.evaluate(() => (window as unknown as { __mark?: string }).__mark ?? null)).toBeNull();
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting ?? null)).toBeNull();
  });
});

test.describe('served by Go', () => {
  // W15-04's webserve serves the build (D9): the service worker and the
  // manifest must never take the immutable asset rule, or a phone would keep
  // an old worker for a year. A throwaway Go server (its own database from
  // FOS_TEST_DB_PREFIX, its own Redis, every fake on) serves this build.
  test.describe.configure({ mode: 'serial' });
  let srv: { url: string; stop: () => Promise<void> } | undefined;
  test.beforeAll(async () => {
    test.setTimeout(900_000);
    // @ts-expect-error plain ESM helper without types
    const { startTestServer } = await import('../../../scripts/fos/test-server.mjs');
    srv = await startTestServer({ webDir: DIST, prefix: `${process.env.FOS_TEST_DB_PREFIX ?? 'fos_e2e'}_pwa`, port: Number(process.env.FOS_E2E_PWA_GO_PORT || 8875) });
  });
  test.afterAll(async () => {
    await srv?.stop();
  });

  test('sw.js served no-cache', async ({ request }) => {
    const sw = await request.get(`${srv!.url}/sw.js`);
    expect(sw.ok()).toBe(true);
    expect(sw.headers()['cache-control']).toBe('no-cache');
    expect(sw.headers()['content-type']).toMatch(/javascript/);
    const m = await request.get(`${srv!.url}/manifest.webmanifest`);
    expect(m.headers()['cache-control']).toBe('no-cache');
    expect(m.headers()['content-type']).toMatch(/application\/manifest\+json/);
    // The hashed assets keep theirs; the page carries the policy that lets the worker and the manifest load.
    const page = await request.get(`${srv!.url}/`);
    const csp = page.headers()['content-security-policy'] ?? '';
    expect(csp).toMatch(/worker-src 'self'/);
    expect(csp).toMatch(/default-src 'self'/);
  });
});
