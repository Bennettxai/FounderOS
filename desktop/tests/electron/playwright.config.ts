import path from "node:path";
import { defineConfig } from "@playwright/test";

// Electron smoke test (SPEC X05, X17). Run with `npm run test:electron`, which
// builds the dev bundle first. See tests/electron/README.md.
export default defineConfig({
  testDir: path.resolve(__dirname),
  testMatch: "*.spec.ts",
  // packaged/ runs against the built app (npm run test:packaged).
  testIgnore: "packaged/**",
  // One Electron app at a time: each test launches its own instance.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: path.resolve(__dirname, "../../test-results/electron"),
});
