import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

// The PTY daemon's bundle (T §3.1, CR51): one CommonJS file the pinned Node
// 22 runtime runs, outside Electron and outside the asar. node-pty stays
// external (it is staged beside the bundle, built for that Node); the xterm
// headless screen and its serialize addon are bundled in.
//
// `npm run build:dev` and scripts/stage-pty-daemon.sh build it first, then
// vite.main.config.ts compiles its SHA-256 into main, which checks it before
// every spawn (T-04).
//
// FOS_PTY_DAEMON_VERSION bakes another daemon version in (T-07's test builds
// two bundles that differ only in version); FOS_PTY_DAEMON_OUT another
// output folder.
const external = [...builtinModules.flatMap((m) => [m, `node:${m}`]), "node-pty"];

export default defineConfig({
  define: process.env.FOS_PTY_DAEMON_VERSION ? { __FOS_PTY_DAEMON_VERSION__: JSON.stringify(process.env.FOS_PTY_DAEMON_VERSION) } : {},
  resolve: {
    conditions: ["node"],
    mainFields: ["main", "module"],
  },
  build: {
    outDir: process.env.FOS_PTY_DAEMON_OUT || ".vite/pty-daemon",
    emptyOutDir: true,
    copyPublicDir: false,
    minify: false,
    target: "node22",
    ssr: path.resolve(__dirname, "src/main/pty-daemon/main.ts"),
    rollupOptions: {
      external,
      output: {
        format: "cjs",
        entryFileNames: "pty-daemon.cjs",
      },
    },
  },
  ssr: {
    noExternal: true,
    external: ["node-pty"],
  },
});
