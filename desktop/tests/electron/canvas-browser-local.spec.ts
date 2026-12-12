// C-52 (P1): browser_local, the canvas window that is the owner's own
// browser, in the real main process, hidden (FOS_HIDE_WINDOW=1, through
// helpers.ts), against a real Go server of its own
// (scripts/fos/test-server.mjs: its own port, Redis and database under the
// fos_cfin prefix; never :8801, :5300 or a server on :25432) serving a
// production build of web/, as the local operator.
//
// From the Add window menu the owner opens two local browser windows on a
// loopback site. Each is a WebContentsView made by S's
// createLocalBrowserView (persist:fos-local-browser, sandboxed, context
// isolation, no preload, no node). A view is live (attached over its frame,
// at the frame's rect) only while its window is the active one at zoom 1
// with nothing dragging, and one view is live at a time; otherwise the
// frame shows the capture main took as the view left (a hidden window paints
// nothing, so here it is the frame's hidden state). Nothing opens outside the
// app and no dialog shows.

import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, request as pwRequest, test, type ElectronApplication, type Page } from "@playwright/test";
import { enrolMfa } from "../../../web/tests/e2e/real-mfa";
import { desktopDir, launch, tempDir } from "./helpers";
import { secretFile } from "./w13-stubs";

type RealServer = { url: string; stop(): Promise<void>; logs: string[] };
type TestServerModule = {
  startTestServer(o: { prefix: string; webDir: string; env?: Record<string, string> }): Promise<RealServer>;
  buildWebInto(dir?: string): Promise<string>;
};
const esmImport = new Function("u", "return import(u)") as (u: string) => Promise<TestServerModule>;
const testServer = () => esmImport(pathToFileURL(path.resolve(desktopDir, "..", "scripts", "fos", "test-server.mjs")).href);

/** A loopback site the local browser loads: one page per path. */
async function site(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>Local ${req.url}</title><body style="background:#2a6"><h1>Local site ${req.url}</h1>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  if (!a || typeof a === "string") throw new Error("site did not bind");
  return { url: `http://127.0.0.1:${a.port}`, close: () => new Promise((r) => server.close(() => r())) };
}

type ViewRead = { url: string; partition: boolean; attached: boolean; bounds: { x: number; y: number; width: number; height: number }; prefs: Record<string, unknown> };

/** Every local browser view in main: its page, its partition, whether it is attached over the window, its bounds and its preferences. */
async function views(app: ElectronApplication): Promise<ViewRead[]> {
  return app.evaluate(({ BrowserWindow, session, webContents }) => {
    const local = session.fromPartition("persist:fos-local-browser");
    const win = BrowserWindow.getAllWindows()[0]!;
    const attached = new Set(win.contentView.children.map((c) => (c as unknown as { webContents?: { id: number } }).webContents?.id));
    return webContents
      .getAllWebContents()
      .filter((w) => w.session === local)
      .map((w) => {
        // getLastWebPreferences is in Electron but not in its typings.
        const p = (w as unknown as { getLastWebPreferences(): Record<string, unknown> | null }).getLastWebPreferences() ?? {};
        const view = win.contentView.children.find((c) => (c as unknown as { webContents?: { id: number } }).webContents?.id === w.id) as unknown as { getBounds(): { x: number; y: number; width: number; height: number } } | undefined;
        return {
          url: w.getURL(),
          partition: w.session === local,
          attached: attached.has(w.id),
          bounds: view ? view.getBounds() : { x: 0, y: 0, width: 0, height: 0 },
          prefs: { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, preload: p.preload ?? null, webviewTag: p.webviewTag },
        };
      });
  });
}

async function addLocal(page: Page, url: string, n: number) {
  await page.locator("[data-add-window]").first().click();
  const menu = page.locator("[data-add-menu]");
  await menu.getByRole("tab", { name: "Browser" }).click();
  await expect(menu.getByRole("textbox", { name: "Local browser address" }), await menu.innerText()).toBeVisible();
  await menu.getByRole("textbox", { name: "Local browser address" }).fill(url);
  await menu.getByRole("button", { name: "Open locally" }).click();
  await expect(page.locator('[data-window][data-kind="browser_local"]'), await menu.innerText().catch(() => "")).toHaveCount(n);
  // The menu closes once the server acknowledges the window; don't wait on it here.
  if (await menu.count()) await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
}

