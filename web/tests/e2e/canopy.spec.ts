import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, request as pwRequest, test, type Browser, type BrowserContext } from '@playwright/test';
// @ts-expect-error plain ESM helper without types
import { adminPassword, freePort, startTestServer } from '../../../scripts/fos/test-server.mjs';
import { enrolMfa } from './real-mfa';

// W13-29 and W13-30: Canopy's SPA through FounderOS's /canopy proxy, with a
// real Canopy backend (services/canopy/backend, mix phx.server) on its own
// loopback port and its own database and login made by canopy-db.sh, and a
// throwaway Go server (scripts/fos/test-server.mjs). The browser carries
// X-FOS-Operator the way Electron main adds it to /canopy/** requests from
// FounderOS's own windows (W13-12 proves that half in Electron). Everything
// it creates is dropped afterwards; nothing touches Brody's stack.

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const backend = path.join(repo, 'services/canopy/backend');
const spa = path.join(repo, 'services/canopy/desktop/build');
const PG_BIN = process.env.BUSINESSOS_PG_BIN || '/opt/homebrew/opt/postgresql@18/bin';
const PG_PORT = '25432';

/** The groups the proxy forwards (internal/founderos/canopy AllowedGroups). */
const ALLOWED = new Set(['health', 'workspaces', 'sessions', 'runtimes', 'scrollback', 'live-runs']);
/** Read-only groups the SPA's sidebar polls (ReadOnlyGroups): GET only. */
const READ_ONLY = new Set(['notifications', 'agents']);

type Server = { url: string; stop: () => Promise<void>; logs: string[] };
type Cookie = Parameters<BrowserContext['addCookies']>[0][number];

const suffix = crypto.randomBytes(3).toString('hex');
const role = `fos_w13_cs_app_${suffix}`;
const db = `fos_w13_cs_${suffix}`;
const fosdb = `fos_w13_cs_fos_${suffix}`;
const canopySecret = crypto.randomBytes(32).toString('base64url');
const operatorSecret = crypto.randomBytes(32).toString('base64url');

let server: Server | undefined;
let canopy: ChildProcess | undefined;
const canopyLog: string[] = [];
let workspaceId = '';
let cookies: Cookie[] = [];

// S-H-19: the dev cluster takes passwords once pg-scram has run. The
// superuser's is the test cluster's admin login's (FOS_TEST_DATABASE_URL, else
// the backend .env; unused while the cluster still trusts loopback), and this
// run's login gets its own; both travel as PGPASSWORD, never in argv.
const superPassword: string = adminPassword();
const rolePassword = crypto.randomBytes(18).toString('hex');

async function psql(sql: string) {
  await run(path.join(PG_BIN, 'psql'), ['-h', '127.0.0.1', '-p', PG_PORT, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], {
    env: { ...process.env, PGPASSWORD: superPassword },
  });
}

function pgEnv() {
  return { ...process.env, MIX_ENV: 'dev', PGUSER: role, PGPASSWORD: rolePassword, PGHOST: '127.0.0.1', PGPORT: PG_PORT, CANOPY_DB_NAME: db, MIOSA_API_URL: '', MIOSA_API_KEY: '' };
}

