import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';
// @ts-expect-error plain ESM helper without types
import { startTestServer } from '../../../scripts/fos/test-server.mjs';
import { NOT_LANDED_ROUTES } from './fixtures';
import { totp } from './real-mfa';

// W15-04: the Go server serves web/dist (FOS_WEB_DIR) under its own headers
// and W01-SEC-05c's policy. Here a real Go server (a throwaway database, its
// own Redis, every fake on: scripts/fos/test-server.mjs) serves a production
// build of this checkout, and a signed-in owner opens every route in the
// route tree: each renders, with no securitypolicyviolation, no uncaught
// error and no console error. The API is the page's own origin (the meta
// webserve adds), so nothing here is mocked.
//
// FOS_GO_WEB_DIR reuses a build; otherwise one is made in a temp folder
// (never web/dist, which a running `make fos-app` may be serving).

const run = promisify(execFile);

const webRoot = path.resolve(import.meta.dirname, '../..');
const routesDir = path.join(webRoot, 'src/app/routes');

/** Values for params a route validates; the rest get an id that matches nothing (that route's not-found state). */
const PARAMS: Record<string, string> = { by: 'agent', key: '~' };

/** web/src/app/routes as URLs, with each $param filled (TanStack file routes). */
function routeTree(): string[] {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.tsx')) {
        const rel = path.relative(routesDir, p).replace(/\.tsx$/, '');
        const segs = rel
          .split(path.sep)
          .flatMap((s) => s.split('.'))
          .filter((s) => !['__root', 'index', 'route'].includes(s))
          .map((s) => (s.startsWith('$') ? (PARAMS[s.slice(1)] ?? `p-${s.slice(1)}`) : s));
        out.add(`/${segs.join('/')}`);
      }
    }
  };
  walk(routesDir);
  return [...out].sort();
}

interface Server {
  url: string;
  logs: string[];
  stop: () => Promise<void>;
}

let server: Server | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  let webDir = process.env.FOS_GO_WEB_DIR;
  if (!webDir) {
    webDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fos-go-served-')), 'dist');
    await run('npx', ['vite', 'build', '--outDir', webDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: webRoot, timeout: 600_000, maxBuffer: 32 << 20 });
  }
  server = (await startTestServer({ webDir, prefix: 'fos_p1shell_gs' })) as Server;
});

test.afterAll(async () => {
  await server?.stop();
});

/** Console errors that aren't the page's fault: the 404s of routes that land later, and of the filled-in $param ids. */
function allowed(msg: ConsoleMessage, paramRoute: boolean): boolean {
  if (!/Failed to load resource: the server responded with a status of 404/.test(msg.text())) return false;
  const url = new URL(msg.location().url || 'http://x/');
  return NOT_LANDED_ROUTES.includes(url.pathname) || paramRoute;
}

async function watch(page: Page) {
  const errors: string[] = [];
  let paramRoute = false;
  page.on('console', (m) => {
    if (m.type() === 'error' && !allowed(m, paramRoute)) errors.push(`${page.url()}: ${m.text()} ${m.location().url}`);
  });
  page.on('pageerror', (e) => errors.push(`${page.url()}: uncaught ${e.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}:${e.columnNumber}`);
    });
  });
  return {
    errors,
    setParam: (v: boolean) => {
      paramRoute = v;
    },
    csp: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

test('every route renders from the Go-served build with no CSP violation and no console error', async ({ browser }) => {
  test.setTimeout(600_000);
  const base = server!.url;
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  const w = await watch(page);

  // The page and its policy come from Go.
  const res = await page.goto('/register');
  expect(res!.headers()['content-type']).toContain('text/html');
  expect(res!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(res!.headers()['cross-origin-embedder-policy']).toBeUndefined();

  // The first owner signs up through the page (same origin, upstream's cookies).
  await page.getByLabel('Name').fill('Go Served');
  await page.getByLabel('Email').fill('owner@go-served.test');
  await page.getByLabel('Password').fill('Go-Served-pass-1!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/register'), { timeout: 60_000 });
  const cookies = await context.cookies(base);
  expect(cookies.map((c) => c.name)).toContain('better-auth.session_token');
  // W01-SEC-06b (D26): an owner sets up two-step sign-in before any
  // workspace screen. The setup key goes into a TOTP computed here, as an
  // authenticator app would. Upstream makes the default workspace a moment
  // after sign-up (a goroutine), so the frame can ask a workspace route once
  // before the account is an owner on the MFA check, and the server answers
  // 403 mfa_required; the frame then opens /mfa. Those 403s count only here,
  // before the code is set up, and only on workspace routes.
  await page.waitForURL((u) => u.pathname === '/mfa', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Set up' }).click();
  const key = (await page.getByTestId('mfa-setup-key').textContent())!.replace(/\s+/g, '');
  await page.getByLabel(/digit 1 of 6/).click();
  await page.keyboard.type(totp(key));
  await page.getByRole('checkbox', { name: 'I saved my recovery codes' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((u) => u.pathname !== '/mfa', { timeout: 30_000 });
  const beforeMfa = w.errors.splice(0);
  expect(
    beforeMfa.every((e) => / 400 \(Bad Request\)/.test(e) || / 403 \(Forbidden\) \S+\/api\/v1\/fos\//.test(e)),
    beforeMfa.join('\n'),
  ).toBe(true);
  // The first load after sign-up asks a workspace route before the app has
  // picked the new workspace (workspace_required 400s, seen in P0's smoke
  // too, and not this item's). Errors count from once the workspace is set.
  await page.waitForFunction(() => Boolean(localStorage.getItem('fos-workspace-id')), null, { timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  const beforeWorkspace = w.errors.splice(0);
  expect(beforeWorkspace.every((e) => / 400 \(Bad Request\)/.test(e)), beforeWorkspace.join('\n')).toBe(true);

  const routes = routeTree();
  expect(routes.length).toBeGreaterThan(40);
  const rendered: string[] = [];
  for (const route of routes) {
    w.setParam(route.includes('/p-') || route.startsWith('/usage/spend/'));
    await page.goto(route);
    // Frameless routes (sign-in pages, /welcome, /join, /connect) have no page slot; the app frame's routes do.
    await expect(page.locator('#root')).not.toBeEmpty();
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    expect(await w.csp(), `${route}: CSP violations`).toEqual([]);
    rendered.push(new URL(page.url()).pathname);
    // A person, not a crawler: upstream's limiter allows 20 API calls a second
    // per IP (burst 40), and each full load here makes about 25.
    await page.waitForTimeout(1500);
  }
  expect(w.errors, w.errors.join('\n')).toEqual([]);
  console.log(`go-served: ${routes.length} routes rendered from ${base} (landed on ${new Set(rendered).size} distinct paths; ${beforeMfa.length} errors before two-step sign-in was set up, ${beforeWorkspace.length} workspace_required 400s before the workspace was picked)`);
  await context.close();
});