/**
 * Make a window the active one (its content takes input) from the keyboard, C §3.6: Tab through the windows
 * from the stage (focusing one brings it into view), then Enter enters it. A click may land on the top bar when
 * a large window sits partly under it.
 */
async function activate(page: Page, id: string) {
  const w = page.locator(`[data-window-id="${id}"]`);
  await page.keyboard.press("Escape");
  await page.locator("[data-canvas-stage]").focus();
  for (let i = 0; i < 6 && !(await w.getAttribute("data-focused").then((v) => v !== null)); i++) await page.keyboard.press("Tab");
  await expect(w).toHaveAttribute("data-focused", "");
  await page.keyboard.press("Enter");
  await expect(w).toHaveAttribute("data-active", "");
}

/**
 * The Quick Chat popup (2.1 W02-23) is made hidden at start and loads /chat with its own event, notification and
 * thread streams. With Work's in the main window that is the six connections Chromium allows one HTTP/1.1 origin,
 * and every later request to Go (a navigation included) waits forever (BLOCKERS.md, C-52). Close it before Work
 * loads.
 */
async function closeQuickChat(app: ElectronApplication): Promise<void> {
  const chat = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => (w.webContents.getURL() || "").includes("/chat")).length);
  await expect.poll(chat, { timeout: 15_000 }).toBeGreaterThan(0).catch(() => undefined);
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if ((w.webContents.getURL() || "").includes("/chat")) w.destroy();
  });
}

