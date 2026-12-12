// W05-19: the avatar sheet for Brody's approval. Builds the sheet page
// (scripts/fos/avatars/sheet/) as a production Vite build, serves it on a
// loopback port, and screenshots it headless in both modes:
// research/v2/avatars/sheet-dark.png and sheet-light.png.
// Usage: node scripts/fos/avatars/sheet.mjs [--out <dir>] [--port <n>]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const web = join(root, 'web');
const req = createRequire(join(web, 'package.json'));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const out = arg('--out', join(root, 'research', 'v2', 'avatars'));
const port = Number(arg('--port', process.env.FOS_VISUAL_PORT || 5342));

const load = (id) => import(pathToFileURL(req.resolve(id)).href);
const { build } = await load('vite');
const react = (await load('@vitejs/plugin-react')).default;
const tailwind = (await load('@tailwindcss/vite')).default;
const pw = await load('@playwright/test');
const chromium = pw.chromium ?? pw.default?.chromium;

const dist = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fos-avatar-sheet-'));
try {
  await build({
    configFile: false,
    root: join(here, 'sheet'),
    logLevel: 'warn',
    mode: 'production',
    plugins: [react(), tailwind()],
    resolve: {
      alias: [
        { find: '@', replacement: join(web, 'src') },
        { find: /^react$/, replacement: join(web, 'node_modules', 'react', 'index.js') },
        { find: /^react\/(.*)$/, replacement: join(web, 'node_modules', 'react', '$1') },
        { find: /^react-dom\/(.*)$/, replacement: join(web, 'node_modules', 'react-dom', '$1') },
      ],
    },
    build: { outDir: dist, emptyOutDir: true },
  });

  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  const server = createServer((rq, rs) => {
    const p = join(dist, decodeURIComponent(new URL(rq.url, 'http://x').pathname));
    const file = existsSync(p) && !p.endsWith('/') ? p : join(dist, 'index.html');
    rs.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    rs.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const browser = await chromium.launch({ headless: true });
  try {
    mkdirSync(out, { recursive: true });
    for (const mode of ['dark', 'light']) {
      const page = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2, colorScheme: mode, reducedMotion: 'reduce' });
      await page.goto(`http://127.0.0.1:${port}/`);
      if (mode === 'light') await page.evaluate(() => document.documentElement.setAttribute('data-ground', 'white'));
      await page.getByTestId('sheet').waitFor();
      await page.waitForTimeout(300);
      const path = join(out, `sheet-${mode}.png`);
      await page.screenshot({ path, fullPage: true });
      console.log(`sheet: wrote ${path}`);
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
} finally {
  rmSync(dist, { recursive: true, force: true });
}
