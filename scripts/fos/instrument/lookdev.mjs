#!/usr/bin/env node
// The Instrument look-dev sheet (spec/v3/workstreams/B-brain.md §9, B-04).
//
// Builds the web app with the test hooks (VITE_FOS_TEST_HOOKS=1) into its own
// folder, copies the Instrument fixtures beside it, serves it with
// `vite preview` on its own port, and renders every frame of the sheet from
// /__instrument-lookdev in headless Google Chrome on the real GPU, frozen
// with kgTime, at 1440 x 900 and DPR 2. Writes into
// research/v3-canvas/lookdev/:
//   NN-name.png   one per frame (frame 6 is two: L2 settled, and the card open)
//   sheet.png     every frame on one page
//   dive.mp4      frame 5's whole sequence at 60 fps (rotate, dive, grow)
//   frames.json   each file's sha256, time and size
//
// Nothing is visible: the browser is headless. Never touches ports 5300,
// 8801 or 25432; the port is FOS_LOOKDEV_PORT (default 5389).
//
// Usage: node scripts/fos/instrument/lookdev.mjs [--no-build] [--only 01,03] [--no-clip] [--out dir]
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const WEB = join(REPO, 'web');
const require = createRequire(join(WEB, 'package.json'));
const { chromium } = require('@playwright/test');

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const PORT = Number(process.env.FOS_LOOKDEV_PORT || 5389);
if ([5300, 8801, 25432].includes(PORT)) throw new Error(`lookdev: port ${PORT} is reserved for the running stack`);
const DIST = join(WEB, 'node_modules', '.cache', 'fos-lookdev-dist');
const OUT = resolve(opt('--out') ?? join(REPO, 'research', 'v3-canvas', 'lookdev'));
const ONLY = opt('--only')?.split(',');
const BASE = `http://127.0.0.1:${PORT}`;
/** Hardware WebGL in headless Chrome on this Mac (the perf-gl project's flags). */
const GL_ARGS = ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'];
const FIXTURES = ['instrument-530.json', 'instrument-1000.json', 'creatures-1000.json', 'docs-8169.json', 'k6-ingest.ndjson', 'k6-week.ndjson'];

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function build() {
  console.log('lookdev: building the test build (VITE_FOS_TEST_HOOKS=1)');
  execFileSync('npx', ['vite', 'build', '--outDir', DIST, '--emptyOutDir', '--logLevel', 'warn'], { cwd: WEB, stdio: 'inherit', env: { ...process.env, VITE_FOS_TEST_HOOKS: '1' } });
}

function copyFixtures() {
  const dir = join(DIST, '__kg-fixtures');
  mkdirSync(dir, { recursive: true });
  for (const f of FIXTURES) cpSync(join(WEB, 'tests', 'fixtures', 'graph', f), join(dir, f));
}

