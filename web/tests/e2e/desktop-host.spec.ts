import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, request as pwRequest, test, type BrowserContext, type Page, type Request } from '@playwright/test';
// @ts-expect-error plain ESM helper without types
import { freePort, startTestServer } from '../../../scripts/fos/test-server.mjs';

// W13-05, W13-06, W13-07, W13-41: the BusinessOS desktop served by a real Go
// server's desktop listener (scripts/fos/test-server.mjs: its own database,
// its own Redis, fakes on, the route firewall), from the desktop's FounderOS
// build (ELECTRON_BUILD=true VITE_FOS_SAME_ORIGIN=1). The build is made from a
// scratch copy of frontend/, so a running Svelte dev server's .svelte-kit is
// never touched; FOS_DESKTOP_BUILD_DIR reuses one.

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');

type Server = { url: string; stop: () => Promise<void>; logs: string[] };
let server: Server | undefined;
let desktop = '';
type Cookie = Parameters<BrowserContext['addCookies']>[0][number];
let cookies: Cookie[] = [];

async function buildDesktop(): Promise<string> {
  if (process.env.FOS_DESKTOP_BUILD_DIR) return process.env.FOS_DESKTOP_BUILD_DIR;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-desktop-build-'));
  const copy = path.join(scratch, 'frontend');
  fs.cpSync(path.join(repo, 'frontend'), copy, {
    recursive: true,
    filter: (src) => !/[/\\](node_modules|\.svelte-kit|build)([/\\]|$)/.test(src.slice(path.join(repo, 'frontend').length)),
  });
  fs.symlinkSync(path.join(repo, 'frontend', 'node_modules'), path.join(copy, 'node_modules'));
  await run('npx', ['vite', 'build', '--logLevel', 'error'], {
    cwd: copy,
    env: { ...process.env, ELECTRON_BUILD: 'true', VITE_FOS_SAME_ORIGIN: '1' },
    timeout: 900_000,
    maxBuffer: 64 << 20,
  });
  return path.join(copy, 'build');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  const build = await buildDesktop();
  // The desktop's port is picked free, then bound by the server a moment
  // later; under parallel runs another process can take it in between, so a
  // server whose desktop listener didn't come up is replaced (3 tries).
  for (let attempt = 1; ; attempt++) {
    const port: number = await freePort();
    server = (await startTestServer({
      prefix: 'fos_w13_dh',
      env: { FOS_DESKTOP_DIR: build, FOS_DESKTOP_PORT: String(port) },
    })) as Server;
    desktop = `http://127.0.0.1:${port}`;
    const up = await fetch(`${desktop}/window`).then((r) => r.ok).catch(() => false);
    if (up) break;
    const why = server.logs.join('').split('\n').filter((l) => /desktop/i.test(l)).join('\n');
    await server.stop();
    server = undefined;
    if (attempt >= 3) throw new Error(`the desktop listener never came up:\n${why}`);
  }
  // One account: sign-up is invite-only after the first (W01-SEC-02b). The
  // session cookie is host-scoped, so the desktop's port shares it.
  const api = await pwRequest.newContext();
  const csrf = ((await (await api.get(`${server!.url}/api/v1/auth/csrf`)).json()) as { csrf_token: string }).csrf_token;
  const res = await api.post(`${server!.url}/api/v1/auth/sign-up/email`, {
    headers: { 'X-CSRF-Token': csrf },
    data: { email: 'desktop-owner@w13.test', password: 'w13-desktop-Passw0rd!', name: 'Desktop Owner' },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  cookies = (await api.storageState()).cookies as Cookie[];
  await api.dispose();
});

test.afterAll(async () => {
  await server?.stop();
});

/** The owner's session, signed up once in beforeAll. */
async function signIn(page: Page) {
  await page.context().addCookies(cookies);
}

function watchAPI(page: Page) {
  const failed: string[] = [];
  const terminalSockets: string[] = [];
  page.on('requestfailed', (r: Request) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) failed.push(`${r.method()} ${r.url()} ${r.failure()?.errorText}`);
  });
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') && r.status() >= 400) failed.push(`${r.request().method()} ${u.pathname} ${r.status()}`);
  });
  page.on('request', (r) => {
    if (/\/api\/(v1\/)?terminal\//.test(r.url())) terminalSockets.push(r.url());
  });
  page.on('websocket', (ws) => {
    if (/\/api\/(v1\/)?terminal\//.test(ws.url())) terminalSockets.push(ws.url());
  });
  return { failed, terminalSockets };
}

test('boots with no failed api call', async ({ page }) => {
  await signIn(page);
  const w = watchAPI(page);
  const apps = page.waitForResponse((r) => r.url().endsWith('/api/v1/fos/desktop/apps'));
  await page.goto(`${desktop}/window`);
  expect((await apps).status()).toBe(200);
  await expect(page.getByRole('navigation', { name: 'Application dock' }).or(page.locator('[aria-label="Application dock"]'))).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  expect(w.failed, w.failed.join('\n')).toEqual([]);
  expect(w.terminalSockets).toEqual([]);
});

test('unmounted apps absent', async ({ page }) => {
  await signIn(page);
  const appsRes = page.waitForResponse((r) => r.url().endsWith('/api/v1/fos/desktop/apps'));
  await page.goto(`${desktop}/window`);
  const body = (await (await appsRes).json()) as { available: boolean; apps: { id: string; shown: boolean }[] };
  expect(body.available).toBe(true);
  const shown = body.apps.filter((a) => a.shown).map((a) => a.id);
  expect(shown.sort()).toEqual(['notes', 'terminal']);
  const dock = page.locator('[aria-label="Application dock"]');
  await expect(dock).toBeVisible({ timeout: 30_000 });
  for (const name of ['CRM', 'Tasks', 'Projects', 'Calendar', 'Agents', 'Knowledge']) {
    await expect(dock.getByText(name, { exact: true })).toHaveCount(0);
  }
  // A deep link to a hidden app opens nothing.
  await page.goto(`${desktop}/window?open=crm`);
  await expect(dock).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.locator('iframe[src*="/crm"]')).toHaveCount(0);
});

