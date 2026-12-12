// W06-47: the Brain on the GPU in the packaged app. The app runs hidden
// (FOS_HIDE_WINDOW=1) on a Go server of this checkout (server.ts, fakes on,
// with a scratch OptimalEngine: test-server.mjs --oe)
// serving a web build with the test hooks (VITE_FOS_TEST_HOOKS=1: `kgTime`,
// `__kgStats`, `__kgBrain`), made here in a temp folder, never web/dist
// (FOS_GO_WEB_DIR_HOOKS reuses one). In the packaged window: WebGL2 on a
// hardware renderer (not SwiftShader or another software one), the Brain's
// engine picks webgl2, and with the clock frozen (`?kgTime`) it draws a frame
// that holds still: frames stop once it is drawn, and that frame's pixels
// (read from the drawing buffer as it is drawn) are a drawing, not empty. No fps is measured: a hidden window throttles
// requestAnimationFrame (W06 §11), so the perf numbers come from perf-gl.

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { launchPackaged, mainUrl, tempDir } from "./launch";
import { setUpTwoStep } from "./mfa";
import { startServer, type TestServer } from "./server";

const run = promisify(execFile);
/* Browser-side code here is typed loosely: desktop's tsconfig has no DOM lib. */
type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const webDir = path.resolve(__dirname, "../../../../web");
/** Software renderers (web/tests/e2e/gl/gl-helpers.ts). */
const SOFTWARE = /SwiftShader|llvmpipe|Software|Basic Render/i;
/** The clock the page loads on; the entrance starts there and settles 1,500 ms later. */
const FROZEN_MS = 4000;
/** The frozen frame read back: the settled scene. */
const FRAME_MS = FROZEN_MS + 3000;

let server: TestServer;

async function hooksBuild(): Promise<string> {
  if (process.env.FOS_GO_WEB_DIR_HOOKS) return process.env.FOS_GO_WEB_DIR_HOOKS;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fos-web-hooks-")), "dist");
  await run("npx", ["vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], {
    cwd: webDir,
    env: { ...process.env, VITE_FOS_TEST_HOOKS: "1" },
    timeout: 600_000,
    maxBuffer: 32 << 20,
  });
  return out;
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  // A clean checkout's first scratch engine compiles RocksDB (oe-scratch.mjs).
  test.setTimeout(3_000_000);
  // A scratch engine (its own key and data, keyword search), so the notes
  // seeded below are real engine contexts; never :4200.
  server = await startServer({ webDir: await hooksBuild(), oe: { embedder: "none" } });
});
test.afterAll(async () => {
  await server?.stop();
});

