import path from "node:path";
import { defineConfig } from "@playwright/test";

// Packaged-app smoke test (SPEC X32). Runs against the app `npm run make` (or
// `npm run package`) left in out/; `npm run test:packaged`. See README.md.
export default defineConfig({
  testDir: path.resolve(__dirname),
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  // The bundled engine takes a few seconds to boot.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: path.resolve(__dirname, "../../../test-results/electron-packaged"),
});
