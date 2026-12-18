// Build the private calendar using its own Vite config. Nothing is added to the app bundle.
import { cp, mkdir, mkdtemp, readFile, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2]) throw new Error('Pass the path to sites/content-calendar with its dependencies installed.');
const root = path.resolve(process.argv[2]);
if (JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).name !== 'content-calendar') {
  throw new Error('Expected the Content OS calendar project.');
}
const { build } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')).href);
const parent = path.resolve(process.argv[3] || path.join(homedir(), 'Library/Application Support/FounderOS'));
process.umask(0o077);
await mkdir(parent, { recursive: true });
const target = path.join(parent, 'content-os');
const buildDir = await mkdtemp(path.join(parent, '.content-'));
const entry = await readFile(new URL('content-entry.jsx', import.meta.url), 'utf8');
const shell = await readFile(new URL('content-shell.css', import.meta.url), 'utf8');
let replaced = false;
await build({
  root,
  configFile: path.join(root, 'vite.config.js'),
  envFile: false,
  publicDir: false,
  build: { outDir: buildDir, emptyOutDir: false },
  plugins: [{
    name: 'local-calendar',
    enforce: 'pre',
    transformIndexHtml: () => [{ tag: 'style', children: shell, injectTo: 'head' }],
    load(id) {
      if (id !== path.join(root, 'src/main.jsx')) return;
      replaced = true;
      return entry;
    },
  }],
});
if (!replaced) throw new Error('The calendar entry point changed. Leaving the installed copy alone.');
await cp(new URL('../assets/brand/founderos-logo.png', import.meta.url), path.join(buildDir, 'assets/founderos-logo.png'));
for (const file of ['scripts', 'thumbs', 'machines', 'research', 'favicon.ico', 'favicon-32.png', 'apple-touch-icon.png']) {
  await cp(path.join(root, 'public', file), path.join(buildDir, file), { recursive: true });
}
const previous = buildDir + '-previous';
const exists = await stat(target).then(() => true, (e) => { if (e.code !== 'ENOENT') throw e; return false; });
if (exists) await rename(target, previous);
try { await rename(buildDir, target); }
catch (error) { if (exists) await rename(previous, target); throw error; }
console.log('Content OS ready in', target);
if (exists) console.log('Previous local build kept in', previous);
