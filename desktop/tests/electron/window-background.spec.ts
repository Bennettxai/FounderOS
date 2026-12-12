// W02-18 in the real main process, hidden (FOS_HIDE_WINDOW=1): the window's
// background colour follows the ground. The dev shell runs D9's model (as
// `make fos-app` phase 2 does): FOS_WEB_URL and FOUNDEROS_API_URL are a real
// Go server (packaged/server.ts) serving a production build, so the owner
// signs up and changes the ground through Settings, Appearance, for real.

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launch, tempDir } from "./helpers";
import { setUpTwoStep } from "./packaged/mfa";
import { startServer, type TestServer } from "./packaged/server";

interface Diag {
  mainWindowId(): number;
  windowCreationBackground(): string | null;
}

const background = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const d = (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics;
    return BrowserWindow.fromId(d.mainWindowId())!.getBackgroundColor().toLowerCase();
  });

const gBg = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as unknown as { getComputedStyle(e: unknown): { getPropertyValue(n: string): string }; document: { documentElement: unknown } };
    return g.getComputedStyle(g.document.documentElement).getPropertyValue("--g-bg").trim().toLowerCase();
  });

let server: TestServer;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(900_000);
  server = await startServer();
});
test.afterAll(async () => {
  await server?.stop();
});

test("W02-18: the window background follows the ground, is stored, and only the main frame may set it", async () => {
  test.setTimeout(240_000);
  const userData = tempDir("profile-bg");
  const env = { FOS_WEB_URL: `${server.url}/`, FOUNDEROS_API_URL: server.url };
  let { app, logs } = await launch(env, { userData });
  try {
    let page = await app.firstWindow();
    // Let the window's own first load finish (signed out: Sign in) before
    // navigating, or main's dev-server retry would reload over the form.
    await page.waitForURL(/\/login/, { timeout: 60_000 });
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.waitForURL(/\/register/);
    await page.getByLabel("Name").fill("Window Owner");
    await page.getByLabel("Email").fill("owner@window-bg.test");
    await page.getByLabel("Password").fill("Window-Bg-pass-1!");
    await page.getByRole("button", { name: "Create account" }).click();
    // An owner sets up two-step sign-in first (W01-SEC-06b), as a real one
    // would; then the new owner is sent to /welcome once per session, and
    // Settings opens.
    await setUpTwoStep(page);
    await page.waitForURL(/\/welcome/, { timeout: 60_000 });
    await page.goto(`${server.url}/settings/appearance`);
    const ground = page.getByRole("radiogroup", { name: "Ground" });
    await expect(ground).toBeVisible({ timeout: 30_000 });

    const expected = { White: "#e8e8eb", Grey: "#18191d", Black: "#030304", Dots: "#030304" } as const;
    for (const [name, colour] of Object.entries(expected)) {
      await ground.getByRole("radio", { name, exact: true }).click();
      await expect.poll(() => gBg(page)).toBe(colour);
      const set = Date.now();
      await expect.poll(() => background(app), { timeout: 2000, intervals: [20] }).toBe(colour);
      expect(Date.now() - set, `${name}: within 200 ms`).toBeLessThan(200);
    }

    // Only the window's main frame may set it (W01-SEC-05e): the handler
    // refuses a subframe, and an iframe gets no window.fos at all.
    const refused = await app.evaluate(async ({ ipcMain }, origin) => {
      const h = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, ...a: unknown[]) => unknown> })._invokeHandlers.get("shell:set-window-background")!;
      try {
        await h({ senderFrame: { url: `${origin}/x` }, sender: { mainFrame: { url: `${origin}/` } } }, "#000000");
        return "ran";
      } catch (e) {
        return String((e as Error).message);
      }
    }, server.url);
    expect(refused).toMatch(/Refused/);
    expect(await background(app)).toBe("#030304");
    // (A same-origin srcdoc frame: the server's frame-ancestors 'none' and
    // X-Frame-Options: DENY refuse to frame its pages at all.)
    const frameBridge = await page.evaluate(async () => {
      const g = globalThis as unknown as { document: { createElement(t: string): { srcdoc: string; onload: () => void; contentWindow: Record<string, unknown> | null }; body: { appendChild(n: unknown): void } } };
      const frame = g.document.createElement("iframe");
      await new Promise<void>((resolve) => {
        frame.onload = () => resolve();
        frame.srcdoc = "<p>frame</p>";
        g.document.body.appendChild(frame);
      });
      return typeof frame.contentWindow?.fos;
    });
    expect(frameBridge).toBe("undefined");

    // Quit on white; the next launch is created white.
    await ground.getByRole("radio", { name: "White", exact: true }).click();
    await expect.poll(() => background(app)).toBe("#e8e8eb");
    await app.close();
    ({ app, logs } = await launch(env, { userData }));
    page = await app.firstWindow();
    expect(await app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics.windowCreationBackground())).toBe("#e8e8eb");
  } catch (e) {
    console.log(logs.join(""));
    console.log(server.logs.join("").slice(-3000));
    throw e;
  } finally {
    await app.close();
  }
});
