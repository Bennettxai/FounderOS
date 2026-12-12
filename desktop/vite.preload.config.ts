import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

// Self-contained for the same reason as vite.main.config.ts: Forge and
// `npm run build:dev` must both emit `.vite/preload/index.js`, which
// src/main/window.ts loads as the preload script.
const external = [
  "electron",
  /^electron\/.+/,
  ...builtinModules.flatMap((m) => [m, `node:${m}`]),
];

// Two preloads (W13-09): the FounderOS window's (src/preload/index.ts ->
// index.js, window.fos) and the BusinessOS desktop window's
// (src/preload/desktop.ts -> desktop.js, only window.electron.terminal).
// A preload must be one file with nothing shared, so each is its own build:
// Forge passes its entry (forge.config.ts lists both), and `npm run
// build:dev` runs this config twice, the second time with
// FOS_PRELOAD_ENTRY=src/preload/desktop.ts.
type PreloadEnv = { forgeConfigSelf?: { entry?: string } };

// https://vitejs.dev/config
export default defineConfig((env) => {
  const entry = (env as PreloadEnv).forgeConfigSelf?.entry ?? process.env.FOS_PRELOAD_ENTRY ?? "src/preload/index.ts";
  const name = path.basename(entry).replace(/\.ts$/, "");
  return {
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
      },
    },
    build: {
      outDir: ".vite/preload",
      // The two builds share the folder.
      emptyOutDir: false,
      copyPublicDir: false,
      rollupOptions: {
        external,
        input: path.resolve(__dirname, entry),
        output: {
          format: "cjs",
          // A preload script must be a single file.
          codeSplitting: false,
          entryFileNames: `${name}.js`,
          chunkFileNames: "[name].js",
          assetFileNames: "[name].[ext]",
        },
      },
    },
  };
});