test("the packaged app draws the Brain with WebGL2 on a hardware renderer, and a frozen frame (kgTime) holds", async () => {
  test.setTimeout(600_000);
  const { app, logs } = await launchPackaged({ FOUNDEROS_API_URL: server.url }, { userData: tempDir("brain-gpu") });
  try {
    const page = await app.firstWindow();
    // A hidden window throttles its frames; the frozen frame still has to be drawn.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setBackgroundThrottling(false)));
    await expect.poll(() => mainUrl(app), { timeout: 60_000 }).toMatch(new RegExp(`^${server.url}/login`));
    await page.getByRole("button", { name: "Create an account" }).click();
    await page.getByLabel("Name").fill("GPU Owner");
    await page.getByLabel("Email").fill("gpu-owner@packaged.test");
    await page.getByLabel("Password").fill(`Gpu-${crypto.randomBytes(8).toString("hex")}!`);
    await page.getByRole("button", { name: "Create account" }).click();
    // An owner sets up two-step sign-in before any workspace route answers (W01-SEC-06b).
    await setUpTwoStep(page);
    await page.waitForURL(/\/welcome/, { timeout: 60_000 });

    // The renderer Electron's GPU process gives a WebGL2 context.
    const gpu = await page.evaluate(() => {
      const c = (globalThis as Loose).document.createElement("canvas");
      const gl = c.getContext("webgl2");
      if (!gl) return { webgl2: false, renderer: "", vendor: "" };
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      return {
        webgl2: true,
        renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
        vendor: String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
      };
    });
    console.log(`brain-gpu: ${gpu.vendor}; ${gpu.renderer}`);
    test.info().annotations.push({ type: "renderer", description: gpu.renderer });
    expect(gpu.webgl2, "WebGL2").toBe(true);
    expect(gpu.renderer).not.toMatch(SOFTWARE);

    // Something to draw: four departments, and notes in folders named after
    // them (the OE fake), so the rest layout has seats, files and core dots.
    const seeded = await page.evaluate(async () => {
      const g = globalThis as Loose;
      const ws = g.localStorage.getItem("fos-workspace-id") ?? "";
      const csrf = (await (await g.fetch("/api/v1/auth/csrf", { credentials: "include" })).json()).csrf_token as string;
      const post = async (path: string, body: unknown) =>
        (
          await g.fetch(`/api/v1/fos${path}`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws, "X-CSRF-Token": csrf, "Idempotency-Key": g.crypto.randomUUID() },
            body: JSON.stringify(body),
          })
        ).status as number;
      const codes: number[] = [];
      const tokens = ["chart-1", "chart-2", "chart-3", "chart-4"];
      for (const [i, name] of ["Sales", "Marketing", "Operations", "Finance"].entries()) {
        codes.push(await post("/settings/departments", { name, colour_token: tokens[i] }));
        for (let i = 0; i < 3; i++) codes.push(await post("/brain/ingest/text", { title: `${name} note ${i + 1}`, text: `${name} working note ${i + 1}.`, node: name.toLowerCase() }));
      }
      return codes;
    });
    expect(seeded.every((c) => c === 201), `seed answers ${seeded.join(",")}`).toBe(true);

    // The Brain with the clock frozen.
    await page.goto(`${server.url}/brain?kgTime=${FROZEN_MS}`);
    await page.waitForFunction(() => (globalThis as Loose).__kgBrain?.ready === true, null, { timeout: 60_000 });
    const engine = await page.evaluate(() => {
      const w = globalThis as Loose as { __kgBrain: { renderer(): string; seats(): number; ids(): string[] }; __kgStats?: { renderer: string | null } };
      return { renderer: w.__kgBrain.renderer(), stats: w.__kgStats?.renderer ?? null, seats: w.__kgBrain.seats(), nodes: w.__kgBrain.ids().length };
    });
    console.log(`brain-gpu: ${engine.seats} seats, ${engine.nodes} nodes in the scene`);
    expect(engine.renderer).toBe("webgl2");
    expect(engine.seats, "departments seated").toBe(4);
    expect(engine.stats).toBe("webgl2");
    await expect(page.getByTestId("kg-stage").locator('[data-renderer="webgl2"] > canvas')).toBeVisible();

    // The scene's later inputs land before stillness is judged: the dive's payload (a rebuild when the orb is
    // live), every department's focus extras (W06-19, one rebuild at rest) and the agents' avatar sprites
    // (W05-16, one draw when the atlas lands). Each is a frame; on a loaded machine the server answers them
    // seconds late, and a one-second still window between two of them read as settled (2 more frames after).
    await page.waitForFunction(
      () => {
        const g = globalThis as Loose;
        const b = g.__kgBrain;
        const live = !!g.document.querySelector('[data-testid="brain-orb"][data-state="live"]');
        const agents = b.ids("agent").length;
        return (b.coreLoaded() || !live) && b.extrasLoaded() && (agents === 0 || (g.__kgStats?.sprites ?? 0) > 0);
      },
      null,
      { timeout: 60_000 },
    );
    // Frames stop once the frozen frame is drawn: nothing moves on a frozen clock.
    const frames = () => page.evaluate(() => ((globalThis as Loose).__kgStats as { frames: number }).frames);
    await expect.poll(frames, { timeout: 30_000 }).toBeGreaterThan(0);
    let last = -1;
    await expect
      .poll(
        async () => {
          const f = await frames();
          const still = f === last;
          last = f;
          return still;
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toBe(true);
    const held = await frames();
    await page.waitForTimeout(1500);
    expect(await frames(), "frames after the frozen frame settled").toBe(held);

    // The frozen frame's pixels. A hidden window isn't composited, so they are
    // read from the drawing buffer in the same frame the engine draws it: the
    // engine's frame callback is queued first (setTime kicks it), ours runs
    // right after, before the buffer is presented and cleared.
    const frame = await page.evaluate(async (t) => {
      const g = globalThis as Loose;
      // The engine's own canvas, under the host that names its renderer.
      const canvas = g.document.querySelector('[data-testid="kg-stage"] [data-renderer="webgl2"] > canvas');
      const gl = canvas.getContext("webgl2");
      const before = g.__kgStats.frames as number;
      return await new Promise<Loose>((resolve) => {
        g.__kgBrain.setTime(t);
        g.requestAnimationFrame(() => {
          const w = gl.drawingBufferWidth as number;
          const h = gl.drawingBufferHeight as number;
          const px = new Uint8Array(w * h * 4);
          // The default framebuffer, whatever the engine left bound.
          const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
          let lit = 0;
          let samples = 0;
          const colours = new Set<number>();
          for (let i = 0; i < w * h; i += 5) {
            const o = i * 4;
            samples++;
            if (Math.max(px[o], px[o + 1], px[o + 2], px[o + 3]) > 8) {
              lit++;
              colours.add(((px[o] >> 3) << 10) | ((px[o + 1] >> 3) << 5) | (px[o + 2] >> 3));
            }
          }
          resolve({ w, h, lit: lit / samples, colours: colours.size, drew: (g.__kgStats.frames as number) - before });
        });
      });
    }, FRAME_MS);
    console.log(`brain-gpu: frozen frame ${frame.w}x${frame.h}: ${(frame.lit * 100).toFixed(1)}% of the buffer drawn, ${frame.colours} colours; ${held} frames before it`);
    test.info().annotations.push({ type: "frozen frame", description: `${frame.w}x${frame.h}, ${(frame.lit * 100).toFixed(1)}% drawn, ${frame.colours} colours` });
    expect(frame.drew, "the engine drew the frame the pixels were read from").toBe(1);
    expect(frame.w).toBeGreaterThan(200);
    expect(frame.lit, "share of the frozen frame the engine drew").toBeGreaterThan(0.005);
    expect(frame.colours, "colours in the frozen frame").toBeGreaterThan(8);
    // And it holds: nothing more is drawn on the frozen clock.
    const after = await frames();
    await page.waitForTimeout(1500);
    expect(await frames()).toBe(after);
  } catch (e) {
    console.log(logs.join(""));
    console.log(server.logs.join("").slice(-3000));
    throw e;
  } finally {
    await app.close();
  }
});
