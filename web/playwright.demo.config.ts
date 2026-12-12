import { defineConfig, devices } from '@playwright/test';

/**
 * The live-server demo suite (W12 §3.17, W12-23 to W12-25). It runs only
 * under scripts/fos/demo/run-egress-suite.mjs, which starts a throwaway Go
 * server (canary keys, no fakes, the egress proxy), signs in, turns the demo
 * workspace on and hands over its URL, workspace and session here. The
 * browser goes through the same proxy, so a page that reached outside this
 * Mac shows up in the proxy's log. Headless, at most 3 workers.
 */
const base = process.env.FOS_DEMO_BASE_URL;
const proxy = process.env.FOS_DEMO_PROXY;

export default defineConfig({
  testDir: './tests/e2e-demo',
  // Its own folder, so it never clears another suite's results.
  outputDir: './test-results/e2e-demo',
  fullyParallel: true,
  workers: 3,
  retries: 0,
  timeout: 90_000,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    baseURL: base,
    storageState: process.env.FOS_DEMO_STATE,
    viewport: { width: 1440, height: 900 },
    ...(proxy ? { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } } : {}),
  },
  // The actions run first, so the crawl (which clicks what it finds) never
  // takes the waiting approval or the edit in review an action needs.
  projects: [
    { name: 'actions', testMatch: /actions-complete\.spec\.ts/ },
    { name: 'crawl', testMatch: /(never-labelled|fills-every-module|local-surfaces)\.spec\.ts/, dependencies: ['actions'] },
  ],
});
