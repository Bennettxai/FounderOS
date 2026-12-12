// Packaged-app smoke test (SPEC X32). Launches the FounderOS.app that
// `npm run make` built (out/FounderOS-<platform>-<arch>, or FOS_PACKAGED_APP)
// with Playwright's _electron.launch and FOS_HIDE_WINDOW=1, so no window is
// ever shown (SPEC §6.15).
//
// FounderOS 2.1 (D9, W02-19): the app loads the web app from the server at
// FOUNDEROS_API_URL, and app://localhost serves only the "can't reach your
// server" page. d9.spec.ts and signin.spec.ts cover a real Go server; here:
// 1. Against a stand-in API with no web build, the app shows /connect
//    (no_web) over app://, and passes the runtime FOUNDEROS_API_URL on.
// 2. app:// serves /connect and the build's files, and nothing else.
// 3. better-sqlite3 and node-pty load from the packaged asar.
// 4. With FOUNDEROS_ENABLE_LOCAL_BACKEND=1 the bundled engine runs with auth
//    on, the local server says why it cannot start (no Postgres), /connect
//    says so too, and both are gone after quit.
// 5. Opt-in (FOS_PACKAGED_DEV_API=1): with the default API URL, the running
//    dev stack serves the packaged app's page. Off by default: it would load
//    the developer's own server.
//
// Each launch gets a temporary profile and home folder. Playwright needs
// Node's inspector, which the shipped build's fuses turn off (W01-SEC-05h),
// so the app launched here is a clone with only that fuse back on
// (test-copy.ts); fuses.spec.ts checks the shipped binary.

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { inspectableCopy } from "./test-copy";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { interceptFileChoosers } from "../file-chooser";

const desktopDir = path.resolve(__dirname, "../../..");
const target = `${process.platform}-${process.arch}`;
const appBundle =
  process.env.FOS_PACKAGED_APP ||
  path.join(desktopDir, "out", `FounderOS-${target}`, "FounderOS.app");
const shippedExecutable = path.join(appBundle, "Contents", "MacOS", "FounderOS");
let executable = shippedExecutable;
const resourcesDir = path.join(appBundle, "Contents", "Resources");
const DEV_API = "http://127.0.0.1:8801";

test.beforeAll(async () => {
  if (!fs.existsSync(shippedExecutable)) {
    throw new Error(`No packaged app at ${appBundle}. Build it with npm run make (or npm run package).`);
  }
  executable = await inspectableCopy(appBundle);
});

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `fos-pkg-${prefix}-`));
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface Seen {
  method: string;
  path: string;
  origin: string;
}

// A stand-in FounderOS API: /health answers 200, everything else 401 (no
// session), with the CORS answers the Go backend gives app://localhost.
async function stubApi(): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const origin = String(req.headers.origin || "");
    seen.push({ method: req.method || "", path: (req.url || "").split("?")[0], origin });
    if (origin === "app://localhost") {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", String(req.headers["access-control-request-headers"] || ""));
      res.writeHead(204).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/health") {
      res.writeHead(200).end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(401).end(JSON.stringify({ error: "unauthorized" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function launch(env: Record<string, string>): Promise<{
  app: ElectronApplication;
  userData: string;
  logs: string[];
}> {
  const userData = tempDir("profile");
  const home = tempDir("home");
  const baseEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    // The test decides these; inherited values would hide what it checks.
    if (
      key.startsWith("FOUNDEROS_") ||
      key.startsWith("OPTIMAL_") ||
      ["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "DATABASE_URL", "CONNECTOR_KEY", "ELECTRON_RUN_AS_NODE"].includes(key)
    ) {
      continue;
    }
    baseEnv[key] = value;
  }
  const app = await electron.launch({
    executablePath: executable,
    args: [],
    env: {
      ...baseEnv,
      FOUNDEROS_USER_DATA_DIR: userData,
      FOUNDEROS_HOME: home,
      FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1",
      FOS_HIDE_WINDOW: "1",
      ...env,
    },
  });
  const logs: string[] = [];
  app.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  // Never the native file picker on the owner's screen (file-chooser.ts).
  interceptFileChoosers(app);
  return { app, userData, logs };
}

interface Bridge {
  fos?: { apiUrl?: string };
}

// FounderOS 2.1 (W01-SEC-05a): the page has no window.electron, so the local
// server's status is read from the main process's diagnostics instead.
interface MainDiagnostics {
  backendStatus(): { mode: string; state: string; reason?: string; url: string } | null;
}

// The window reloads once a local server answers (src/main/index.ts), which
// destroys a page.evaluate in flight; such a call is retried after the load.
async function settled<T>(window: Page, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 5 || !/context was destroyed|navigat/i.test(String(error))) throw error;
      await window.waitForLoadState("domcontentloaded");
    }
  }
}

function bridge(window: Page, app: ElectronApplication) {
  const status = async () => {
    const s = await app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: MainDiagnostics }).__fosMainDiagnostics.backendStatus());
    if (!s) throw new Error("no backend status yet");
    return s;
  };
  return {
    apiUrl: () => settled(window, () => window.evaluate(() => (globalThis as unknown as Bridge).fos?.apiUrl)),
    backendUrl: async () => (await status()).url,
    backendStatus: status,
  };
}

