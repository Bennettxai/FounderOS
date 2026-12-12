// C-84 (P1): Work's windows survive a restart. In the real main process,
// hidden (FOS_HIDE_WINDOW=1, through helpers.ts), against a real Go server of
// its own (scripts/fos/test-server.mjs: its own port, Redis and database
// under the fos_cfin prefix; never :8801, :5300 or a server on :25432)
// serving a production build of web/.
//
// The owner signs up, opens /work, adds three notes windows through the Add
// window menu, moves one by its title bar, minimizes one and locks one. Every
// change is an op through canvassync.Commit (C-81). After the app quits and
// starts again on the same profile, the same windows come back with
// identical rects, z order and states, both on screen and in Go's state.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, request as pwRequest, test, type ElectronApplication, type Page } from "@playwright/test";
import { enrolMfa } from "../../../web/tests/e2e/real-mfa";
import { desktopDir, launch, tempDir } from "./helpers";

type RealServer = { url: string; stop(): Promise<void>; logs: string[] };
type TestServerModule = {
  startTestServer(o: { prefix: string; webDir: string; env?: Record<string, string> }): Promise<RealServer>;
  buildWebInto(dir?: string): Promise<string>;
};

// scripts/fos/test-server.mjs is ESM (import.meta) and this suite runs as
// CommonJS, so it is loaded with a real dynamic import at run time.
const esmImport = new Function("u", "return import(u)") as (u: string) => Promise<TestServerModule>;
const testServer = () => esmImport(pathToFileURL(path.resolve(desktopDir, "..", "scripts", "fos", "test-server.mjs")).href);

type Shown = { id: string; title: string; transform: string; w: string; h: string; z: number; state: string; locked: boolean };
type GoWindow = { id: string; rect: { x: number; y: number; w: number; h: number }; z: string; state: string; locked: boolean; title: string };

