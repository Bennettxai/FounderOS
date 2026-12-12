// Electron smoke test: launches the dev build (.vite/build, from
// `npm run build:dev`) with Playwright and checks the window opens on the
// FounderOS web app, both ways the shell can load it.
//
// What the window loads is explicit (FOS_SMOKE_TARGET, see README.md):
//   auto     (default) the real web app at http://127.0.0.1:5300 when it
//            answers, else the static fixture in tests/electron/fixture
//   web      the real web app only: :5300 for the dev-server test and
//            ../web/dist for the app:// test; fails if either is missing
//   fixture  the fixture only
// Every run records the target it used as a test annotation.
//
// Each launch gets a temporary profile (FOUNDEROS_USER_DATA_DIR) and home
// folder (FOUNDEROS_HOME), FOUNDEROS_NO_GLOBAL_SHORTCUTS=1, and its dev OAuth
// relay on a free port (FOS_DEV_OAUTH_RELAY_PORT=0), so the test leaves the
// developer's own FounderOS data, keyboard and running app alone.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
} from "@playwright/test";
import { interceptFileChoosers } from "./file-chooser";

const desktopDir = path.resolve(__dirname, "../..");
const fixtureDir = path.join(__dirname, "fixture");
const webDistDir = path.resolve(desktopDir, "../web/dist");
const WEB_DEV_URL = "http://127.0.0.1:5300/";
const DEFAULT_API_URL = "http://127.0.0.1:8801";
// FOS_SMOKE_API_URL points the app at another API. security-scan electron
// (W01-SEC-15b) sets a closed loopback port, so its run never reaches a dev
// backend on :8801. Unset, the test checks the default.
const SMOKE_API_URL = process.env.FOS_SMOKE_API_URL?.trim() || "";
const EXPECTED_API_URL = SMOKE_API_URL || DEFAULT_API_URL;

type Target = "auto" | "web" | "fixture";

// The few DOM calls the page-side checks make (desktop's tsconfig has no DOM lib).
interface El {
  setAttribute(k: string, v: string): void;
  textContent: string | null;
}
interface Doc {
  document: { createElement(tag: string): El; body: { appendChild(n: El): void }; head: { appendChild(n: El): void } };
  customElements: { get(name: string): unknown };
}
const target = (process.env.FOS_SMOKE_TARGET || "auto") as Target;
if (!["auto", "web", "fixture"].includes(target)) {
  throw new Error(`FOS_SMOKE_TARGET must be auto, web or fixture, got ${target}`);
}

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// A static server for the fixture with the same SPA fallback as app://.
async function serveStatic(root: string): Promise<{ url: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
  };
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url || "/", "http://x").pathname);
    let file = path.join(root, path.normalize(pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(root, "index.html");
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `fos-smoke-${prefix}-`));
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
    // The test sets what the window loads; inherited overrides would hide it.
    if (["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "FOUNDEROS_API_URL"].includes(key)) continue;
    baseEnv[key] = value;
  }
  const app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...baseEnv,
      FOUNDEROS_USER_DATA_DIR: userData,
      FOUNDEROS_HOME: home,
      FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1",
      FOS_HIDE_WINDOW: "1",
      // Never the default 43821: a developer's running dev app holds it.
      FOS_DEV_OAUTH_RELAY_PORT: "0",
      ...(SMOKE_API_URL ? { FOUNDEROS_API_URL: SMOKE_API_URL } : {}),
      ...env,
    },
  });
  // Never the native file picker on the owner's screen (file-chooser.ts).
  interceptFileChoosers(app);
  const logs: string[] = [];
  app.process().stdout?.on("data", (chunk) => logs.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => logs.push(String(chunk)));
  return { app, userData, logs };
}

test("founderos://connections/<slug> opens Connections at that card (M10-U04)", async () => {
  let webUrl = WEB_DEV_URL;
  let fixtureServer: Awaited<ReturnType<typeof serveStatic>> | null = null;
  const realWebUp = target !== "fixture" && (await answers(WEB_DEV_URL));
  if (!realWebUp) {
    fixtureServer = await serveStatic(fixtureDir);
    webUrl = fixtureServer.url;
  }
  const { app } = await launch({ FOS_WEB_URL: webUrl });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    const emit = (url: string) =>
      app.evaluate(({ app: electronApp }, link) => {
        electronApp.emit("open-url", { preventDefault() {} }, link);
      }, url);
    await emit("founderos://connections/gmail");
    await window.waitForURL(/\/connections#gmail$/);
    // A malformed slug never reaches the URL: it falls back to Connections.
    await emit("founderos://connections/%3Cscript%3E");
    await window.waitForURL(/\/connections$/);
  } finally {
    await app.close();
    await fixtureServer?.close();
  }
});