test('open=terminal opens the terminal', async ({ page }) => {
  await signIn(page);
  await page.goto(`${desktop}/window?open=terminal`);
  await expect(page.getByText('This terminal runs in Compute.').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
  // The query is read once and dropped from the address.
  await expect.poll(() => new URL(page.url()).search).toBe('');
});

test('unknown open is ignored', async ({ page }) => {
  await signIn(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${desktop}/window?open=${encodeURIComponent('../../etc/passwd')}&app=${encodeURIComponent('<script>')}`);
  await expect(page.locator('[aria-label="Application dock"]')).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('This terminal runs in Compute.')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('browser terminal links to compute', async ({ page }) => {
  await signIn(page);
  const w = watchAPI(page);
  await page.goto(`${desktop}/window?open=terminal`);
  const link = page.getByRole('link', { name: 'Open Compute' }).filter({ visible: true }).first();
  await expect(link).toBeVisible({ timeout: 30_000 });
  expect(await link.getAttribute('href')).toMatch(/\/compute$/);
  await page.waitForLoadState('networkidle');
  expect(w.terminalSockets, 'the desktop opened a host terminal socket').toEqual([]);
});

test('static frames itself only, the API keeps DENY', async ({ request }) => {
  const page = await request.get(`${desktop}/window`);
  expect(page.headers()['x-frame-options']).toBe('SAMEORIGIN');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  const api = await request.get(`${desktop}/api/v1/auth/csrf`);
  expect(api.headers()['x-frame-options']).toBe('DENY');
  // Canopy is reached only on the API's origin.
  const canopy = await request.get(`${desktop}/canopy/api/v1/health`);
  expect(await canopy.text()).not.toContain('canopy_down');
});
