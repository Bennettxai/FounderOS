import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright on Vite (SPEC §6.15, X17). The API is mocked with page.route
 * (tests/e2e/mock-api.ts) until the Go side and its fakes run here; every call
 * the mock does not answer fails the test.
 *
 * Its own port, so a running `npm run dev` on 5300 is never the thing under test.
 */
const port = Number(process.env.FOS_E2E_PORT || 5399);
export const E2E_BASE_URL = `http://127.0.0.1:${port}`;
export const E2E_API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';

/**
 * Load-sensitive specs (P10 flakes): the Knowledge tree's interactions and
 * Home's first paint run one at a time after the parallel project, then the
 * frame-rate budgets (every *-perf spec) run one at a time after them. They
 * passed alone and failed only under parallel load, so they never share the
 * machine with the parallel run or with each other. Dependencies always run
 * first, so run one of these files alone with `--no-deps`.
 */
const SERIAL = /\/(knowledge-tree|home-first-paint)\.spec\.ts$/;
const PERF = /-perf\.spec\.ts$/;

/**
 * W16 layout parity (spec/v2/workstreams/W16-parity.md §3.9): the `layout`
 * project runs tests/e2e/layout on a production build served by `vite preview`
 * on its own port, at 1440 × 900, dark, reduced motion. The build goes to its
 * own folder (never web/dist) and only starts when the layout project runs.
 */
const LAYOUT = /\/tests\/e2e\/layout\//;
const layoutPort = Number(process.env.FOS_E2E_LAYOUT_PORT || 5398);
export const LAYOUT_BASE_URL = `http://127.0.0.1:${layoutPort}`;
const LAYOUT_DIST = 'node_modules/.cache/fos-layout-dist';
const projectArgs = process.argv.flatMap((a, i, all) => (a === '--project' ? [all[i + 1] ?? ''] : a.startsWith('--project=') ? [a.slice(10)] : []));
const runsLayout = projectArgs.length === 0 || projectArgs.includes('layout');

/**
 * W06-01 perf-gl (spec/v2/workstreams/W06-brain.md §4.1): the graph engine's
 * GPU specs (tests/e2e/gl/*.gl.spec.ts) in headless Google Chrome on the real
 * GPU, one worker, against a production build with the test hooks
 * (VITE_FOS_TEST_HOOKS=1, in web/dist-perf) on its own port, never the dev
 * server. The fixtures are copied beside the build. `gl-fallback` runs the
 * Canvas 2D fallback in the bundled Chromium with WebGL off, on the same build.
 * Port 5395 by default: 5398 is the layout project's.
 */
const GL = /\/tests\/e2e\/gl\//;
const glPort = Number(process.env.FOS_E2E_GL_PORT || 5395);
export const GL_BASE_URL = `http://127.0.0.1:${glPort}`;
const GL_DIST = 'dist-perf';
/** Hardware WebGL in headless Chrome on this Mac: ANGLE on Metal (Chrome 157's default, pinned here). */
export const GL_ARGS = ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'];
const GL_PROJECTS = ['perf-gl', 'gl-fallback'];
const runsGl = projectArgs.length === 0 || projectArgs.some((p) => GL_PROJECTS.includes(p));
/**
 * W14-31 phone projects (spec/v2/workstreams/W14-mobile.md §7, §10): every
 * spec in tests/e2e/phone at 390 x 844 and 430 x 932, isMobile and hasTouch,
 * in Chromium and WebKit; each spec runs light and dark itself (phone/modes.ts).
 * They run on the dev server with the mocked API, like the chromium project.
 *
 * W14-16 to W14-21 `pwa`: the service worker, the manifest, installability and
 * offline reads need a production build (the dev server never registers a
 * service worker), served by `vite preview` on 127.0.0.1 (a trustworthy
 * origin) on its own port, built into its own folder (never web/dist).
 * Installability is Chromium only (CDP).
 */
