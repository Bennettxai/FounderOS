// S-E-02 and S-E-03 (S §6, THREAT-MODEL.md §8 E2 and E3), in the live
// process: a local browser view as C's browser_local host makes it
// (createLocalBrowserView, through main's diagnostics global) on
// persist:fos-local-browser.
//
// Hidden window, temporary profile and home (helpers.launch). Three loopback
// servers stand in for the world: a fake FounderOS API (FOUNDEROS_API_URL),
// the web app (FOS_WEB_URL, the static fixture) and an ordinary site the
// view loads. The API and the web app count every request they get, so
// "cancelled" means the server never saw it, not just that the page got an
// error. Nothing here opens outside the app or shows a dialog: the one
// download is cancelled because the window is hidden, and the only link that
// would leave the app is mailto:, which no test clicks.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { fixtureDir, launch, serveStatic } from "./helpers";

test.setTimeout(120_000);

interface Counting {
  url: string;
  hits: () => Array<{ path: string; headers: http.IncomingHttpHeaders }>;
  close: () => Promise<void>;
}

// A loopback server that records each request and answers with `body`.
async function countingServer(body: (pathname: string) => { type: string; text: string; headers?: Record<string, string> }): Promise<Counting> {
  const seen: Array<{ path: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || "/", "http://x").pathname;
    seen.push({ path: pathname, headers: req.headers });
    const b = body(pathname);
    res.writeHead(200, { "Content-Type": b.type, "Access-Control-Allow-Origin": "*", ...(b.headers ?? {}) });
    res.end(b.text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    hits: () => seen.slice(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Local site</title><a id="dl" href="/file.bin" download="fos-s22-download-canary.bin">Download</a>`;

function site(): Promise<Counting> {
  return countingServer((p) => {
    if (p === "/file.bin") return { type: "application/octet-stream", text: "canary", headers: { "Content-Disposition": 'attachment; filename="fos-s22-download-canary.bin"' } };
    return { type: "text/html; charset=utf-8", text: PAGE.replace("Local site", `Local site ${p}`) };
  });
}

type Diag = {
  localBrowser: {
    partition: string;
    events(): Array<{ kind: string; detail: string }>;
    open(url: string): Promise<number>;
    navigate(id: number, url: string): boolean;
    close(id: number): void;
  };
};

function openView(app: ElectronApplication, url: string): Promise<number> {
  return app.evaluate((_e, u) => ((globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.localBrowser.open(u)), url);
}

function inView<T>(app: ElectronApplication, id: number, js: string): Promise<T> {
  return app.evaluate(({ webContents }, a) => webContents.fromId(a.id)!.executeJavaScript(a.js, true), { id, js }) as Promise<T>;
}

function viewUrl(app: ElectronApplication, id: number): Promise<string> {
  return app.evaluate(({ webContents }, i) => webContents.fromId(i)!.getURL(), id);
}

function events(app: ElectronApplication): Promise<Array<{ kind: string; detail: string }>> {
  return app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.localBrowser.events());
}

async function setup() {
  const api = await countingServer(() => ({ type: "application/json", text: "{}" }));
  const web = await serveStatic(fixtureDir);
  const outside = await site();
  const { app, logs } = await launch({ FOS_WEB_URL: web.url, FOUNDEROS_API_URL: api.url });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  const close = async () => {
    await app.close();
    await Promise.all([api.close(), web.close(), outside.close()]);
  };
  return { api, web, outside, app, logs, close };
}

test("S-E-02: the view is on its own partition and can't reach FounderOS: API, terminal routes and web origin cancelled, no session cookie, no operator header", async () => {
  const { api, web, outside, app, close } = await setup();
  try {
    // A FounderOS session cookie on the app's own session, as after sign-in.
    await app.evaluate(async ({ session }, apiUrl) => {
      await session.defaultSession.cookies.set({ url: apiUrl, name: "better-auth.session_token", value: "s22-session-canary", httpOnly: true });
    }, api.url);

    const id = await openView(app, `${outside.url}/start`);
    const info = await app.evaluate(({ session, webContents }, i) => {
      const wc = webContents.fromId(i)!;
      const p = (wc as unknown as { getLastWebPreferences(): Record<string, unknown> | null }).getLastWebPreferences() ?? {};
      const local = session.fromPartition("persist:fos-local-browser");
      return {
        sameAsLocal: wc.session === local,
        sameAsDefault: wc.session === session.defaultSession,
        persistent: local.isPersistent(),
        preloads: local.getPreloadScripts().length,
        prefs: { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity, preload: p.preload ?? null },
      };
    }, id);
    expect(info).toEqual({
      sameAsLocal: true,
      sameAsDefault: false,
      persistent: true,
      preloads: 0,
      prefs: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, preload: null },
    });
    expect(await inView(app, id, "typeof require + '/' + typeof process")).toBe("undefined/undefined");

    // The page tries the API, a terminal route, the web origin, a socket to
    // the API and a FounderOS default port. Every one fails in the page...
    const tries = await inView<Record<string, string>>(
      app,
      id,
      `(async () => {
        const out = {};
        const go = async (k, u) => { try { await fetch(u, { mode: "no-cors", credentials: "include", headers: {} }); out[k] = "reached"; } catch (e) { out[k] = "blocked"; } };
        await go("fos", ${JSON.stringify(api.url)} + "/api/v1/fos/local/operator");
        await go("terminal", ${JSON.stringify(api.url)} + "/api/terminal/sessions");
        await go("localhost", ${JSON.stringify(api.url.replace("127.0.0.1", "localhost"))} + "/api/v1/fos/threads");
        await go("web", ${JSON.stringify(web.url)});
        await go("port8801", "http://127.0.0.1:8801/health");
        out.ws = await new Promise((resolve) => {
          const ws = new WebSocket(${JSON.stringify(api.url.replace("http:", "ws:"))} + "/api/v1/fos/canvas/ws");
          ws.onopen = () => resolve("reached");
          ws.onerror = () => resolve("blocked");
        });
        await go("site", ${JSON.stringify(outside.url)} + "/ok");
        return out;
      })()`,
    );
    expect(tries).toEqual({ fos: "blocked", terminal: "blocked", localhost: "blocked", web: "blocked", port8801: "blocked", ws: "blocked", site: "reached" });
    // ...and the API never saw one of them. (Main's own health and operator
    // checks reach it too; those carry no referer from the site and use none
    // of the page's paths.)
    const fromView = api
      .hits()
      .filter((h) => String(h.headers.referer ?? "").startsWith(outside.url) || h.headers.origin === outside.url || ["/api/terminal/sessions", "/api/v1/fos/threads", "/api/v1/fos/canvas/ws"].includes(h.path));
    expect(fromView).toEqual([]);
    const cancelled = (await events(app)).filter((e) => e.kind === "request-cancelled").map((e) => e.detail);
    expect(cancelled).toEqual(
      expect.arrayContaining([
        `${api.url}/api/v1/fos/local/operator`,
        `${api.url}/api/terminal/sessions`,
        `${api.url.replace("127.0.0.1", "localhost")}/api/v1/fos/threads`,
        `${web.url}`,
        "http://127.0.0.1:8801/health",
        `${api.url.replace("http:", "ws:")}/api/v1/fos/canvas/ws`,
      ]),
    );

    // The site the view did reach got no FounderOS cookie and no operator
    // header, even when the page asks to send one.
    await inView(app, id, `fetch(${JSON.stringify(outside.url)} + "/with-header", { headers: { "X-FOS-Operator": "forged" } }).catch(() => null)`);
    const toSite = outside.hits();
    expect(toSite.length).toBeGreaterThan(0);
    for (const h of toSite) {
      expect(h.headers["x-fos-operator"], h.path).toBeUndefined();
      expect(String(h.headers.cookie ?? ""), h.path).not.toContain("s22-session-canary");
    }

    // The view's jar holds no FounderOS cookie; the app's still does.
    const jars = await app.evaluate(async ({ session }) => ({
      local: (await session.fromPartition("persist:fos-local-browser").cookies.get({})).map((c) => c.name),
      app: (await session.defaultSession.cookies.get({})).map((c) => c.name),
    }));
    expect(jars.local).not.toContain("better-auth.session_token");
    expect(jars.app).toContain("better-auth.session_token");

    // Permissions are denied without a prompt.
    const perms = await inView<{ notifications: string; geo: string }>(
      app,
      id,
      `(async () => ({
        notifications: await Notification.requestPermission(),
        geo: (await navigator.permissions.query({ name: "geolocation" })).state,
      }))()`,
    );
    expect(perms).toEqual({ notifications: "denied", geo: "denied" });
  } finally {
    await close();
  }
});

test("S-E-03: http: and https: only; window.open stays in the view; a download without a dialog writes nothing", async () => {
  const { outside, app, close } = await setup();
  try {
    const id = await openView(app, `${outside.url}/start`);
    const start = await viewUrl(app, id);
    expect(start).toBe(`${outside.url}/start`);

    // The address bar (C's host calls navigateLocalBrowserView): refused
    // before anything loads.
    for (const bad of ["file:///etc/hosts", "javascript:alert(1)", "data:text/html,<b>x</b>", "fosx://open", "app://localhost/"]) {
      const ok = await app.evaluate((_e, a) => (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.localBrowser.navigate(a.id, a.url), { id, url: bad });
      expect(ok, bad).toBe(false);
    }
    expect(await viewUrl(app, id)).toBe(start);

    // The page itself: location changes to other schemes are refused.
    for (const bad of ["file:///etc/hosts", "data:text/html,<b>x</b>", "fosx://open"]) {
      await inView(app, id, `location.href = ${JSON.stringify(bad)}; null`);
      await new Promise((r) => setTimeout(r, 300));
      expect(await viewUrl(app, id), bad).toBe(start);
    }
    const refused = (await events(app)).filter((e) => e.kind === "navigation-refused").map((e) => e.detail);
    expect(refused).toEqual(expect.arrayContaining(["file:", "fosx:"]));

    // window.open: no new window or contents; http(s) loads in the same view.
    const before = await app.evaluate(({ BrowserWindow, webContents }) => ({ windows: BrowserWindow.getAllWindows().length, contents: webContents.getAllWebContents().length }));
    await inView(app, id, `window.open(${JSON.stringify(outside.url)} + "/popup", "_blank"); null`);
    await expect.poll(() => viewUrl(app, id)).toBe(`${outside.url}/popup`);
    await inView(app, id, `window.open("file:///etc/hosts"); window.open("fosx://open"); null`);
    await new Promise((r) => setTimeout(r, 300));
    const after = await app.evaluate(({ BrowserWindow, webContents }) => ({ windows: BrowserWindow.getAllWindows().length, contents: webContents.getAllWebContents().length }));
    expect(after).toEqual(before);
    expect(await viewUrl(app, id)).toBe(`${outside.url}/popup`);
    const opens = (await events(app)).filter((e) => e.kind.startsWith("open-"));
    // Only the http: popup loaded. file: and a custom scheme either never
    // reach the handler (Chromium refuses them first) or go to
    // openExternalSafely, which opens only https: and mailto:.
    expect(opens.filter((e) => e.kind === "open-same-view")).toEqual([{ kind: "open-same-view", detail: `${outside.url}/popup` }]);
    for (const e of opens.filter((x) => x.kind !== "open-same-view")) expect(["file:", "fosx:"]).toContain(e.detail);

    // A download in a hidden window: no dialog can be shown, so it's
    // cancelled and nothing is written to the Downloads folder.
    const downloads = await app.evaluate(({ app: a }) => a.getPath("downloads"));
    const canary = path.join(downloads, "fos-s22-download-canary.bin");
    const existed = fs.existsSync(canary);
    await inView(app, id, `document.getElementById("dl").click(); null`);
    await expect.poll(async () => (await events(app)).filter((e) => e.kind === "download").map((e) => e.detail)).toEqual(["cancel fos-s22-download-canary.bin"]);
    await new Promise((r) => setTimeout(r, 500));
    if (!existed) expect(fs.existsSync(canary)).toBe(false);
  } finally {
    await close();
  }
});