/** Every window as the page draws it: its world transform, size, z-index, state and lock. */
async function shown(page: Page): Promise<Shown[]> {
  return page.locator("[data-window]").evaluateAll((els) =>
    els
      .map((e) => {
        const s = (e as unknown as { style: { transform: string; width: string; height: string; zIndex: string } }).style;
        return {
          id: e.getAttribute("data-window-id") ?? "",
          title: e.getAttribute("aria-label") ?? "",
          transform: s.transform,
          w: s.width,
          h: s.height,
          z: Number(s.zIndex),
          state: e.getAttribute("data-state") ?? "",
          locked: e.hasAttribute("data-locked"),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
}

/** The space's windows as Go holds them. */
async function goState(page: Page, space: string, workspace: string): Promise<GoWindow[]> {
  return page.evaluate(
    async (o) => {
      const r = await fetch(`/api/v1/fos/canvas/${o.space}/state`, { credentials: "include", headers: { "X-Workspace-ID": o.workspace } });
      const body = (await r.json()) as { windows?: GoWindow[] };
      if (!body.windows) throw new Error(`GET state ${r.status}: ${JSON.stringify(body)}`);
      return body.windows.map((w) => ({ id: w.id, rect: w.rect, z: w.z, state: w.state, locked: w.locked, title: w.title })).sort((a, b) => a.id.localeCompare(b.id));
    },
    { space, workspace },
  );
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

test("window state survives a restart: identical rects, z and states after quit and relaunch", async () => {
  test.setTimeout(900_000);
  const ts = await testServer();
  const webDir = await ts.buildWebInto(path.join(tempDir("cfin-web"), "dist"));
  const srv = await ts.startTestServer({ prefix: "fos_cfin", webDir });
  const userData = tempDir("cfin-profile");
  const apiCtx = await pwRequest.newContext({ baseURL: srv.url });
  let app: ElectronApplication | null = null;
  try {
    const csrf = ((await (await apiCtx.get("/api/v1/auth/csrf")).json()) as { csrf_token: string }).csrf_token;
    const h = { "X-CSRF-Token": csrf };
    const up = await apiCtx.post("/api/v1/auth/sign-up/email", { headers: h, data: { email: "c84-owner@cfin.test", password: "c84-restart-Passw0rd!", name: "C84 Owner" } });
    expect(up.status(), await up.text()).toBeLessThan(300);
    await enrolMfa(apiCtx, h);
    const wsRes = await apiCtx.post("/api/v1/workspaces", { headers: h, data: { name: "C-84 restart" } });
    expect(wsRes.status(), await wsRes.text()).toBeLessThan(300);
    const wsBody = (await wsRes.json()) as { id?: string; workspace?: { id: string } };
    const workspace = wsBody.id ?? wsBody.workspace?.id ?? "";
    expect(workspace).toMatch(/^[0-9a-f-]{36}$/);
    const done = await apiCtx.post("/api/v1/fos/settings/onboarding/complete", { headers: { ...h, "X-Workspace-ID": workspace } });
    expect(done.status(), await done.text()).toBeLessThan(300);
    const cookies = (await apiCtx.storageState()).cookies;

    const boot = async (): Promise<{ app: ElectronApplication; page: Page }> => {
      const { app: a } = await launch({ FOS_WEB_URL: `${srv.url}/`, FOUNDEROS_API_URL: srv.url }, { userData });
      await expect.poll(() => a.windows().some((w) => (w.url().startsWith(srv.url) && !new URL(w.url()).pathname.startsWith("/chat"))), { timeout: 30_000 }).toBe(true);
      const page = a.windows().find((w) => (w.url().startsWith(srv.url) && !new URL(w.url()).pathname.startsWith("/chat")))!;
      await page.waitForLoadState("domcontentloaded");
      await a.evaluate(
        async ({ session }, o) => {
          for (const c of o.cookies) {
            await session.defaultSession.cookies.set({ url: o.url, name: c.name, value: c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure, expirationDate: c.expires > 0 ? c.expires : undefined });
          }
          await session.defaultSession.cookies.flushStore();
        },
        { url: srv.url, cookies },
      );
      await page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), workspace);
      await closeQuickChat(a);
      // A desktop-sized window (hidden), so the canvas has room for three windows and the conductor bar.
      await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 1000));
      // A cold load from loopback spends Go's per-IP burst (40 requests, middleware/rate_limiter.go); a request
      // in that moment gets 429. Let the bucket refill before Work loads, and reload once more if it still lost one.
      for (let attempt = 1; ; attempt++) {
        await new Promise((r) => setTimeout(r, 2500));
        await page.goto(`${srv.url}/work`);
        const ok = await page.locator("[data-canvas-stage]").waitFor({ state: "visible", timeout: 20_000 }).then(() => true, () => false);
        if (ok) break;
        if (attempt >= 3) throw new Error(`Work didn't load: ${(await page.locator("body").innerText().catch(() => "")).slice(0, 400)}`);
      }
      await new Promise((r) => setTimeout(r, 2500));
      return { app: a, page };
    };

    const first = await boot();
    app = first.app;
    const page = first.page;
    const space = await page.evaluate(
      async (ws) => ((await (await fetch("/api/v1/fos/canvas/spaces/default", { credentials: "include", headers: { "X-Workspace-ID": ws } })).json()) as { id: string }).id,
      workspace,
    );
    // Three notes windows from the Add window menu (each a POST /canvas/notes, then one ops batch).
    page.on("console", (m) => m.type() === "error" && console.log(`[page] ${m.text()}`));
    for (let i = 1; i <= 3; i++) {
      await page.locator("[data-add-window]").first().click();
      await page.locator("[data-add-menu]").getByRole("tab", { name: "Widgets" }).click();
      await page.locator('[data-add-menu] [data-add-kind="notes"]').click();
      await expect(page.locator("[data-window]"), await page.locator("[data-add-menu] [role=alert]").innerText().catch(() => "")).toHaveCount(i);
      await expect(page.locator("[data-add-menu]")).toHaveCount(0);
    }
    const ids = await page.locator("[data-window]").evaluateAll((els) => els.map((e) => e.getAttribute("data-window-id")!));
    const win = (i: number) => page.locator(`[data-window-id="${ids[i]}"]`);
    // Move the first by its title bar (one op batch at pointer-up, C-13).
    const bar = (await win(0).locator("[data-window-title]").boundingBox())!;
    await page.mouse.move(bar.x + 10, bar.y + bar.height / 2);
    await page.mouse.down();
    await page.mouse.move(bar.x + 150, bar.y + 90, { steps: 10 });
    await page.mouse.up();
    // Minimize the second; lock the third from its ··· menu.
    await win(1).locator('[data-window-action="minimize"]').click();
    await expect(win(1)).toHaveAttribute("data-state", "minimized");
    await win(2).getByRole("button", { name: /^More for/ }).click();
    await page.getByRole("menuitem", { name: /^Lock/ }).click();
    await expect(win(2)).toHaveAttribute("data-locked", "");
    // Bring the first to the front last, so z changes too.
    await win(0).locator("[data-window-title]").click();
    // Every op acknowledged: no Saving left, and Go agrees with the screen.
    await expect(page.locator("[data-saving]")).toHaveCount(0, { timeout: 15_000 });
    const before = await shown(page);
    const goBefore = await goState(page, space, workspace);
    expect(goBefore.map((w) => w.id)).toEqual(before.map((w) => w.id));
    expect(goBefore.find((w) => w.id === ids[1])!.state).toBe("minimized");
    expect(goBefore.find((w) => w.id === ids[2])!.locked).toBe(true);
    for (const w of goBefore) expect(before.find((s) => s.id === w.id)!.transform).toContain(`translate3d(${w.rect.x}px, ${w.rect.y}px`);

    // Quit, then start again on the same profile.
    await first.app.close();
    app = null;
    const second = await boot();
    app = second.app;
    await expect(second.page.locator("[data-window]")).toHaveCount(3, { timeout: 30_000 });
    expect(await shown(second.page)).toEqual(before);
    expect(await goState(second.page, space, workspace)).toEqual(goBefore);
  } finally {
    await app?.close().catch(() => undefined);
    await apiCtx.dispose();
    await srv.stop();
  }
});
