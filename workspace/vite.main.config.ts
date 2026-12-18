// Adapted from FounderOS-2.0 desktop/vite.main.config.ts (Apache-2.0,
// see THIRD_PARTY_NOTICES.md). Changed: entry and output name (main.ts ->
// .vite/build/main.js), externals trimmed to what this app loads.
import { builtinModules } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';

// Self-contained on purpose: Electron Forge merges its own defaults UNDER this
// file for `npm start` / `npm run package`, and `npm run build` (what the smoke
// run launches) builds it with plain Vite. Both must emit .vite/build/main.js,
// the `main` entry in package.json.
const external = [
  'electron',
  /^electron\/.+/,
  ...builtinModules.flatMap((m) => [m, `node:${m}`]),
  // Native: loaded from node_modules at runtime, rebuilt for Electron.
  'node-pty',
];

export default defineConfig({
  resolve: {
    // Resolve the Node.js entry of dependencies, as Forge does for main.
    conditions: ['node'],
    mainFields: ['module', 'jsnext:main', 'jsnext'],
  },
  build: {
    outDir: '.vite/build',
    emptyOutDir: false,
    copyPublicDir: false,
    minify: false,
    lib: {
      entry: path.resolve(__dirname, 'src/main/main.ts'),
      formats: ['cjs'],
      fileName: () => 'main.js',
    },
    rollupOptions: {
      external,
    },
  },
});