const PHONE = /\/tests\/e2e\/phone\/[^/]+\.spec\.ts$/;
const PWA_SPECS = /\/tests\/e2e\/(pwa\.spec\.ts|phone\/(offline|pwa-[a-z-]+)\.spec\.ts)$/;
const pwaPort = Number(process.env.FOS_E2E_PWA_PORT || 5397);
export const PWA_BASE_URL = `http://127.0.0.1:${pwaPort}`;
const PWA_DIST = 'node_modules/.cache/fos-pwa-dist';
const PHONE_SIZES = [
  { w: 390, h: 844 },
  { w: 430, h: 932 },
] as const;
export const PHONE_PROJECTS = PHONE_SIZES.flatMap((s) => [`phone-chromium-${s.w}`, `phone-webkit-${s.w}`]);
const runsPwa = projectArgs.length === 0 || projectArgs.includes('pwa');
/**
 * C-01 perf-canvas (spec/v3/workstreams/C-canvas.md §3.8, §4.1): the canvas
 * benchmark and, from P1, the engine's perf scenarios
 * (tests/e2e/canvas/perf/*.canvas.spec.ts) in headless Google Chrome on the
 * real GPU, one worker. The app's production build with the test hooks
 * (which carries the engine's perf page, /__canvas-engine) is built into its
 * own folder (never web/dist or perf-gl's dist-perf) and served by `vite preview`
 * on 127.0.0.1:5394; the fixture origin (iframe pages, terminal and desktop
 * streams) is localhost:5393, a different site, so every fixture iframe is
 * an out-of-process frame. The build's API origin is the fixture origin, so
 * nothing here talks to a running backend. The vitest files beside the specs
 * are never Playwright tests.
 */