async function until(what: string, ms: number, ok: () => Promise<boolean>) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`timed out waiting for ${what}\n${canopyLog.join('').slice(-3000)}`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(1_500_000);
  expect(fs.existsSync(path.join(spa, 'index.html')), `Canopy's SPA isn't built at ${spa} (make fos-canopy-dev builds it)`).toBe(true);
  const goPort: number = await freePort();
  const canopyPort: number = await freePort();

  // Canopy's database and login, on the test cluster, named for this run.
  // FOS_DB_NAME names a throwaway database, so the CONNECT revoke never
  // touches a real one.
  await psql(`CREATE DATABASE "${fosdb}"`);
  await run(path.join(repo, 'scripts/fos/canopy-db.sh'), [], {
    env: { ...process.env, PGPASSWORD: superPassword, CANOPY_DB_PASSWORD: rolePassword, CANOPY_PG_PORT: PG_PORT, CANOPY_DB_NAME: db, CANOPY_DB_ROLE: role, FOS_DB_NAME: fosdb },
  });
  await run('mix', ['ecto.migrate'], { cwd: backend, env: pgEnv(), timeout: 900_000, maxBuffer: 64 << 20 });

  canopy = spawn('mix', ['phx.server'], {
    cwd: backend,
    env: { ...pgEnv(), PORT: String(canopyPort), CANOPY_SHARED_SECRET: canopySecret, CANOPY_ALLOWED_ORIGINS: `http://127.0.0.1:${goPort}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  canopy.stdout?.on('data', (c) => canopyLog.push(String(c)));
  canopy.stderr?.on('data', (c) => canopyLog.push(String(c)));
  const canopyURL = `http://127.0.0.1:${canopyPort}`;
  await until('Canopy', 600_000, async () => {
    if (canopy?.exitCode !== null) throw new Error(`Canopy exited ${canopy?.exitCode}\n${canopyLog.join('').slice(-3000)}`);
    const r = await fetch(`${canopyURL}/api/v1/health`, { headers: { 'x-canopy-secret': canopySecret } });
    return r.ok;
  });
  // RequireSharedSecret: nothing answers without the secret.
  expect((await fetch(`${canopyURL}/api/v1/health`)).status).toBe(401);

  const upstream = fs.readFileSync(path.join(repo, 'services/canopy/UPSTREAM'), 'utf8');
  server = (await startTestServer({
    port: goPort,
    prefix: 'fos_w13_cs',
    env: {
      CANOPY_URL: canopyURL,
      CANOPY_SHARED_SECRET: canopySecret,
      FOS_CANOPY_SPA_DIR: spa,
      FOS_CANOPY_VERSION: /sha=([0-9a-f]{40})/.exec(upstream)?.[1] ?? '',
      FOS_OPERATOR_SECRET: operatorSecret,
    },
  })) as Server;

  // The install's first account is its operator; it makes a workspace and
  // attaches Canopy to it, in operator mode.
  const api = await pwRequest.newContext({ baseURL: server.url });
  const csrf = ((await (await api.get('/api/v1/auth/csrf')).json()) as { csrf_token: string }).csrf_token;
  const h = { 'X-CSRF-Token': csrf };
  const up = await api.post('/api/v1/auth/sign-up/email', { headers: h, data: { email: 'canopy-owner@w13.test', password: 'w13-canopy-Passw0rd!', name: 'Canopy Owner' } });
  expect(up.status(), await up.text()).toBeLessThan(300);
  // W01-SEC-06b: an owner sets up two-step sign-in before any workspace route.
  await enrolMfa(api, h);
  const ws = await api.post('/api/v1/workspaces', { headers: h, data: { name: 'Canopy test' } });
  expect(ws.status(), await ws.text()).toBeLessThan(300);
  const wsBody = (await ws.json()) as { id?: string; workspace?: { id: string } };
  workspaceId = wsBody.id ?? wsBody.workspace?.id ?? '';
  expect(workspaceId).toMatch(/^[0-9a-f-]{36}$/);
  const attach = await api.post('/api/v1/fos/canopy/instance', {
    headers: { ...h, 'X-Workspace-ID': workspaceId, 'X-FOS-Operator': operatorSecret, 'Idempotency-Key': crypto.randomUUID() },
  });
  expect(attach.status(), await attach.text()).toBe(201);
  const status = await api.get('/api/v1/fos/canopy/status', { headers: { 'X-Workspace-ID': workspaceId, 'X-FOS-Operator': operatorSecret } });
  expect(((await status.json()) as { state: string }).state).toBe('ready');
  cookies = (await api.storageState()).cookies as Cookie[];
  await api.dispose();
});

test.afterAll(async () => {
  await server?.stop();
  if (canopy && canopy.exitCode === null) {
    canopy.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 2000));
    if (canopy.exitCode === null) canopy.kill('SIGKILL');
  }
  for (const sql of [`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`, `DROP DATABASE IF EXISTS "${fosdb}" WITH (FORCE)`, `DROP ROLE IF EXISTS "${role}"`]) {
    await psql(sql).catch(() => undefined);
  }
});

