// The Mac shell in the real Electron main process, hidden (FOS_HIDE_WINDOW=1):
// - W02-06: data-shell="desktop-darwin" from window.fos.platform, before first paint;
// - W02-23: no global Cmd+Space, Cmd+D or Option+Space; Quick Chat only when on;
// - W02-24: the input watchdog recovers a window whose input stops arriving,
//   keeping its route, and leaves a healthy one alone; plus the headless
//   attempts to reproduce the freeze after a window drag.
//
// The renderer is a copy of the real web/index.html (its pre-paint script,
// under the real CSP over app://) with a stand-in body, so these run without
// building web/.

import fs from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { desktopDir, launch, tempDir, type MainDiagnostics } from "./helpers";

const webDir = path.resolve(desktopDir, "../web");

interface Diag extends MainDiagnostics {
  watchdog: {
    check(reason: string): Promise<string>;
    stats(): { probes: number; recoveries: number; last: string | null } | null;
  };
}

const diag = <T>(app: ElectronApplication, fn: (d: Diag) => T | Promise<T>) =>
  app.evaluate((_electron, src) => {
    const d = (globalThis as unknown as { __fosMainDiagnostics: Diag }).__fosMainDiagnostics;
    return new Function("d", `return (${src})(d)`)(d);
  }, fn.toString()) as Promise<T>;

// A stand-in body shaped like the signed-in frame: a 56 px top bar with
// controls (the kit's data-slot hooks, so the real shell.css applies), and
// click targets below it that count what reaches the page.
const BODY = `
  <div data-slot="sidebar-wrapper" style="display:flex;min-height:100vh">
    <div data-slot="sidebar" data-state="expanded" style="width:240px">
      <div data-slot="sidebar-inner"><div data-slot="sidebar-header" style="padding:12px"><span>FounderOS</span></div></div>
    </div>
    <main data-slot="sidebar-inset" style="flex:1">
      <header data-slot="app-topbar" style="height:56px;display:flex;align-items:center;gap:12px;padding:0 24px">
        <button id="trigger" style="width:28px;height:28px">=</button>
        <span style="flex:1">Studio</span>
        <input id="search" placeholder="Search" style="width:200px" />
      </header>
      <section id="targets" style="display:grid;grid-template-columns:repeat(5,80px);gap:12px;padding:24px"></section>
    </main>
  </div>
  <script type="module" src="/assets/shell-probe.js"></script>`;

const PROBE_JS = `
const grid = document.getElementById("targets");
window.__clicks = 0;
for (let i = 0; i < 20; i++) {
  const b = document.createElement("button");
  b.textContent = "T" + i;
  b.id = "t" + i;
  b.style.height = "40px";
  b.addEventListener("click", () => { window.__clicks++; });
  grid.appendChild(b);
}
document.getElementById("trigger").addEventListener("click", () => { window.__clicks++; });
document.documentElement.dataset.probeReady = "1";
`;

function renderer(opts: { shellCss: boolean }): string {
  const dir = path.join(tempDir("shell"), "dist");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  let html = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  html = html.replace(/<script type="module" src="\/src\/main\.tsx"><\/script>/, "");
  html = html.replace('<div id="root"></div>', BODY);
  if (opts.shellCss) {
    html = html.replace("</head>", '<link rel="stylesheet" href="/assets/shell.css" /></head>');
    fs.copyFileSync(path.join(webDir, "src/styles/shell.css"), path.join(dir, "assets/shell.css"));
  }
  fs.writeFileSync(path.join(dir, "index.html"), html);
  fs.writeFileSync(path.join(dir, "assets/shell-probe.js"), PROBE_JS);
  return dir;
}

async function open(env: Record<string, string>, opts: { shellCss?: boolean; userData?: string } = {}) {
  const launched = await launch({ FOS_RENDERER_DIR: renderer({ shellCss: opts.shellCss ?? true }), ...env }, { userData: opts.userData });
  const page = await launched.app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { ...launched, page };
}

const clicks = (page: Page) => page.evaluate(() => (globalThis as unknown as { __clicks: number }).__clicks);

test.skip(process.platform !== "darwin", "the Mac shell");