async function healthStatus(url: string, key?: string): Promise<number> {
  try {
    const res = await fetch(`${url}/api/health`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(1500),
    });
    return res.status;
  } catch {
    return 0;
  }
}

test("the package carries the web app, the local server and the engine for its target only", () => {
  const server = path.join(resourcesDir, "bin", target, "founderos-server");
  expect(fs.statSync(server).mode & 0o111, "founderos-server is executable").not.toBe(0);
  expect(fs.existsSync(path.join(resourcesDir, "engine", target, "bin", "optimal"))).toBe(true);
  expect(fs.readdirSync(path.join(resourcesDir, "bin"))).toEqual([target]);
  expect(fs.readdirSync(path.join(resourcesDir, "engine"))).toEqual([target]);
  expect(fs.existsSync(path.join(resourcesDir, "app.asar"))).toBe(true);
  expect(fs.existsSync(path.join(resourcesDir, "bin", target, "businessos-server"))).toBe(false);
});

test("against a server with no web build, the packaged app shows /connect over app:// and passes FOUNDEROS_API_URL on", async () => {
  const api = await stubApi();
  const { app, userData, logs } = await launch({ FOUNDEROS_API_URL: api.url });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    await expect(window).toHaveTitle(/FounderOS/);
    // D9: the stand-in answers /health but serves no page, so the window
    // shows "Your server isn't serving FounderOS" from the package's build.
    await expect(window.getByTestId("connect-page")).toHaveAttribute("data-reason", "no_web");
    expect(window.url()).toMatch(/^app:\/\/localhost\/connect\?/);

    const main = await app.evaluate(({ app: electronApp, BrowserWindow }) => ({
      name: electronApp.getName(),
      isPackaged: electronApp.isPackaged,
      userData: electronApp.getPath("userData"),
      // FOS_HIDE_WINDOW=1: nothing is ever shown.
      visible: BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    }));
    expect(main).toMatchObject({ name: "FounderOS", isPackaged: true, userData, visible: false });
    // W01-SEC-05a: no window.electron in the packaged app either.
    expect(await window.evaluate(() => typeof (globalThis as Record<string, unknown>).electron)).toBe("undefined");

    const b = bridge(window, app);
    expect(await b.apiUrl()).toBe(api.url);
    expect(await b.backendUrl()).toBe(api.url);
    expect(await b.backendStatus()).toMatchObject({ mode: "external", state: "ready", url: api.url });

    // Main checked the stand-in (GET /health, then GET /); the web app never
    // ran (no session check), since /connect calls no API. (Upstream's main-
    // process sync engine still polls /api/<table>/sync, which the real
    // server's route firewall answers 404.)
    expect(api.seen.map((r) => r.path)).toEqual(expect.arrayContaining(["/health", "/"]));
    expect(api.seen.filter((r) => r.path.startsWith("/api/v1/")), JSON.stringify(api.seen)).toEqual([]);
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await api.close();
  }
});

