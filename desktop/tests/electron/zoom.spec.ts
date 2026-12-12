// W02-17 in the real main process, hidden (FOS_HIDE_WINDOW=1): the View
// menu's zoom handlers stay within 100% to 150%, Ctrl+wheel (zoom-changed)
// is clamped the same way, and the traffic lights follow the top bar's centre
// line at each step. The renderer is the static fixture over app://.

import { expect, test, type ElectronApplication } from "@playwright/test";
import { fixtureDir, launch } from "./helpers";

interface ZoomDiag {
  mainWindowId(): number;
  zoom: { in(): number | null; out(): number | null; reset(): number | null };
}

const main = <T>(app: ElectronApplication, fn: string) =>
  app.evaluate(({ BrowserWindow }, src) => {
    const d = (globalThis as unknown as { __fosMainDiagnostics: ZoomDiag }).__fosMainDiagnostics;
    const win = BrowserWindow.fromId(d.mainWindowId())!;
    return new Function("d", "win", `return (${src})(d, win)`)(d, win);
  }, fn) as Promise<T>;

test.skip(process.platform !== "darwin", "the Mac shell (traffic lights)");

test("W02-17: zoom in and out stop at 150% and 100%, Ctrl+wheel is clamped, the lights follow", async () => {
  const { app, logs } = await launch({ FOS_RENDERER_DIR: fixtureDir });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const factor = () => main<number>(app, "(d, win) => win.webContents.getZoomFactor()");
    const lights = () => main<{ x: number; y: number }>(app, "(d, win) => win.getWindowButtonPosition()");

    expect(await factor()).toBe(1);
    expect(await lights()).toEqual({ x: 18, y: 21 });

    const seen: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < 10; i++) {
      await main(app, "(d) => d.zoom.in()");
      seen[String(await factor())] = await lights();
    }
    expect(await factor()).toBe(1.5);
    expect(seen).toEqual({ "1.1": { x: 18, y: 24 }, "1.25": { x: 18, y: 28 }, "1.5": { x: 18, y: 35 } });

    for (let i = 0; i < 10; i++) await main(app, "(d) => d.zoom.out()");
    expect(await factor()).toBe(1);
    expect(await lights()).toEqual({ x: 18, y: 21 });

    await main(app, "(d) => { d.zoom.in(); d.zoom.in(); }");
    expect(await factor()).toBe(1.25);
    await main(app, "(d) => d.zoom.reset()");
    expect(await factor()).toBe(1);

    // Ctrl+wheel: Chromium emits zoom-changed. Six "in"s end at 1.5, never 2.0.
    for (let i = 0; i < 6; i++) await main(app, "(d, win) => win.webContents.emit('zoom-changed', {}, 'in')");
    expect(await factor()).toBe(1.5);
    expect(await lights()).toEqual({ x: 18, y: 35 });

    // A zoom set to 2.0 behind the handlers' back (a stored per-origin level)
    // is clamped on the next load.
    await main(app, "(d, win) => win.webContents.setZoomFactor(2)");
    expect(await factor()).toBe(2);
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(factor).toBe(1.5);
    expect(await lights()).toEqual({ x: 18, y: 35 });

    // The page lays out at the window width / zoom (research 05 §3).
    await main(app, "(d) => d.zoom.reset()");
    await main(app, "(d, win) => win.setContentSize(1024, 700)");
    await main(app, "(d) => { d.zoom.in(); d.zoom.in(); d.zoom.in(); }");
    await expect
      .poll(async () => Math.abs((await page.evaluate(() => (globalThis as unknown as { innerWidth: number }).innerWidth)) - 1024 / 1.5))
      .toBeLessThanOrEqual(1);
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});
