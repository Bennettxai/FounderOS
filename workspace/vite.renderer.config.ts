import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { GLASS_ALIASES, PARADEV_ALIASES } from './scripts/paradev-aliases';
import { RENDERER_CSP } from './src/shared/csp';

/**
 * The built renderer carries a strict Content-Security-Policy. Dev (`npm
 * start`) runs without it: Vite's dev server needs inline scripts and a
 * websocket for hot reload, and the dev page is never packaged.
 */
function cspInBuild(): Plugin {
  return {
    name: 'founderos:csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${RENDERER_CSP}" />`,
      );
    },
  };
}

// Forge merges its renderer defaults under this file for `npm start`; `npm run
// build` uses it as is. Both emit .vite/renderer/main_window/, which
// src/main/main.ts loads from disk when no dev server is running.
export default defineConfig({
  root: __dirname,
  base: './',
  // Tailwind compiles src/renderer/index.css to static CSS at build time (the
  // CSP stays as strict as it was). The aliases let the vendored Paradev files
  // keep their own import names (scripts/paradev-aliases.ts).
  plugins: [react(), tailwindcss(), cspInBuild()],
  resolve: { alias: [...PARADEV_ALIASES, ...GLASS_ALIASES] },
  build: {
    outDir: path.resolve(__dirname, '.vite/renderer/main_window'),
    emptyOutDir: true,
    copyPublicDir: false,
    // One bundle read from disk (xterm + React); there is no network to split for.
    chunkSizeWarningLimit: 1500,
  },
  clearScreen: false,
});
