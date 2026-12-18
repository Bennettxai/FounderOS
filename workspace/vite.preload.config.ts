// Adapted from FounderOS-2.0 desktop/vite.preload.config.ts (Apache-2.0,
// see THIRD_PARTY_NOTICES.md). Changed: one preload, emitted next to main as
// .vite/build/preload.js.
import { builtinModules } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';

// Self-contained for the same reason as vite.main.config.ts. A sandboxed
// preload may only require('electron'), so everything else it imports (the
// channel names in src/shared/channels.ts) is bundled into this one file.
const external = ['electron', /^electron\/.+/, ...builtinModules.flatMap((m) => [m, `node:${m}`])];

export default defineConfig({
  build: {
    outDir: '.vite/build',
    emptyOutDir: false,
    copyPublicDir: false,
    minify: false,
    rollupOptions: {
      external,
      input: path.resolve(__dirname, 'src/preload/preload.ts'),
      output: {
        format: 'cjs',
        // A preload script must be a single file.
        codeSplitting: false,
        entryFileNames: 'preload.js',
        chunkFileNames: '[name].js',
        assetFileNames: '[name].[ext]',
      },
    },
  },
});
