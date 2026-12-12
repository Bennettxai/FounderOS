// W15-08: the first-run server address, hidden (FOS_HIDE_WINDOW=1). An app
// opened from Finder has no environment, so the window's /connect page is
// where it learns a hosted server's address: window.fos.server.{get,set,test}
// in main, the address kept in <userData>/server.json (0600).
//
// The development build runs as the packaged one does (D9: the page comes
// from the server; FOS_WEB_MODE=server with FOS_RENDERER_DIR, the web build
// /connect is served from), on a production build of web/ made for the run
// (never web/dist). FOS_DEFAULT_API_URL points the default at a closed port,
// so no test ever loads a real local stack on :8801. The "servers" are static
// servers of the same build, which answer /health and / as the Go server's
// web build does for the start-up check.

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { launch, serveStatic, tempDir, type Served } from "./helpers";
import { webDist } from "./packaged/server";

test.describe.configure({ mode: "serial" });

async function closedPort(): Promise<string> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return `http://127.0.0.1:${port}`;
}

type Diag = { webTarget(): { kind: string; baseUrl: string }; mainWindowId(): number | null };

function webTarget(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.webTarget());
}

function mainUrl(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ BrowserWindow }) => {
    const id = (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.mainWindowId();
    const w = id === null ? null : BrowserWindow.fromId(id);
    return w ? w.webContents.getURL() : "";
  });
}

async function mainPage(app: ElectronApplication) {
  await expect.poll(() => mainUrl(app), { timeout: 30_000 }).not.toBe("");
  const url = await mainUrl(app);
  for (const w of app.windows()) if (w.url() === url) return w;
  return app.firstWindow();
}

async function env(extra: Record<string, string> = {}) {
  return {
    FOS_RENDERER_DIR: await webDist(),
    FOS_WEB_MODE: "server",
    FOUNDEROS_API_URL: "", // no env, as when opened from Finder
    FOS_DEFAULT_API_URL: await closedPort(),
    ...extra,
  };
}

let server: Served | undefined;
let other: Served | undefined;
test.beforeAll(async () => {
  test.setTimeout(900_000);
  const dist = await webDist();
  server = await serveStatic(dist);
  other = await serveStatic(dist);
});
test.afterAll(async () => {
  await server?.close();
  await other?.close();
});

test("no env and no file: /connect, with the default address and the form", async () => {
  test.setTimeout(300_000);
  const e = await env();
  const { app, logs } = await launch(e);
  try {
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    const page = await mainPage(app);
    await expect(page.getByTestId("connect-page")).toHaveAttribute("data-reason", "unreachable");
    await expect(page.getByTestId("connect-server")).toHaveText(e.FOS_DEFAULT_API_URL);
    await expect(page.getByTestId("connect-address-source")).toHaveText(/The default/);
    await expect(page.getByTestId("connect-address-input")).toHaveValue(e.FOS_DEFAULT_API_URL);
    const info = await page.evaluate(() => (globalThis as unknown as { fos: { server: { get(): Promise<unknown> } } }).fos.server.get());
    expect(info).toEqual({ url: e.FOS_DEFAULT_API_URL, source: "default", defaultUrl: e.FOS_DEFAULT_API_URL });
  } catch (err) {
    console.log(logs.join(""));
    throw err;
  } finally {
    await app.close();
  }
});

test("http://example.com is refused, by the form and by the bridge, and nothing is saved", async () => {
  test.setTimeout(300_000);
  const { app, userData, logs } = await launch(await env());
  try {
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    const page = await mainPage(app);
    await page.getByTestId("connect-address-input").fill("http://example.com");
    await page.getByTestId("connect-address-save").click();
    await expect(page.getByTestId("connect-address-error")).toHaveText(/Use https:\/\/ for a server on another machine/);
    await page.getByTestId("connect-address-test").click();
    await expect(page.getByTestId("connect-address-error")).toHaveText(/Use https:\/\//);
    const results = await page.evaluate(async () => {
      const s = (globalThis as unknown as { fos: { server: { set(u: string): Promise<{ ok: boolean }> } } }).fos.server;
      return Promise.all(["http://example.com", "ftp://example.com", "javascript:alert(1)", "https://u:p@example.com"].map((u) => s.set(u)));
    });
    expect(results.map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(fs.existsSync(path.join(userData, "server.json"))).toBe(false);
    expect(await mainUrl(app)).toMatch(/^app:\/\/localhost\/connect\?/);
  } catch (err) {
    console.log(logs.join(""));
    throw err;
  } finally {
    await app.close();
  }
});

test("Test, then Save: a loopback server's URL is kept (0600) and loads; a fresh launch uses it", async () => {
  test.setTimeout(300_000);
  const url = server!.url.replace(/\/$/, "");
  const userData = tempDir("profile");
  const first = await launch(await env(), { userData });
  try {
    const app = first.app;
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    const page = await mainPage(app);
    await page.getByTestId("connect-address-input").fill(url);
    await page.getByTestId("connect-address-test").click();
    await expect(page.getByTestId("connect-address-note")).toHaveText(`FounderOS answered at ${url}.`);
    await page.getByTestId("connect-address-save").click();
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toBe(`${url}/`);
    expect(await webTarget(app)).toEqual({ kind: "server", baseUrl: `${url}/` });
    const file = path.join(userData, "server.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).url).toBe(url);
    // The page loaded from the server has the server's address as its API.
    const served = await mainPage(app);
    await expect.poll(() => served.evaluate(() => (globalThis as unknown as { fos: { apiUrl: string } }).fos.apiUrl)).toBe(url);
  } catch (err) {
    console.log(first.logs.join(""));
    throw err;
  } finally {
    await first.app.close();
  }
  // Opened again with no env: the saved address, straight away.
  const second = await launch(await env(), { userData });
  try {
    await expect.poll(() => mainUrl(second.app), { timeout: 30_000 }).toBe(`${url}/`);
    expect(await webTarget(second.app)).toEqual({ kind: "server", baseUrl: `${url}/` });
  } catch (err) {
    console.log(second.logs.join(""));
    throw err;
  } finally {
    await second.app.close();
  }
});

test("FOUNDEROS_API_URL wins over the saved address, and saving says so", async () => {
  test.setTimeout(300_000);
  const saved = server!.url.replace(/\/$/, "");
  const fromEnv = other!.url.replace(/\/$/, "");
  const userData = tempDir("profile");
  fs.writeFileSync(path.join(userData, "server.json"), JSON.stringify({ url: saved }), { mode: 0o600 });
  const { app, logs } = await launch(await env({ FOUNDEROS_API_URL: fromEnv }), { userData });
  try {
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toBe(`${fromEnv}/`);
    expect(await webTarget(app)).toEqual({ kind: "server", baseUrl: `${fromEnv}/` });
    const page = await mainPage(app);
    const [info, set] = await page.evaluate(async (u) => {
      const s = (globalThis as unknown as { fos: { server: { get(): Promise<unknown>; set(u: string): Promise<unknown> } } }).fos.server;
      return [await s.get(), await s.set(u)];
    }, saved);
    expect(info).toMatchObject({ url: fromEnv, source: "env" });
    expect(set).toEqual({ ok: true, url: saved, active: fromEnv, envWins: true });
    expect(await mainUrl(app)).toBe(`${fromEnv}/`);
  } catch (err) {
    console.log(logs.join(""));
    throw err;
  } finally {
    await app.close();
  }
});