async function serve() {
  const child = spawn('npx', ['vite', 'preview', '--outDir', DIST], { cwd: WEB, env: { ...process.env, FOS_WEB_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/__kg-fixtures/instrument-530.json`);
      if (r.ok) return child;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error('lookdev: vite preview did not come up');
}

export async function openLookdev(browser) {
  // The app's default dark ground (grey); the stage itself is near-black on every ground (Q-B-5).
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${BASE}/__instrument-lookdev?frame=01&kgTime=4000`);
  await page.waitForFunction(() => window.__instrumentLookdev?.ready || window.__instrumentLookdev?.error, null, { timeout: 60_000 });
  const err = await page.evaluate(() => window.__instrumentLookdev?.error ?? null);
  if (err) throw new Error(`lookdev page: ${err}`);
  return { page, errors, ctx };
}

/** Render one frame at t and return the PNG of the stage. */
export async function shoot(page, id, t) {
  await page.evaluate(([i, tt]) => window.__instrumentLookdev.render(i, tt), [id, t]);
  return page.locator('[data-fos-stage="instrument"]').screenshot({ animations: 'disabled' });
}

function sheetHtml(files, meta) {
  const cells = files
    .map(
      (f) => `<figure><img src="${f.file}"><figcaption><b>${f.id.slice(0, 2)}${f.id.slice(2, 3) === 'b' ? 'b' : ''}</b> ${f.title}<span>kgTime ${f.t} ms</span></figcaption></figure>`,
    )
    .join('\n');
  return `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: M; src: local("Geist Mono"); }
  html, body { margin: 0; background: #000; }
  body { width: 2960px; padding: 56px 40px 40px; box-sizing: border-box; color: #ecf2fa; font: 400 15px M, ui-monospace, monospace; letter-spacing: .06em; }
  header { display: flex; justify-content: space-between; align-items: baseline; margin: 0 0 36px; text-transform: uppercase; }
  header h1 { font: 400 22px M, monospace; letter-spacing: .18em; margin: 0; }
  header p { margin: 0; color: #8e939a; }
  main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 36px 24px; }
  figure { margin: 0; }
  img { width: 100%; display: block; outline: 1px solid #26272b; }
  figcaption { display: flex; gap: 14px; margin-top: 12px; text-transform: uppercase; color: #c7cbd1; }
  figcaption b { color: #ecf2fa; font-weight: 400; }
  figcaption span { margin-left: auto; color: #6b7078; }
  </style><header><h1>FounderOS 2.2 · Instrument look-dev</h1><p>${meta}</p></header><main>${cells}</main>`;
}

async function main() {
  if (!flag('--no-build') || !existsSync(join(DIST, 'index.html'))) build();
  copyFixtures();
  mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: GL_ARGS });
  try {
    const { page, errors } = await openLookdev(browser);
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const d = gl?.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    const frames = await page.evaluate(() => window.__instrumentLookdev.frames);
    const sheetFrames = frames.filter((f) => !f.id.startsWith('05f'));
    const record = { rendered_at_note: 'deterministic: kgTime frozen; no clock', viewport: '1440x900', dpr: 2, gpu, frames: [] };
    const files = [];
    for (const f of sheetFrames) {
      if (ONLY && !ONLY.some((o) => f.id.startsWith(o))) continue;
      const png = await shoot(page, f.id, f.defaultT);
      const file = `${f.id}.png`;
      writeFileSync(join(OUT, file), png);
      files.push({ ...f, file, t: f.defaultT });
      record.frames.push({ id: f.id, file, title: f.title, t: f.defaultT, sha256: sha256(png), bytes: png.length });
      console.log(`lookdev: ${file}`);
    }
    if (!ONLY) {
      // The sheet: every frame on one page.
      const html = join(OUT, '.sheet.html');
      writeFileSync(html, sheetHtml(files, `B-04 · ${files.length} frames · 1440 × 900 @2x · ${gpu.replace(/ANGLE \(|\)|, Unspecified Version/g, '')}`));
      const sp = await browser.newPage({ viewport: { width: 2960, height: 1200 }, deviceScaleFactor: 1 });
      await sp.goto(`file://${html}`);
      await sp.waitForLoadState('load');
      await sp.screenshot({ path: join(OUT, 'sheet.png'), fullPage: true });
      await sp.close();
      rmSync(html);
      record.sheet = { file: 'sheet.png', sha256: sha256(readFileSync(join(OUT, 'sheet.png'))) };
      console.log('lookdev: sheet.png');
    }
    const clipFrame = frames.find((f) => f.id.startsWith('05f'));
    if (clipFrame && !flag('--no-clip') && (!ONLY || ONLY.includes('05'))) {
      const tmp = mkdtempSync(join(tmpdir(), 'lookdev-clip-'));
      const { from, to } = clipFrame.clip;
      let n = 0;
      for (let t = from; t <= to + 1e-6; t += 1000 / 60) {
        const png = await shoot(page, clipFrame.id, Math.round(t * 1000) / 1000);
        writeFileSync(join(tmp, `f${String(n++).padStart(4, '0')}.png`), png);
      }
      // Hold the settled frame for 0.75 s so the end reads.
      const last = readFileSync(join(tmp, `f${String(n - 1).padStart(4, '0')}.png`));
      for (let k = 0; k < 45; k++) writeFileSync(join(tmp, `f${String(n++).padStart(4, '0')}.png`), last);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '60', '-i', join(tmp, 'f%04d.png'), '-vf', 'scale=1440:900:flags=lanczos', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', '-preset', 'slow', '-movflags', '+faststart', join(OUT, 'dive.mp4')]);
      rmSync(tmp, { recursive: true, force: true });
      record.clip = { file: 'dive.mp4', fps: 60, frames: n, from, to };
      console.log(`lookdev: dive.mp4 (${n} frames)`);
    }
    if (!ONLY) writeFileSync(join(OUT, 'frames.json'), JSON.stringify(record, null, 2) + '\n');
    if (errors.length) throw new Error(`lookdev page errors:\n${errors.join('\n')}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