test("W02-06: <html data-shell> is desktop-darwin at DOMContentLoaded, under the real CSP", async () => {
  const { app, page, logs } = await open({});
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  try {
    // The pre-paint script ran (its hash is in the CSP) and saw window.fos.platform.
    const attrs = await page.evaluate(() => {
      const d = (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string> } } }).document.documentElement.dataset;
      return { shell: d.shell, ground: d.ground };
    });
    expect(attrs.shell).toBe("desktop-darwin");
    expect(attrs.ground).toMatch(/^(grey|white|black|dots)$/);
    expect(await page.evaluate(() => (globalThis as unknown as { fos: { platform: string } }).fos.platform)).toBe("darwin");
    expect(violations).toEqual([]);
    // The window's chrome: lights at {18, 21} (W02-08).
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.getWindowButtonPosition())).toEqual({ x: 18, y: 21 });
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});

test("W02-23: Cmd+Space, Cmd+D and Option+Space are never global; Quick Chat is Cmd+Shift+Space, only while on", async () => {
  // An upstream profile that stored Spotlight and voice shortcuts.
  const upstream = tempDir("profile-upstream");
  fs.writeFileSync(
    path.join(upstream, "shortcuts.json"),
    JSON.stringify({ shortcuts: { quickChat: "CommandOrControl+Space", spotlight: "CommandOrControl+Space", voiceInput: "CommandOrControl+D" }, accessibilityPrompted: false }),
  );
  const off = tempDir("profile-off");
  fs.writeFileSync(path.join(off, "shortcuts.json"), JSON.stringify({ quickChatEnabled: false }));

  for (const [name, userData, expected] of [
    ["fresh profile", undefined, ["CommandOrControl+Shift+Space"]],
    ["upstream profile", upstream, ["CommandOrControl+Shift+Space"]],
    ["Quick Chat off", off, []],
  ] as const) {
    // FOUNDEROS_NO_GLOBAL_SHORTCUTS=0: this test is about what the app registers.
    const { app, logs } = await open({ FOUNDEROS_NO_GLOBAL_SHORTCUTS: "0" }, { userData });
    try {
      // Shortcuts register once start-up reaches the popup system.
      await expect.poll(() => logs.join("").includes("Popup system initialized"), { timeout: 20_000 }).toBe(true);
      const registered = await app.evaluate(({ globalShortcut }) => ({
        cmdSpace: globalShortcut.isRegistered("CommandOrControl+Space"),
        cmdD: globalShortcut.isRegistered("CommandOrControl+D"),
        altSpace: globalShortcut.isRegistered("Alt+Space"),
        quickChat: globalShortcut.isRegistered("CommandOrControl+Shift+Space"),
      }));
      expect({ cmdSpace: registered.cmdSpace, cmdD: registered.cmdD, altSpace: registered.altSpace }, name).toEqual({ cmdSpace: false, cmdD: false, altSpace: false });
      expect(await diag(app, (d) => d.globalShortcuts()), name).toEqual([...expected]);
      if (expected.length === 0) expect(registered.quickChat, name).toBe(false);
      // Another app (a developer's running FounderOS) may hold Cmd+Shift+Space.
      test.info().annotations.push({ type: name, description: `Cmd+Shift+Space registered here: ${registered.quickChat}` });
      // No Accessibility prompt: global shortcuts don't need it.
      expect(logs.join("")).not.toMatch(/accessibility/i);
    } finally {
      await app.close();
    }
  }
});

test("W02-24: a healthy window is left alone; when input stops reaching the page, the watchdog reloads it on the same route", async () => {
  // Two launches' worth of waiting: the 3 s throttle, two failed probes, a new renderer.
  test.setTimeout(150_000);
  const { app, page, logs } = await open({});
  try {
    await page.goto("app://localhost/studio/footage?tab=ingest");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("html")).toHaveAttribute("data-probe-ready", "1");

    // Healthy: the synthetic move reaches the page.
    expect(await diag(app, (d) => d.watchdog.check("test"))).toBe("healthy");
    expect(await diag(app, (d) => d.watchdog.stats()!.recoveries)).toBe(0);

    // Inject the fault: Chromium drops every input event before the page,
    // as when the input pipe is closed (the page itself keeps running).
    await app.evaluate(async ({ BrowserWindow }) => {
      const dbg = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.webContents.debugger;
      dbg.attach("1.3");
      await dbg.sendCommand("Input.setIgnoreInputEvents", { ignore: true });
    });
    // Past the watchdog's 3 s throttle since the check above.
    await page.waitForTimeout(3100);
    // The trigger Brody hit: a window move ends.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.emit("moved");
    });
    await expect.poll(() => diag(app, (d) => d.watchdog.stats()!.recoveries), { timeout: 15_000 }).toBe(1);
    await app.evaluate(async ({ BrowserWindow }) => {
      const dbg = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.webContents.debugger;
      try {
        await dbg.sendCommand("Input.setIgnoreInputEvents", { ignore: false });
      } catch {
        /* the session may have ended with the old renderer */
      }
      if (dbg.isAttached()) dbg.detach();
    });

    // The route survived, in a new renderer, and input works again. (The
    // Playwright page is tied to the old renderer, so read through main.)
    const mainState = () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const wc = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.webContents;
        const ready = wc.isLoading() ? null : await wc.executeJavaScript("document.documentElement.dataset.probeReady || null").catch(() => null);
        return { url: wc.getURL(), crashed: wc.isCrashed(), ready };
      });
    await expect.poll(mainState, { timeout: 15_000 }).toEqual({ url: "app://localhost/studio/footage?tab=ingest", crashed: false, ready: "1" });
    await expect.poll(() => diag(app, (d) => d.watchdog.check("test")), { timeout: 10_000 }).toBe("healthy");
    expect(logs.join("")).toContain("input isn't reaching the page after a window move");
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});