test("dev build opens the window on the web app", async () => {
  let webUrl = WEB_DEV_URL;
  let fixtureServer: Awaited<ReturnType<typeof serveStatic>> | null = null;
  const realWebUp = target !== "fixture" && (await answers(WEB_DEV_URL));
  if (target === "web" && !realWebUp) {
    throw new Error(`FOS_SMOKE_TARGET=web but ${WEB_DEV_URL} is not serving (cd web && npm run dev)`);
  }
  if (!realWebUp) {
    fixtureServer = await serveStatic(fixtureDir);
    webUrl = fixtureServer.url;
  }
  const description = realWebUp
    ? `real web app at ${WEB_DEV_URL}`
    : `static fixture tests/electron/fixture at ${webUrl} (${WEB_DEV_URL} not serving)`;
  test.info().annotations.push({ type: "web target", description });
  console.log(`[smoke] dev-server test loads the ${description}`);

  const { app, userData, logs } = await launch({ FOS_WEB_URL: webUrl });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("domcontentloaded");
    expect(window.url()).toBe(webUrl);
    await expect(window).toHaveTitle(/FounderOS/);
    await expect(window.locator("#root")).toBeAttached();
    if (realWebUp) {
      // React mounted something into #root.
      await expect(window.locator("#root > *").first()).toBeAttached();
    } else {
      // The fixture's /assets script ran, so the page is served, not just shelled.
      await expect(window.locator("#root")).toHaveAttribute("data-mounted", "fixture");
    }

    const main = await app.evaluate(({ app: electronApp }) => ({
      name: electronApp.getName(),
      isPackaged: electronApp.isPackaged,
      userData: electronApp.getPath("userData"),
      electron: process.versions.electron,
    }));
    expect(main).toMatchObject({ name: "FounderOS", isPackaged: false, userData });
    expect(Number(main.electron.split(".")[0])).toBeGreaterThanOrEqual(45);

    // W01-SEC-05a: the page gets window.fos only; upstream's window.electron
    // bridge is gone. The default API URL comes through window.fos.apiUrl.
    const bridges = await window.evaluate(() => ({
      electron: typeof (globalThis as Record<string, unknown>).electron,
      fos: Object.keys(((globalThis as Record<string, unknown>).fos ?? {}) as object).sort(),
      apiUrl: (globalThis as unknown as { fos?: { apiUrl?: string } }).fos?.apiUrl,
      require: typeof (globalThis as Record<string, unknown>).require,
      process: typeof (globalThis as Record<string, unknown>).process,
    }));
    expect(bridges).toEqual({
      electron: "undefined",
      // W02-18 setWindowBackground and W02-19 server join 05a's list; both
      // go through createTrustedIpc (the registry check below).
      // W13 adds openDesktop, openCanopy and local (This Mac's terminal and
      // files), each through the sender check and, for local, operator mode.
      // T-13 (2.2) adds term (Terminals on the PTY daemon), operator only.
      fos: process.platform === "darwin"
        ? ["apiUrl", "browserLocal", "local", "openCanopy", "openDesktop", "platform", "server", "setWindowBackground", "term", "worker"]
        : ["apiUrl", "browserLocal", "local", "openCanopy", "openDesktop", "platform", "server", "setWindowBackground", "term"],
      apiUrl: EXPECTED_API_URL,
      require: "undefined",
      process: "undefined",
    });

    // W01-SEC-05a and 05e, in the live process: the registered handlers are
    // exactly ipc/registry.ts's, upstream's are gone, and every one refuses a
    // message from a subframe or another origin before it runs.
    const registry = await app.evaluate(async ({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, ...a: unknown[]) => unknown> })._invokeHandlers;
      const refused: Record<string, string> = {};
      // Electron's own internal channels are UPPER_SNAKE (e.g.
      // IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN); the app's are name:verb.
      const internal = [...handlers.keys()].filter((c) => /^[A-Z0-9_]+$/.test(c));
      for (const [channel, handler] of handlers) {
        if (internal.includes(channel)) continue;
        const evil = { url: "https://evil.example/" };
        const events = {
          // A frame that isn't the window's main frame, on the app's own origin.
          subframe: { senderFrame: { url: "http://127.0.0.1:5300/" }, sender: { mainFrame: { url: "http://127.0.0.1:5300/" } } },
          // The main frame, navigated to another origin.
          "other origin": { senderFrame: evil, sender: { mainFrame: evil } },
          "gone frame": { senderFrame: null, sender: { mainFrame: {} } },
        };
        for (const [name, event] of Object.entries(events)) {
          try {
            await handler(event);
            refused[`${channel} ${name}`] = "ran";
          } catch (e) {
            refused[`${channel} ${name}`] = String((e as Error).message);
          }
        }
      }
      const listening = ipcMain
        .eventNames()
        .map(String)
        .filter((n) => n.includes(":"));
      return { channels: [...handlers.keys()].filter((c) => !internal.includes(c)).sort(), refused, listening };
    });
    expect(registry.channels).toEqual([
      "fos:browser-local:clear-data",
      "fos:browser-view:bounds",
      "fos:browser-view:capture",
      "fos:browser-view:close",
      "fos:browser-view:hide",
      "fos:browser-view:open",
      "fos:local-fs:list",
      "fos:local-fs:read",
      "fos:local-fs:root",
      "fos:local-fs:write",
      "fos:local-pty:available",
      "fos:local-pty:create",
      "fos:local-pty:input",
      "fos:local-pty:kill",
      "fos:local-pty:resize",
      "fos:open-canopy",
      "fos:open-desktop",
      "shell:server-get",
      "shell:server-retry",
      "shell:server-set",
      "shell:server-test",
      "shell:set-window-background",
      "worker:install-local",
      "worker:register-local",
      "worker:status",
      "worker:uninstall",
    ]);
    for (const [key, outcome] of Object.entries(registry.refused)) {
      expect(outcome, key).toContain("did not come from the FounderOS window");
    }
    // The one send channel: the input watchdog's answer (W02-24).
    expect(registry.listening).toEqual(["watchdog:ack"]);

    // W01-SEC-05b: both windows are sandboxed with no <webview>; an injected
    // <webview> never attaches.
    // getAppMetrics lists a new renderer only once Chromium has sampled it, so a
    // window that just started (Quick Chat, created hidden) can be missing for a
    // moment: poll until every window's process is listed, then check them all.
    const readRenderers = () =>
      app.evaluate(({ app: electronApp, BrowserWindow }) => {
        const metrics = electronApp.getAppMetrics();
        return BrowserWindow.getAllWindows().map((w) => {
          const pid = w.webContents.getOSProcessId();
          return { pid, sandboxed: metrics.find((m) => m.pid === pid)?.sandboxed ?? null };
        });
      });
    await expect.poll(async () => (await readRenderers()).every((r) => r.sandboxed !== null), { timeout: 5000 }).toBe(true);
    const renderers = await readRenderers();
    expect(renderers.length).toBeGreaterThanOrEqual(2); // main window and Quick Chat
    for (const r of renderers) expect(r.sandboxed, `renderer ${r.pid}`).toBe(true);
    const webviewDefined = await window.evaluate(() => {
      const g = globalThis as unknown as Doc;
      const wv = g.document.createElement("webview");
      wv.setAttribute("src", "https://example.com/");
      g.document.body.appendChild(wv);
      return g.customElements.get("webview") !== undefined;
    });
    expect(webviewDefined).toBe(false);
    // W01-SEC-05e: a frame inside the window never gets window.fos (the
    // preload runs in the main frame only), so it has no way to the handlers.
    const frameBridge = await window.evaluate(async () => {
      const g = globalThis as unknown as Doc & { document: { body: { appendChild(n: unknown): void }; createElement(t: string): unknown } };
      const frame = g.document.createElement("iframe") as unknown as { src: string; onload: () => void; contentWindow: Record<string, unknown> | null };
      await new Promise<void>((resolve) => {
        frame.onload = () => resolve();
        frame.src = "/";
        g.document.body.appendChild(frame);
      });
      return typeof frame.contentWindow?.fos;
    });
    expect(frameBridge).toBe("undefined");
    await window.waitForTimeout(500);
    expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview").length)).toBe(0);

    // Native modules load inside the real main process (Electron ABI).
    const native = await app.evaluate(({ app: electronApp }) => {
      // Resolve from the app directory, as the main bundle's require() does.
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
      return { sqlite, ptyPid };
    });
    expect(native.sqlite).toMatch(/^3\./);
    expect(native.ptyPid).toBeGreaterThan(0);
    // ...and the app's own local database opened.
    await expect.poll(() => fs.existsSync(path.join(userData, "founderos.db"))).toBe(true);

    // OAuth return path (W01-SEC-05g): the dev relay no longer installs a
    // ?token= it is handed; the cookie jar stays empty.
    const relayLine = logs.join("").match(/development OAuth relay listening at (\S+)/);
    expect(relayLine, "dev OAuth relay started").not.toBeNull();
    const relay = await fetch(`${relayLine![1]}?token=smoke-token`);
    expect(relay.status).toBe(403);
    const cookies = await app.evaluate(({ session }) =>
      session.defaultSession.cookies.get({ name: "better-auth.session_token" }),
    );
    expect(cookies).toEqual([]);
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await fixtureServer?.close();
  }
});