test("app:// serves only /connect and the build's files (D9)", async () => {
  const api = await stubApi();
  const { app, logs } = await launch({ FOUNDEROS_API_URL: api.url });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    await expect(window.getByTestId("connect-page")).toBeVisible();
    const probe = await window.evaluate(async () => {
      const connect = await fetch("/connect?reason=unreachable");
      const index = await fetch("/index.html");
      const deep = await fetch("/studio/some/deep/route");
      const settings = await fetch("/settings");
      const root = await fetch("/");
      return { connect: connect.status, html: await connect.text(), index: index.status, deep: deep.status, settings: settings.status, root: root.status };
    });
    expect(probe.connect).toBe(200);
    expect(probe.html).toContain('<div id="root">');
    expect(probe.index).toBe(200);
    // Any other app route would run the app on app://, off the server's origin.
    expect({ deep: probe.deep, settings: probe.settings, root: probe.root }).toEqual({ deep: 404, settings: 404, root: 404 });
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await api.close();
  }
});

test("native modules load in the packaged app", async () => {
  const api = await stubApi();
  const { app, userData, logs } = await launch({ FOUNDEROS_API_URL: api.url });
  try {
    await app.firstWindow();
    const native = await app.evaluate(({ app: electronApp }) => {
      const { createRequire } = process.mainModule!.require("node:module");
      const load = createRequire(`${electronApp.getAppPath()}/package.json`);
      const Database = load("better-sqlite3");
      const db = new Database(":memory:");
      const sqlite = db.prepare("select sqlite_version() as v").get().v as string;
      db.close();
      const pty = load("node-pty");
      const shell = pty.spawn("/bin/sh", [], { cols: 80, rows: 24 });
      const ptyPid = shell.pid as number;
      shell.kill();
      return { sqlite, ptyPid, appPath: electronApp.getAppPath(), abi: process.versions.modules };
    });
    expect(native.appPath).toMatch(/app\.asar$/);
    expect(native.sqlite).toMatch(/^3\./);
    expect(native.ptyPid).toBeGreaterThan(0);
    // The app's own local database opened.
    await expect.poll(() => fs.existsSync(path.join(userData, "founderos.db"))).toBe(true);
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await api.close();
  }
});

test("local server mode: the engine runs with auth on, and a missing Postgres is reported", async () => {
  const apiPort = await freePort();
  const dbPort = await freePort(); // nothing listens here
  const { app, userData, logs } = await launch({
    FOUNDEROS_ENABLE_LOCAL_BACKEND: "1",
    FOUNDEROS_API_URL: `http://127.0.0.1:${apiPort}`,
    DATABASE_URL: `postgres://fos:smoke-password@127.0.0.1:${dbPort}/fos`,
  });
  let engineUrl = "";
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    const b = bridge(window, app);
    await expect
      .poll(async () => (await b.backendStatus()).state, { timeout: 90_000 })
      .toBe("failed");
    const status = await b.backendStatus();
    expect(status.mode).toBe("sidecar");
    expect(status.reason).toContain(`nothing answers at 127.0.0.1:${dbPort}`);
    expect(status.reason).not.toContain("smoke-password");
    // The window says so too: /connect with the server's reason (W02-19).
    await expect(window.getByTestId("connect-error")).toContainText(`nothing answers at 127.0.0.1:${dbPort}`, { timeout: 30_000 });
    expect(window.url()).toMatch(/^app:\/\/localhost\/connect\?/);

    // The bundled engine started first, on its own port, with auth required.
    engineUrl = await app.evaluate(() => process.env.OPTIMAL_ENGINE_URL || "");
    expect(engineUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const keyFile = path.join(userData, "optimal-engine", "bootstrap_key");
    const key = fs.readFileSync(keyFile, "utf8").trim();
    expect(key).toMatch(/^oe_[0-9a-f]{24}_[0-9a-f]{48}$/);
    expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(await healthStatus(engineUrl)).toBe(401);
    expect(await healthStatus(engineUrl, key)).toBe(200);
    // The key stays out of the app's own environment (terminals inherit it).
    const leaked = await app.evaluate(() => Object.entries(process.env).filter(([, v]) => v && v.startsWith("oe_")).map(([k]) => k));
    expect(leaked).toEqual([]);
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
  }
  // Quitting stops the engine instead of leaving it running.
  if (engineUrl) {
    await expect.poll(() => healthStatus(engineUrl), { timeout: 20_000 }).toBe(0);
  }
});

