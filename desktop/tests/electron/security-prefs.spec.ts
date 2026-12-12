// W01-SEC-15b: the runtime half of the Electron check. electronegativity
// reads desktop/src statically, and both windows build their options in
// helper functions (mainWindowOptions, the Quick Chat options), so it can't
// see their webPreferences and flags CONTEXT_ISOLATION, SANDBOX, PRELOAD and
// AUXCLICK on main/window.ts and main/popup/chat-popup.ts. This spec checks
// the live process instead, and security-scan electron's allow list cites it
// for each of those entries. smoke.spec.ts (05a to 05c, 05e), permissions.spec.ts
// (05d) and deeplink-auth.spec.ts (05g) cover the rest; security-scan runs
// all four.
//
// Hidden window, temporary profile and home, API on a closed port
// (helpers.launch), the static fixture as the web app. Every link it tries
// is plain http: to a closed loopback port, another origin that
// openExternalSafely refuses to open (https: and mailto: only), so nothing
// opens outside the app either.

import { expect, test } from "@playwright/test";
import { fixtureDir, launch, serveStatic } from "./helpers";

// Another origin: a closed loopback port over plain http, which
// openExternalSafely won't open outside the app.
const OUTSIDE = "http://127.0.0.1:9/outside";

// Two Electron launches per test file; under a loaded gate machine a cold
// launch alone has taken most of the config's 60 s.
test.setTimeout(120_000);

interface Prefs {
  url: string;
  title: string;
  contextIsolation: unknown;
  sandbox: unknown;
  nodeIntegration: unknown;
  nodeIntegrationInWorker: unknown;
  nodeIntegrationInSubFrames: unknown;
  webviewTag: unknown;
  webSecurity: unknown;
  allowRunningInsecureContent: unknown;
  experimentalFeatures: unknown;
  enableBlinkFeatures: unknown;
}

test("every window: context isolation, sandbox, no Node, no webview, web security on", async () => {
  const served = await serveStatic(fixtureDir);
  const { app, logs } = await launch({ FOS_WEB_URL: served.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    // The main window and Quick Chat (created hidden at start-up).
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    const prefs: Prefs[] = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => {
        // getLastWebPreferences is in Electron 45 but not in its typings.
        const wc = w.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> | null };
        const p = wc.getLastWebPreferences() ?? {};
        return {
          url: w.webContents.getURL(),
          title: w.getTitle(),
          contextIsolation: p.contextIsolation,
          sandbox: p.sandbox,
          nodeIntegration: p.nodeIntegration,
          nodeIntegrationInWorker: p.nodeIntegrationInWorker,
          nodeIntegrationInSubFrames: p.nodeIntegrationInSubFrames,
          webviewTag: p.webviewTag,
          webSecurity: p.webSecurity,
          allowRunningInsecureContent: p.allowRunningInsecureContent,
          experimentalFeatures: p.experimentalFeatures,
          enableBlinkFeatures: p.enableBlinkFeatures ?? "",
        };
      }),
    );
    for (const p of prefs) {
      expect(p, `${p.title} ${p.url}`).toMatchObject({
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        experimentalFeatures: false,
        enableBlinkFeatures: "",
      });
    }

    // Context isolation, from the page: the preload's world isn't the
    // page's, so the page sees window.fos (its exact keys are smoke.spec.ts's)
    // but none of Node or Electron.
    const world = await page.evaluate(`({
      fos: typeof globalThis.fos,
      require: typeof globalThis.require,
      process: typeof globalThis.process,
      ipcRenderer: typeof globalThis.ipcRenderer,
      electron: typeof globalThis.electron,
    })`);
    expect(world).toEqual({ fos: "object", require: "undefined", process: "undefined", ipcRenderer: "undefined", electron: "undefined" });
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await served.close();
  }
});

test("no new windows (window.open, target=_blank, middle click) and no navigation off the web app", async () => {
  const served = await serveStatic(fixtureDir);
  const { app, logs } = await launch({ FOS_WEB_URL: served.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    const count = () => app.evaluate(({ BrowserWindow, webContents }) => ({
      windows: BrowserWindow.getAllWindows().length,
      contents: webContents.getAllWebContents().length,
    }));
    const before = await count();

    expect(await page.evaluate(`globalThis.open("${OUTSIDE}", "_blank") === null`)).toBe(true);
    await page.evaluate(`(() => {
      const a = document.createElement("a");
      a.id = "fos-sec-link";
      a.href = "${OUTSIDE}";
      a.target = "_blank";
      a.textContent = "a link that asks for a new window";
      a.style.cssText = "position:fixed;left:10px;top:10px;padding:10px;display:block";
      document.body.appendChild(a);
    })()`);
    // electronegativity's AUXCLICK_JS_CHECK: a middle click asks for a new
    // window; the window-open handler denies it.
    await page.click("#fos-sec-link", { button: "middle" });
    await page.click("#fos-sec-link");
    await page.waitForTimeout(750);
    expect(await count()).toEqual(before);

    // The navigation lock keeps the window on the web app.
    await page.evaluate(`location.href = "${OUTSIDE}"`);
    await page.waitForTimeout(750);
    expect(page.url()).toBe(served.url);
    expect(logs.join("")).toContain("blocked navigation outside FounderOS");
  } catch (error) {
    console.log(logs.join(""));
    throw error;
  } finally {
    await app.close();
    await served.close();
  }
});