/** A browser context as Electron's Canopy window: the session, and the operator header main adds. */
async function canopyWindow(browser: Browser) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'X-FOS-Operator': operatorSecret } });
  await context.addCookies(cookies);
  await context.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return context;
}

test('opens signed in', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await canopyWindow(browser);
  const page = await context.newPage();
  await page.goto(`${server!.url}/canopy/?ws=${workspaceId}`, { waitUntil: 'load' });
  await page.waitForTimeout(5000); // Canopy keeps its socket and polls open, so the network never idles
  const u = new URL(page.url());
  expect(u.pathname.startsWith('/canopy/'), page.url()).toBe(true);
  expect(u.pathname).not.toContain('login');
  expect(await page.title()).not.toBe('');
  await expect(page.locator('body')).not.toBeEmpty();
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  // The same window without the operator header (a browser tab) gets nothing.
  const tab = await browser.newContext();
  await tab.addCookies(cookies);
  const res = await tab.request.get(`${server!.url}/canopy/api/v1/health`, { headers: { 'X-Workspace-ID': workspaceId } });
  expect(res.status()).toBe(403);
  await tab.close();
  await context.close();
});

test('no call outside the allow-list', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await canopyWindow(browser);
  const page = await context.newPage();
  const calls: string[] = [];
  const refused: string[] = [];
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p.startsWith('/canopy/api/') || p.startsWith('/canopy/socket')) calls.push(`${r.method()} ${p}`);
  });
  page.on('websocket', (ws) => calls.push(`WS ${new URL(ws.url()).pathname}`));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', async (r) => {
    const p = new URL(r.url()).pathname;
    if (!p.startsWith('/canopy/api/')) return;
    if (r.status() === 404 || r.status() === 403) {
      const body = await r.text().catch(() => '');
      if (/"code":"(not_found|keys_in_connections|cross_site|not_operator)"/.test(body)) refused.push(`${r.request().method()} ${p} ${r.status()}`);
    }
  });
  await page.goto(`${server!.url}/canopy/?ws=${workspaceId}`, { waitUntil: 'load' });
  await page.waitForTimeout(5000);
  // Walk the SPA the way a person starts: the welcome step, then Sessions
  // and a new session with its terminal, where the SPA offers them.
  const name = page.getByPlaceholder(/name|call you/i).first();
  if (await name.isVisible({ timeout: 2000 }).catch(() => false)) {
    await name.fill('Brody').catch(() => undefined);
    await page.getByRole('button', { name: /get started/i }).first().click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(2000);
  }
  await page.goto(`${server!.url}/canopy/sessions`, { waitUntil: 'load' });
  await page.waitForTimeout(3000);
  const newSession = page.getByRole('button', { name: /new session/i }).first();
  if (await newSession.isVisible({ timeout: 2000 }).catch(() => false)) {
    await newSession.click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
  }
  await page.waitForTimeout(3000);
  console.log(`canopy: ${calls.length} calls\n${[...new Set(calls)].sort().join('\n')}`);
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) {
    const [, p] = c.split(' ');
    if (p.startsWith('/canopy/socket')) {
      expect(p).toBe('/canopy/socket/websocket');
      continue;
    }
    const group = p.replace(/^\/canopy\/api\/v1\//, '').split('/')[0];
    const ok = ALLOWED.has(group) || (READ_ONLY.has(group) && c.startsWith('GET '));
    expect(ok, `${c} is outside the allow-list`).toBe(true);
  }
  expect(refused, refused.join('\n')).toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
  await context.close();
});