// Opt-in: runs the bundled Go server for real. FOS_PACKAGED_DATABASE_URL must
// name a disposable Postgres database (the server migrates it at boot).
test("local server mode with Postgres: the bundled Go server serves the web app", async () => {
  const databaseUrl = process.env.FOS_PACKAGED_DATABASE_URL;
  test.skip(!databaseUrl, "set FOS_PACKAGED_DATABASE_URL to a disposable Postgres database to run the local server");
  test.setTimeout(240_000);
  const apiUrl = `http://127.0.0.1:${await freePort()}`;
  const { app, logs } = await launch({
    FOUNDEROS_ENABLE_LOCAL_BACKEND: "1",
    FOUNDEROS_API_URL: apiUrl,
    DATABASE_URL: databaseUrl as string,
  });
  let engineUrl = "";
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    const b = bridge(window, app);
    await expect
      .poll(async () => (await b.backendStatus()).state, { timeout: 180_000 })
      .toMatch(/^(ready|failed)$/);
    const status = await b.backendStatus();
    expect(status, status.reason).toMatchObject({ mode: "sidecar", state: "ready", url: apiUrl });
    expect((await fetch(`${apiUrl}/health`)).status).toBe(200);
    engineUrl = await app.evaluate(() => process.env.OPTIMAL_ENGINE_URL || "");
    expect(engineUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    // The window loads the web app from the local server once it answers
    // (D9: the server serves the package's build, FOS_WEB_DIR), and shows Sign in.
    await expect.poll(() => window.url(), { timeout: 60_000 }).toMatch(new RegExp(`^${apiUrl}/`));
    expect(await b.apiUrl()).toBe(apiUrl);
    await expect(window.getByRole("heading", { name: "Sign in" })).toBeVisible({ timeout: 30_000 });
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
  }
  await expect.poll(async () => (await fetch(`${apiUrl}/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(0);
  if (engineUrl) await expect.poll(() => healthStatus(engineUrl), { timeout: 20_000 }).toBe(0);
});

test("with the default API URL the packaged app loads the dev stack's page (opt-in)", async () => {
  // Opt-in: this loads the developer's own server (D9), so it never runs by default.
  test.skip(process.env.FOS_PACKAGED_DEV_API !== "1", "set FOS_PACKAGED_DEV_API=1 to run against the dev stack on :8801");
  const devUp = (await fetch(`${DEV_API}/health`, { signal: AbortSignal.timeout(1500) }).catch(() => null))?.ok === true;
  test.skip(!devUp, `the dev API at ${DEV_API} is not running (make fos-dev)`);
  const { app, logs } = await launch({});
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    const b = bridge(window, app);
    expect(await b.apiUrl()).toBe(DEV_API);
    // D9: the page is the dev server's own (it must run with FOS_WEB_DIR,
    // make fos-app), so the session check is same-origin.
    await expect(window.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect(window.url()).toMatch(new RegExp(`^${DEV_API}/`));
    const probe = await window.evaluate(async (api) => {
      const res = await fetch(`${api}/api/v1/auth/session`, { credentials: "include" });
      return { status: res.status, body: await res.json() };
    }, DEV_API);
    expect(probe).toEqual({ status: 200, body: { session: null, user: null } });
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
  }
});