test("browser_local: S's partition and preferences, live only when active at zoom 1, one at a time, a capture otherwise", async () => {
  test.setTimeout(900_000);
  const op = secretFile();
  const ts = await testServer();
  const webDir = await ts.buildWebInto(path.join(tempDir("cfin-web"), "dist"));
  const srv = await ts.startTestServer({ prefix: "fos_cfin", webDir, env: { FOS_OPERATOR_SECRET: op.secret } });
  const pages = await site();
  const apiCtx = await pwRequest.newContext({ baseURL: srv.url });
  let app: ElectronApplication | null = null;
  try {
    const csrf = ((await (await apiCtx.get("/api/v1/auth/csrf")).json()) as { csrf_token: string }).csrf_token;
    const h = { "X-CSRF-Token": csrf };
    const up = await apiCtx.post("/api/v1/auth/sign-up/email", { headers: h, data: { email: "c52-owner@cfin.test", password: "c52-local-Passw0rd!", name: "C52 Owner" } });
    expect(up.status(), await up.text()).toBeLessThan(300);
    await enrolMfa(apiCtx, h);
    const wsRes = await apiCtx.post("/api/v1/workspaces", { headers: h, data: { name: "C-52 local browser" } });
    expect(wsRes.status(), await wsRes.text()).toBeLessThan(300);
    const wsBody = (await wsRes.json()) as { id?: string; workspace?: { id: string } };
    const workspace = wsBody.id ?? wsBody.workspace?.id ?? "";
    const done = await apiCtx.post("/api/v1/fos/settings/onboarding/complete", { headers: { ...h, "X-Workspace-ID": workspace } });
    expect(done.status(), await done.text()).toBeLessThan(300);
    const cookies = (await apiCtx.storageState()).cookies;

    const launched = await launch({ FOS_WEB_URL: `${srv.url}/`, FOUNDEROS_API_URL: srv.url, FOS_OPERATOR_SECRET_FILE: op.file }, { userData: tempDir("cfin-local-profile") });
    app = launched.app;
    await expect.poll(() => app!.windows().some((w) => (w.url().startsWith(srv.url) && !new URL(w.url()).pathname.startsWith("/chat"))), { timeout: 30_000 }).toBe(true);
    const page = app.windows().find((w) => (w.url().startsWith(srv.url) && !new URL(w.url()).pathname.startsWith("/chat")))!;
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(
      async ({ session }, o) => {
        for (const c of o.cookies) {
          await session.defaultSession.cookies.set({ url: o.url, name: c.name, value: c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure, expirationDate: c.expires > 0 ? c.expires : undefined });
        }
        await session.defaultSession.cookies.flushStore();
      },
      { url: srv.url, cookies },
    );
    await page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), workspace);
    await closeQuickChat(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000));
    // A cold load from loopback spends Go's per-IP burst (40 requests); let it refill before and after Work loads.
    for (let attempt = 1; ; attempt++) {
      await new Promise((r) => setTimeout(r, 2500));
      if (attempt > 1 || !new URL(page.url()).pathname.startsWith("/work")) await page.goto(`${srv.url}/work`);
      const ok = await page.locator("[data-canvas-stage]").waitFor({ state: "visible", timeout: 20_000 }).then(() => true, () => false);
      if (ok) break;
      if (attempt >= 3) throw new Error(`Work didn't load: ${(await page.locator("body").innerText().catch(() => "")).slice(0, 400)}`);
    }
    await new Promise((r) => setTimeout(r, 2500));

    // Operator only: the Add menu offers the local browser on the owner's Mac.
    await addLocal(page, `${pages.url}/a`, 1);
    const first = (await page.locator('[data-window][data-kind="browser_local"]').first().getAttribute("data-window-id"))!;
    await expect.poll(async () => (await views(app!)).map((v) => v.url)).toEqual([`${pages.url}/a`]);
    const [v1] = await views(app);
    expect(v1!.partition).toBe(true);
    expect(v1!.prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, preload: null, webviewTag: false });

    // Active at zoom 1: live, over the frame's content box.
    await activate(page, first);
    await expect.poll(async () => (await views(app!))[0]!.attached, { timeout: 10_000 }).toBe(true);
    const hostBox = (await page.locator(`[data-window-id="${first}"] [data-browser-local-host]`).boundingBox())!;
    await expect
      .poll(async () => {
        const b = (await views(app!))[0]!.bounds;
        return Math.max(Math.abs(b.x - hostBox.x), Math.abs(b.y - hostBox.y), Math.abs(b.width - hostBox.width), Math.abs(b.height - hostBox.height));
      })
      .toBeLessThanOrEqual(2);
    await expect(page.locator(`[data-window-id="${first}"] [data-browser-local-host]`)).toHaveAttribute("data-live", "");

    // Zoomed out: hidden, and the frame shows a capture of the page.
    await page.keyboard.press("Escape");
    await page.locator("[data-canvas-stage]").focus();
    await page.keyboard.press("Minus");
    await expect.poll(async () => (await views(app!))[0]!.attached, { timeout: 10_000 }).toBe(false);
    // The frame no longer has a native view over it: it shows the capture main took as the view left, or, in this
    // hidden test window (which paints nothing, so capturePage is empty), its honest hidden state. Never a hole.
    const host = page.locator(`[data-window-id="${first}"] [data-browser-local-host]`);
    await expect(host).not.toHaveAttribute("data-live", "");
    await expect(host.locator("[data-browser-local-capture], [data-window-availability=hidden]")).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Shift+Digit1");

    // A second window: whichever is active is the one live view.
    await addLocal(page, `${pages.url}/b`, 2);
    const second = (await page.locator('[data-window][data-kind="browser_local"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-window-id")!))).find((id) => id !== first)!;
    await activate(page, second);
    await expect.poll(async () => (await views(app!)).filter((v) => v.attached).map((v) => v.url), { timeout: 10_000 }).toEqual([`${pages.url}/b`]);
    await activate(page, first);
    await expect.poll(async () => (await views(app!)).filter((v) => v.attached).map((v) => v.url), { timeout: 10_000 }).toEqual([`${pages.url}/a`]);

    // Dragging hides the live view too: bounds.test.ts (liveBounds is null while dragging). A hidden test window
    // throttles the page's frames, so a drag here isn't a fair measure of it.

    // The window's ··· menu offers Clear local browser data (the coordinator's ruling), enabled for the operator.
    const more = page.locator(`[data-window-id="${first}"]`).getByRole("button", { name: /^More for/ });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Clear local browser data" })).toBeEnabled();
    await page.keyboard.press("Escape");
  } finally {
    await app?.close().catch(() => undefined);
    await apiCtx.dispose();
    await pages.close();
    await srv.stop();
  }
});