// The freeze (2026-11-23): after a drag attempt on the top bar the window took
// no clicks. A native window drag can't be synthesised headlessly (AppKit
// handles it before Chromium, and the window here is hidden), so this sends
// the same mouse sequences straight into the page's input path, 20 drags on
// the top bar, with and without the drag region, then checks that 20 clicks
// on 20 targets all land. W03-31 M-05 repeats it by hand on the Mac.
for (const withRegion of [true, false]) {
  test(`W02-24: 20 drag attempts on the top bar ${withRegion ? "with" : "without"} the drag region, then 20 clicks all land`, async () => {
    const { app, page, logs } = await open({}, { shellCss: withRegion });
    try {
      await expect(page.locator("html")).toHaveAttribute("data-probe-ready", "1");
      const region = await page.evaluate(() => {
        const g = globalThis as unknown as { document: { querySelector(s: string): object }; getComputedStyle(e: object): { getPropertyValue(p: string): string } };
        return g.getComputedStyle(g.document.querySelector('[data-slot="app-topbar"]')).getPropertyValue("-webkit-app-region");
      });
      expect(region).toBe(withRegion ? "drag" : "none");
      for (let i = 0; i < 20; i++) {
        await app.evaluate(({ BrowserWindow }, n) => {
          const wc = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.webContents;
          const y = 28;
          wc.sendInputEvent({ type: "mouseDown", x: 600, y, button: "left", clickCount: 1 });
          for (let s = 1; s <= 8; s++) wc.sendInputEvent({ type: "mouseMove", x: 600 + s * 12 + n, y: y + s * 4, button: "left" });
          wc.sendInputEvent({ type: "mouseUp", x: 700 + n, y: y + 32, button: "left", clickCount: 1 });
        }, i);
        // ...and through Chromium's own input dispatch (what DevTools uses).
        await page.mouse.move(620, 28);
        await page.mouse.down();
        await page.mouse.move(720, 60, { steps: 6 });
        await page.mouse.up();
      }
      const before = await clicks(page);
      for (let i = 0; i < 20; i++) {
        const box = (await page.locator(`#t${i}`).boundingBox())!;
        await app.evaluate(({ BrowserWindow }, p) => {
          const wc = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!.webContents;
          wc.sendInputEvent({ type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 });
          wc.sendInputEvent({ type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 });
        }, { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
      }
      await expect.poll(() => clicks(page)).toBe(before + 20);
      expect(await diag(app, (d) => d.watchdog.stats()!.recoveries)).toBe(0);
      expect(logs.join("")).not.toMatch(/WidgetInputHandler|Window move completed/);
    } catch (e) {
      console.log(logs.join(""));
      throw e;
    } finally {
      await app.close();
    }
  });
}

test("W02-16: minimum size: setSize(800, 600) leaves the window at 1024 x 700", async () => {
  const { app, logs } = await open({});
  try {
    const size = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.fromId((globalThis as unknown as { __fosMainDiagnostics: { mainWindowId(): number } }).__fosMainDiagnostics.mainWindowId())!;
      win.setSize(800, 600);
      return { size: win.getSize(), min: win.getMinimumSize() };
    });
    expect(size.min).toEqual([1024, 700]);
    expect(size.size).toEqual([1024, 700]);
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});