// W14-16: the web app's service worker never registers inside the FounderOS
// app (window.fos is present; app:// has no service workers and the app needs
// none). Meaningful against the real web app (FOS_SMOKE_TARGET=web, or
// test:packaged); against the fixture it still proves the window has none.
test("no service worker", async () => {
  let webUrl = WEB_DEV_URL;
  let fixtureServer: Awaited<ReturnType<typeof serveStatic>> | null = null;
  const realWebUp = target !== "fixture" && (await answers(WEB_DEV_URL));
  if (!realWebUp) {
    fixtureServer = await serveStatic(fixtureDir);
    webUrl = fixtureServer.url;
  }
  const { app } = await launch({ FOS_WEB_URL: webUrl });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState("load");
    await window.waitForTimeout(1500);
    const registrations = await window.evaluate(async () => {
      const nav = (globalThis as unknown as { navigator: { serviceWorker?: { getRegistrations(): Promise<{ scope: string }[]> } } }).navigator;
      return nav.serviceWorker ? (await nav.serviceWorker.getRegistrations()).map((r) => r.scope) : [];
    });
    expect(registrations).toEqual([]);
  } finally {
    await app.close();
    await fixtureServer?.close();
  }
});

test("app:// serves a web build with SPA fallback, byte ranges and the traversal guard", async () => {
  const useWebDist = target === "web";
  const source = useWebDist ? webDistDir : fixtureDir;
  if (useWebDist && !fs.existsSync(path.join(webDistDir, "index.html"))) {
    throw new Error(`FOS_SMOKE_TARGET=web but ${webDistDir} has no index.html (cd web && npm run build)`);
  }
  const description = useWebDist ? "web/dist (copied)" : "static fixture tests/electron/fixture (copied)";
  test.info().annotations.push({ type: "renderer", description });
  console.log(`[smoke] app:// test serves the ${description}`);

  // A copy, so the test can add a media file and an out-of-root file without
  // touching web/ or the fixture.
  const sandbox = tempDir("renderer");
  const rendererDir = path.join(sandbox, "dist");
  fs.cpSync(source, rendererDir, { recursive: true });
  fs.mkdirSync(path.join(rendererDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(rendererDir, "assets", "smoke-clip.mp4"), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(sandbox, "outside.txt"), "outside-the-renderer-root");

  const { app, logs } = await launch({ FOS_RENDERER_DIR: rendererDir });
  try {
    const window = await app.firstWindow();
    const violations: string[] = [];
    window.on("console", (m) => {
      if (/Content Security Policy|Refused to (execute|load|apply|connect|frame|evaluate)/i.test(m.text())) violations.push(m.text());
    });
    await window.waitForLoadState("domcontentloaded");
    expect(window.url()).toBe("app://localhost/");
    await expect(window).toHaveTitle(/FounderOS/);
    await expect(window.locator("#root")).toBeAttached();
    if (useWebDist) await expect(window.locator("#root > *").first()).toBeAttached();

    // A client route with no file behind it gets index.html.
    await window.goto("app://localhost/connections");
    await expect(window).toHaveTitle(/FounderOS/);
    await expect(window.locator("#root")).toBeAttached();
    if (!useWebDist) {
      await expect(window.locator("#root")).toHaveText("FounderOS fixture at /connections");
    }

    const probe = await window.evaluate(async () => {
      const ranged = await fetch("/assets/smoke-clip.mp4", { headers: { Range: "bytes=100-199" } });
      const escaped = await fetch("/%2e%2e/outside.txt");
      return {
        status: ranged.status,
        contentRange: ranged.headers.get("content-range"),
        bytes: (await ranged.arrayBuffer()).byteLength,
        escapedBody: await escaped.text(),
      };
    });
    expect(probe).toMatchObject({ status: 206, contentRange: "bytes 100-199/1000", bytes: 100 });
    expect(probe.escapedBody).not.toContain("outside-the-renderer-root");

    // W01-SEC-05c: the main frame's response carries the CSP, with the hash
    // of each inline script in this build, and the page logs no violation.
    const csp = await window.evaluate(async () => (await fetch("/")).headers.get("content-security-policy"));
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    const html = fs.readFileSync(path.join(rendererDir, "index.html"), "utf8");
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\bsrc=/.test(m[1])) continue;
      const hash = (await import("node:crypto")).createHash("sha256").update(m[2]).digest("base64");
      expect(csp).toContain(`'sha256-${hash}'`);
    }
    expect(violations).toEqual([]);
    // An inline script that isn't in the build is refused.
    const injected = await window.evaluate(() => {
      const g = globalThis as unknown as Doc & { __fosInjected?: boolean };
      const s = g.document.createElement("script");
      s.textContent = "globalThis.__fosInjected = true";
      g.document.head.appendChild(s);
      return g.__fosInjected === true;
    });
    expect(injected).toBe(false);
    await expect.poll(() => violations.length).toBeGreaterThan(0);
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
  }
});
