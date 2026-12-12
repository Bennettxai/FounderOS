// W03 follow-up (2026-11-26): hidden Electron runs opened the real macOS file
// picker on the owner's screen, because the flicker crawler presses every
// upload control and in Electron that click is a real user gesture. Every
// launched app now intercepts the file chooser (../file-chooser.ts). Here, in
// the packaged window, a click on a file input fires Playwright's
// `filechooser` event, and no open panel appears: macOS draws NSOpenPanel in
// its own process (openAndSavePanelService), so the check is that no new one
// starts while the click runs, and that the app opened no window of its own.

import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { freePort } from "./server";
import { launchPackaged, mainUrl } from "./launch";

const panelPids = (): string[] =>
  execFileSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" })
    .split("\n")
    .filter((l) => /openAndSavePanelService/i.test(l))
    .map((l) => l.trim().split(/\s+/)[0]!)
    .filter(Boolean);

test("a click on a file input in the packaged window is intercepted: the filechooser event fires and no open panel starts", async () => {
  test.setTimeout(300_000);
  // A dead port: the window shows its own app://localhost/connect page, no server needed.
  const { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: `http://127.0.0.1:${await freePort()}` });
  try {
    const page = await app.firstWindow();
    await expect.poll(() => mainUrl(app), { timeout: 30_000 }).toMatch(/^app:\/\/localhost\/connect\?/);
    await page.waitForLoadState("domcontentloaded");
    // An upload control the way the app draws them: a label over a hidden file input.
    await page.evaluate(() => {
      const d = (globalThis as unknown as { document: { body: { insertAdjacentHTML(p: string, h: string): void } } }).document;
      d.body.insertAdjacentHTML("beforeend", '<label data-testid="pick" style="position:fixed;left:8px;top:8px;padding:8px">Attach files<input type="file" style="display:none" multiple></label>');
    });
    const windowsBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const before = new Set(panelPids());
    const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
    await page.getByTestId("pick").click();
    const fc = await chooser;
    expect(fc.isMultiple()).toBe(true);
    await page.waitForTimeout(1500);
    const started = panelPids().filter((p) => !before.has(p));
    expect(started, "open-panel processes started by the click").toEqual([]);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windowsBefore);
    // Nothing was chosen: the input stays empty.
    expect(await page.evaluate(() => ((globalThis as unknown as { document: { querySelector(s: string): { files: { length: number } } } }).document.querySelector('[data-testid="pick"] input')).files.length)).toBe(0);
  } catch (e) {
    console.log(logs.join(""));
    throw e;
  } finally {
    await app.close();
  }
});
