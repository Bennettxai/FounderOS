import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { VISUAL_DEVICE, VISUAL_VIEWPORT } from './env';

/**
 * The flicker harness (W03-09). Its own production bundle (`vite build` into
 * dist-visual, then `vite preview` on FOS_VISUAL_PORT, 5390 by default),
 * never the dev server. The API is a dead port (FOS_E2E_API_URL, 8899)
 * answered by the e2e mocks. Headless bundled Chromium, 1400 x 900 at device
 * scale 2 (research 05's measuring setup).
 *
 * The projects, in order:
 * - visual-selftest: the planted defects (W03-22), before any real route.
 * - visual-dom: frost, bounce, layout shift, clip, fit, collapsibles, and
 *   the P2 gap probes that read the DOM: hover-only surfaces (W03-26),
 *   nested menus (W03-27) and keyboard paths (W03-28). Exact DOM probes,
 *   FOS_VISUAL_WORKERS workers, 4 by default.
 * - visual-frames: the per-route frame passes (idle, scroll, resize, mode
 *   switch), sharded by route (W03-25, CR20b): each route and mode is one
 *   group that stays on one worker, and FOS_VISUAL_FRAMES_WORKERS groups run
 *   at once (3 by default). It runs after visual-dom, so the DOM workers
 *   never share the machine with it.
 * - visual-frames-solo: the passes whose budget is a dropped-frame count,
 *   on one worker with the machine to themselves: the compositor budgets
 *   (W03-02, W03-04), the drags (W03-29: 2 of 30 frames; beside two other
 *   frame workers the same queue-row drag dropped 3 to 5, alone 0) and the
 *   ground-shift timelines.
 * - visual-pixels: the pixel probe (report-only in P1) on the DOM workers.
 *
 * `npm run test:visual` (run.mjs) builds once and runs the phases one after
 * another with --no-deps, so a DOM failure never hides the frame
 * measurements; after the e2e run and never beside it.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '../..');
const port = Number(process.env.FOS_VISUAL_PORT || 5390);
// The mocks read this when they load; workers inherit it from here.
process.env.FOS_E2E_API_URL ??= 'http://127.0.0.1:8899';
const api = process.env.FOS_E2E_API_URL;
const baseURL = `http://127.0.0.1:${port}`;
const domWorkers = Number(process.env.FOS_VISUAL_WORKERS || 4);
/** W03-25: how many route groups of the frame phase run at once (CR20b's shards). */
const frameWorkers = Number(process.env.FOS_VISUAL_FRAMES_WORKERS || 3);
/** The build the preview serves: dist-visual by default; FOS_VISUAL_DIST puts it elsewhere (a builder's scratch). */
const dist = process.env.FOS_VISUAL_DIST || 'dist-visual';

const browser = {
  ...devices['Desktop Chrome'],
  viewport: VISUAL_VIEWPORT,
  ...VISUAL_DEVICE,
  baseURL,
  headless: true,
  trace: 'off' as const,
  // no locator waits a whole test's timeout for a control a route doesn't have
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
};

export default defineConfig({
  testDir: here,
  testMatch: /.*\.vis\.ts$/,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: domWorkers,
  timeout: 20 * 60_000,
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  globalSetup: path.join(here, 'global-setup.ts'),
  globalTeardown: path.join(here, 'global-teardown.ts'),
  use: browser,
  projects: [
    { name: 'visual-selftest', testMatch: /selftest\.vis\.ts$/, workers: 1, fullyParallel: false },
    {
      name: 'visual-dom',
      testMatch: /(triggers|frost-scope|clip|collapsibles|fit|hover|menus|keyboard)\.vis\.ts$/,
      dependencies: ['visual-selftest'],
      workers: domWorkers,
    },
    {
      name: 'visual-frames',
      testMatch: /compositor\.vis\.ts$/,
      dependencies: ['visual-dom'],
      workers: frameWorkers,
      fullyParallel: true,
    },
    {
      name: 'visual-frames-solo',
      testMatch: /(motion|overlay|drag|ground-shift)\.vis\.ts$/,
      dependencies: ['visual-frames'],
      workers: 1,
      fullyParallel: false,
    },
    // The pixel probe scores leave-and-return with animations at a quarter speed, so a busy machine costs it
    // frames, not verdicts (the self-test's plants score 0.6 to 1.5 % beside 4 DOM workers); it runs on the DOM
    // workers after the compositor passes, which keep the machine to themselves. Report-only in P1 (W03-14).
    { name: 'visual-pixels', testMatch: /pixels\.vis\.ts$/, dependencies: ['visual-frames-solo'], workers: domWorkers },
  ],
  webServer: {
    command: `npx vite build --outDir ${dist} --emptyOutDir --logLevel warn && npx vite preview --outDir ${dist} --port ${port} --strictPort --host 127.0.0.1`,
    cwd: webDir,
    url: baseURL,
    reuseExistingServer: process.env.FOS_VISUAL_REUSE === '1',
    timeout: 10 * 60_000,
    env: { VITE_FOS_API_URL: api, FOS_WEB_PORT: String(port) },
  },
});
