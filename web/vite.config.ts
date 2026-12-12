import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import { parseFrameSrc } from './csp';
import { fosCsp } from './vite-csp';
import { buildManifest, groundColours, headTags } from './src/pwa/manifest';

const port = Number(process.env.FOS_WEB_PORT || 5300);

/**
 * W14 (spec/v2/workstreams/W14-mobile.md §4.4): the PWA. The manifest and the
 * theme-color metas take their colours from the kit's tokens; the build id
 * busts the phone's persisted query cache (src/pwa/persist.ts) on every build.
 */
const colours = groundColours(readFileSync(fileURLToPath(new URL('./src/styles/glass-base.css', import.meta.url)), 'utf8'));
const buildId = process.env.FOS_BUILD_ID || Date.now().toString(36);

function themeMetas(): Plugin {
  return { name: 'fos-theme-metas', transformIndexHtml: () => headTags(colours).map((t) => ({ tag: t.tag, attrs: t.attrs, injectTo: 'head' as const })) };
}

export default defineConfig(({ mode }) => {
  // The CSP names the API the page calls and the frame origins (W01-SEC-05c).
  const env = { ...loadEnv(mode, '..', ['VITE_', 'FOS_CSP_']), ...process.env };
  return {
    // One env file for the whole stack: the repo root's .env / .env.local (SPEC §11).
    // Only VITE_* values reach the browser.
    envDir: '..',
    plugins: [
      // The router plugin must run before the React plugin.
      tanstackRouter({
        target: 'react',
        autoCodeSplitting: true,
        routesDirectory: './src/app/routes',
        generatedRouteTree: './src/app/routeTree.gen.ts',
        quoteStyle: 'single',
      }),
      react(),
      tailwindcss(),
      fosCsp({
        api: env.VITE_FOS_API_URL || 'http://127.0.0.1:8801',
        frameSrc: parseFrameSrc(env.FOS_CSP_FRAME_SRC),
      }),
      themeMetas(),
      // Our own service worker (src/sw.ts) so we control push; it never
      // reloads the page by itself (registerType prompt). src/pwa/register.ts
      // registers it, only on https or 127.0.0.1 and never in Electron.
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'prompt',
        injectRegister: false,
        manifestFilename: 'manifest.webmanifest',
        manifest: buildManifest(colours),
        includeManifestIcons: false,
        injectManifest: {
          // The app shell only; route chunks are cached as they load (sw.ts).
          globPatterns: ['index.html', 'assets/index-*.{js,css}', 'icon-192.png', 'badge-72.png', 'apple-touch-icon.png', 'favicon.ico', 'brand/*.png'],
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        },
        devOptions: { enabled: false },
      }),
    ],
    define: { 'import.meta.env.VITE_FOS_BUILD_ID': JSON.stringify(buildId) },
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    // Crawl every route up front: code-split routes would otherwise surface new
    // dependencies mid-session and force a full reload (flaky e2e, lost state).
    optimizeDeps: { entries: ['index.html', 'src/app/routes/**/*.tsx'] },
    // 127.0.0.1, not localhost: the API defaults to 127.0.0.1:8801, and a page on
    // localhost is a different site, so SameSite session cookies would not be sent.
    server: { host: '127.0.0.1', port, strictPort: true },
    preview: { host: '127.0.0.1', port, strictPort: true },
    build: { outDir: 'dist', sourcemap: true },
  };
});