const CANVAS_PERF = /\/tests\/e2e\/canvas\/perf\//;
const CANVAS_UNIT = /\/tests\/e2e\/canvas\/.*\.test\.ts$/;
const canvasPort = Number(process.env.FOS_E2E_CANVAS_PORT || 5394);
const canvasFixturePort = Number(process.env.FOS_E2E_CANVAS_FIXTURE_PORT || 5393);
export const CANVAS_BASE_URL = `http://127.0.0.1:${canvasPort}`;
export const CANVAS_FIXTURE_ORIGIN = `http://localhost:${canvasFixturePort}`;
const CANVAS_DIST = 'node_modules/.cache/fos-canvas-dist';
const runsCanvas = projectArgs.length === 0 || projectArgs.includes('perf-canvas');
// Only the projects that need it start the dev server (production-build projects never do).
const runsDev = projectArgs.length === 0 || projectArgs.some((p) => ![...GL_PROJECTS, 'layout', 'pwa', 'perf-canvas'].includes(p));

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: E2E_BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: [SERIAL, PERF, LAYOUT, GL, PHONE, PWA_SPECS, CANVAS_PERF, CANVAS_UNIT] },
    { name: 'serial', testMatch: SERIAL, dependencies: ['chromium'], workers: 1, fullyParallel: false, use: { ...devices['Desktop Chrome'] } },
    // M07-U06 (and M08-U02, M09's canvas): the frame-rate budgets need rAF uncapped (it is otherwise held
    // at the display rate). These flags apply to this project only.
    {
      name: 'perf',
      testMatch: PERF,
      dependencies: ['serial'],
      workers: 1,
      fullyParallel: false,
      use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--disable-frame-rate-limit', '--disable-gpu-vsync'] } },
    },
    {
      name: 'layout',
      testDir: './tests/e2e/layout',
      testMatch: /\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: LAYOUT_BASE_URL,
        headless: true,
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        colorScheme: 'dark',
        reducedMotion: 'reduce',
      },
    },
    ...PHONE_SIZES.flatMap((s) => [
      {
        name: `phone-chromium-${s.w}`,
        testMatch: PHONE,
        testIgnore: PWA_SPECS,
        use: {
          ...devices['Pixel 7'],
          browserName: 'chromium' as const,
          viewport: { width: s.w, height: s.h },
          screen: { width: s.w, height: s.h },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
        },
      },
      {
        name: `phone-webkit-${s.w}`,
        testMatch: PHONE,
        testIgnore: PWA_SPECS,
        use: {
          ...devices['iPhone 15'],
          browserName: 'webkit' as const,
          viewport: { width: s.w, height: s.h },
          screen: { width: s.w, height: s.h },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
        },
      },
    ]),
    {
      name: 'pwa',
      testMatch: PWA_SPECS,
      use: {
        ...devices['Pixel 7'],
        browserName: 'chromium',
        // New headless (the full Chromium build): the headless shell denies notification permission, so push can't be shown.
        channel: 'chromium',
        permissions: ['notifications'],
        baseURL: PWA_BASE_URL,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: 'allow',
      },
    },
    {
      name: 'perf-gl',
      // W03-32: the flicker harness's GPU passes (tests/visual/gpu) join W06's specs here
      testDir: './tests',
      testMatch: /\/tests\/(e2e\/gl|visual\/gpu)\/[^/]+\.gl\.spec\.ts$/,
      workers: 1,
      fullyParallel: false,
      use: {
        browserName: 'chromium',
        channel: 'chrome',
        headless: true,
        baseURL: GL_BASE_URL,
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
        launchOptions: { args: GL_ARGS },
      },
    },
    {
      name: 'perf-canvas',
      testDir: './tests/e2e/canvas/perf',
      testMatch: /\.canvas\.spec\.ts$/,
      workers: 1,
      fullyParallel: false,
      use: {
        browserName: 'chromium',
        channel: 'chrome',
        headless: true,
        baseURL: CANVAS_BASE_URL,
        // A real device scale factor of 2 (a Retina screen), not CDP's emulated one: under emulation xterm.js's
        // WebGL renderer applies the ratio twice and draws every cell at twice its size. The window is sized
        // so the page gets 1440 x 900 (the guard checks it).
        viewport: null,
        launchOptions: { args: [...GL_ARGS, '--force-device-scale-factor=2', '--window-size=1440,987'] },
        // No tracing, video or screenshots: they cost frames, and a parallel run that clears test-results would break them.
        trace: 'off',
        video: 'off',
        screenshot: 'off',
      },
    },
    {
      name: 'gl-fallback',
      testDir: './tests/e2e/gl',
      testMatch: /brain-fallback\.spec\.ts$/,
      workers: 1,
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        headless: true,
        baseURL: GL_BASE_URL,
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: ['--disable-webgl', '--disable-webgl2'] },
      },
    },
  ],
  webServer: [
    ...(runsDev
      ? [
          {
            command: 'npx vite',
            url: E2E_BASE_URL,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            env: { FOS_WEB_PORT: String(port), VITE_FOS_API_URL: E2E_API_URL },
          },
        ]
      : []),
    ...(runsGl
      ? [
          {
            command: `npx vite build --outDir ${GL_DIST} --emptyOutDir --logLevel warn && mkdir -p ${GL_DIST}/__kg-fixtures && cp tests/fixtures/graph/brain-*.json tests/fixtures/graph/instrument-*.json tests/fixtures/graph/creatures-*.json tests/fixtures/graph/docs-*.json tests/fixtures/graph/k6-*.ndjson ${GL_DIST}/__kg-fixtures/ && npx vite preview --outDir ${GL_DIST}`,
            url: `${GL_BASE_URL}/__kg-fixtures/brain-230.json`,
            // Always a fresh build: a server already on the port fails the run instead of being reused.
            reuseExistingServer: false,
            timeout: 600_000,
            env: { FOS_WEB_PORT: String(glPort), VITE_FOS_TEST_HOOKS: '1', VITE_FOS_API_URL: E2E_API_URL },
          },
        ]
      : []),
    ...(runsCanvas
      ? [
          {
            command: `node tests/bench/prepare-canvas.mjs ${CANVAS_DIST} && npx vite preview --outDir ${CANVAS_DIST}`,
            url: `${CANVAS_BASE_URL}/__canvas-fixtures/scenario-a.json`,
            // Always a fresh build: a server already on the port fails the run instead of being reused.
            reuseExistingServer: false,
            timeout: 600_000,
            // Each fixture iframe is on its own site under localhost (f<n>.localhost), so the CSP frames them by wildcard.
            env: { FOS_WEB_PORT: String(canvasPort), VITE_FOS_TEST_HOOKS: '1', VITE_FOS_API_URL: CANVAS_FIXTURE_ORIGIN, FOS_CSP_FRAME_SRC: `http://*.localhost:${canvasFixturePort}` },
          },
          {
            command: 'node tests/bench/fixture-server.ts',
            url: `${CANVAS_FIXTURE_ORIGIN}/health`,
            reuseExistingServer: false,
            timeout: 600_000,
            env: { FOS_E2E_CANVAS_FIXTURE_PORT: String(canvasFixturePort) },
          },
        ]
      : []),
    ...(runsPwa
      ? [
          {
            command: `npx vite build --outDir ${PWA_DIST} --emptyOutDir --logLevel warn && npx vite preview --outDir ${PWA_DIST}`,
            url: `${PWA_BASE_URL}/manifest.webmanifest`,
            reuseExistingServer: !process.env.CI,
            timeout: 600_000,
            env: { FOS_WEB_PORT: String(pwaPort), VITE_FOS_API_URL: E2E_API_URL },
          },
        ]
      : []),
    ...(runsLayout
      ? [
          {
            command: `npx vite build --outDir ${LAYOUT_DIST} --emptyOutDir --logLevel warn && npx vite preview --outDir ${LAYOUT_DIST}`,
            url: LAYOUT_BASE_URL,
            reuseExistingServer: !process.env.CI,
            timeout: 600_000,
            env: { FOS_WEB_PORT: String(layoutPort), VITE_FOS_API_URL: E2E_API_URL },
          },
        ]
      : []),
  ],
});
