import crypto from "node:crypto";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

// Self-contained on purpose: Electron Forge merges its own defaults on top of
// this file for `npm start` / `npm run package`, and `npm run build:dev` (the
// bundle the Electron smoke test launches) builds it with plain Vite. Both
// must produce `.vite/build/index.js`, the `main` entry in package.json.
const external = [
  "electron",
  /^electron\/.+/,
  ...builtinModules.flatMap((m) => [m, `node:${m}`]),
  // Native or runtime-required modules; Forge copies them into the package.
  "better-sqlite3",
  "electron-store",
  "node-pty",
];

// T-04: the PTY daemon's bundle lives outside the integrity-checked asar, so
// main carries its SHA-256 and checks it before every spawn. The daemon is
// built first (vite.pty-daemon.config.ts); without it the value is null,
// which a packaged app refuses to run.
function ptyDaemonSha256(): string | null {
  const bundle = path.resolve(__dirname, ".vite/pty-daemon/pty-daemon.cjs");
  return fs.existsSync(bundle) ? crypto.createHash("sha256").update(fs.readFileSync(bundle)).digest("hex") : null;
}

// https://vitejs.dev/config
export default defineConfig({
  define: {
    __FOS_PTY_DAEMON_SHA256__: JSON.stringify(ptyDaemonSha256()),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
    // Resolve the Node.js entry of dependencies, as Forge does for main.
    conditions: ["node"],
    mainFields: ["module", "jsnext:main", "jsnext"],
  },
  build: {
    outDir: ".vite/build",
    lib: {
      entry: path.resolve(__dirname, "src/main/index.ts"),
      formats: ["cjs"],
      fileName: () => "index.js",
    },
    // `rollupOptions` (not `rolldownOptions`) so this merges with the keys
    // @electron-forge/plugin-vite sets.
    rollupOptions: {
      external,
    },
  },
});
