// For Brody's review (W02-08): the hidden window's top-left corner, the
// signed-in frame with the FounderOS mark below the traffic lights, captured
// with webContents.capturePage and written to
// research/v2/parity/shell-topleft.png.
//
// Opt-in, because it writes a tracked file: FOS_CAPTURE_SHELL=1 and
// FOS_CAPTURE_WEB_DIST=<a web/dist build>. The window runs that build over
// app:// (with its CSP) on the web e2e mocks (web/tests/e2e/mock-api.ts), so
// no server is needed.
//
// The traffic lights are drawn by macOS outside the page, so capturePage
// can't include them: the outlines on the image mark where the window says
// they are (getWindowButtonPosition) at the button size window-chrome.ts
// assumes. W03-31 M-04 checks the real ones on the Mac.

import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createCanvas, loadImage } from "canvas";
import { desktopDir, launch, tempDir, type MainDiagnostics } from "./helpers";

const repo = path.resolve(desktopDir, "..");
const OUT = path.join(repo, "research/v2/parity/shell-topleft.png");
const API = "http://127.0.0.1:9";

test("capture the top-left corner of the signed-in frame", async () => {
  const dist = process.env.FOS_CAPTURE_WEB_DIST;
  test.skip(process.env.FOS_CAPTURE_SHELL !== "1" || !dist, "opt-in: FOS_CAPTURE_SHELL=1 FOS_CAPTURE_WEB_DIST=<web build>");
  test.setTimeout(120_000);

  // The web e2e mocks, on the dead API address the window is given.
  process.env.FOS_E2E_API_URL = API;
  const mockModule = path.join(repo, "web/tests/e2e/mock-api.ts");
  const { mockApi } = (await import(mockModule)) as { mockApi: (page: unknown, opts?: object) => Promise<unknown> };

  const renderer = path.join(tempDir("capture"), "dist");
  fs.cpSync(dist!, renderer, { recursive: true });
  const { app, logs } = await launch({ FOS_RENDERER_DIR: renderer, FOUNDEROS_API_URL: API });
  try {
    const page = await app.firstWindow();
    await mockApi(page, { welcomeChecked: true });
    await page.addInitScript(() => {
      const g = globalThis as unknown as { localStorage: { setItem(k: string, v: string): void }; document: { cookie: string } };
      g.localStorage.setItem("fos-workspace-id", "ws-e2e");
      g.document.cookie = `fos-appearance=${encodeURIComponent(JSON.stringify({ ground: "grey" }))}; path=/`;
    });
    await page.goto("app://localhost/");
    await expect(page.locator('[data-slot="sidebar-header"] [data-brand-mark]:visible')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("html")).toHaveAttribute("data-shell", "desktop-darwin");
    await page.waitForTimeout(1500); // let the arrival animation settle

    const shot = await app.evaluate(async ({ BrowserWindow }) => {
      const id = (globalThis as unknown as { __fosMainDiagnostics: MainDiagnostics }).__fosMainDiagnostics.mainWindowId()!;
      const win = BrowserWindow.fromId(id)!;
      const image = await win.webContents.capturePage({ x: 0, y: 0, width: 380, height: 160 });
      return { png: image.toPNG().toString("base64"), size: image.getSize(), lights: win.getWindowButtonPosition(), bounds: win.getContentBounds() };
    });
    expect(shot.lights).toEqual({ x: 18, y: 21 });
    const lights = shot.lights!;
    const img = await loadImage(Buffer.from(shot.png, "base64"));
    const scale = img.width / 380;
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    // Outlines where macOS puts the three 14 px buttons, 20 px apart.
    ctx.strokeStyle = "#ff5f57";
    ctx.lineWidth = 1.5 * scale;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc((lights.x + 7 + i * 20) * scale, (lights.y + 7) * scale, 7 * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    // The top bar's centre line (y 28) the lights are centred on.
    ctx.setLineDash([4 * scale, 4 * scale]);
    ctx.strokeStyle = "#9fc6ff";
    ctx.beginPath();
    ctx.moveTo(0, 28 * scale);
    ctx.lineTo(img.width, 28 * scale);
    ctx.stroke();
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, canvas.toBuffer("image/png"));

    const mark = (await page.locator('[data-slot="sidebar-header"] [data-brand-mark]:visible').boundingBox())!;
    test.info().annotations.push({
      type: "geometry",
      description: `lights at ${JSON.stringify(shot.lights)} (end near x 70, y 35); mark at x ${mark.x}, y ${mark.y}, ${mark.width} x ${mark.height}; capture ${shot.size.width} x ${shot.size.height}`,
    });
    console.log(`[capture] wrote ${path.relative(repo, OUT)}: lights ${JSON.stringify(shot.lights)}, mark at ${mark.x},${mark.y} ${mark.width}x${mark.height}`);
    expect(mark.y).toBeGreaterThanOrEqual(44);
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});
