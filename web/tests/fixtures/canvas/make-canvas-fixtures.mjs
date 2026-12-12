#!/usr/bin/env node
/**
 * C-02 (spec/v3/workstreams/C-canvas.md §3.8, §4.1): the seeded canvas
 * fixtures for the P0 benchmark and, from P1, the engine's perf scenarios.
 *
 * - scenario-a.json: 30 windows. 6 cross-site iframes, 8 streaming
 *   terminals, 2 videos, 1 fake desktop stream, 13 static chats, notes and
 *   widgets (SPEC §3.4).
 * - scenario-b.json: 200 windows in the same mix, opened at zoom 0.15.
 * - scenario-sweep.json: the budget sweep's space. It holds the most of each
 *   live kind the sweep asks for (12 iframes, 16 terminals, 4 videos,
 *   3 streams) plus the window that is dragged.
 * - media (unless --json-only): two 20 s 1080p30 H.264 clips and the JPEG
 *   frames the fake desktop stream sends, made with ffmpeg and cached by
 *   their parameters.
 *
 * Everything is derived from fixed seeds: two runs write the same bytes.
 * Usage: node make-canvas-fixtures.mjs [--out <dir>] [--media <dir>] [--json-only]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CELL = { w: 400, h: 280 };
export const GAP = 16;
export const VIEWPORT = { w: 1440, h: 900 };

/** Seeded PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  'the build plan agent window terminal deploy review draft notes lead call video edit cut render queue branch test pass ship today next week client brief budget update merge fix check report sync idea launch post schedule pipeline data metric revenue cost team owner status ready blocked waiting done open close move resize'.split(
    ' ',
  );

function sentence(r, min, max) {
  const n = min + Math.floor(r() * (max - min + 1));
  const w = [];
  for (let i = 0; i < n; i++) w.push(WORDS[Math.floor(r() * WORDS.length)]);
  const s = w.join(' ');
  return s[0].toUpperCase() + s.slice(1) + '.';
}

/** K2 kind and live_cost for each grid letter. */
const KIND = {
  I: { kind: 'browser_embed', live_cost: 'iframe', title: 'Browser' },
  T: { kind: 'terminal_local', live_cost: 'webgl', title: 'Terminal' },
  V: { kind: 'video', live_cost: 'video', title: 'Video' },
  S: { kind: 'computer', live_cost: 'stream', title: 'Desktop' },
  C: { kind: 'agent_chat', live_cost: 'none', title: 'Chat' },
  N: { kind: 'notes', live_cost: 'none', title: 'Notes' },
  W: { kind: 'widget', live_cost: 'none', title: 'Widget' },
};

function props(letter, n, r) {
  switch (letter) {
    case 'I':
      return { url: `/frame.html?seed=${n}` };
    case 'T':
      return { stream: `/term?seed=${n}` };
    case 'V':
      return { src: `clip-${((n - 1) % 2) + 1}.mp4` };
    case 'S':
      return { stream: `/desktop?seed=${n}` };
    case 'C': {
      const messages = [];
      const count = 4 + Math.floor(r() * 4);
      for (let i = 0; i < count; i++) messages.push({ from: i % 2 ? 'agent' : 'you', text: sentence(r, 4, 16) });
      return { messages };
    }
    case 'N': {
      const blocks = [{ kind: 'h1', text: sentence(r, 2, 4) }];
      const count = 5 + Math.floor(r() * 5);
      for (let i = 0; i < count; i++) blocks.push({ kind: r() < 0.4 ? 'todo' : 'p', text: sentence(r, 5, 14), checked: r() < 0.3 });
      return { blocks };
    }
    case 'W': {
      const series = [];
      for (let i = 0; i < 12; i++) series.push(Math.round(r() * 1000) / 10);
      return { widget: 'bench.stat', label: sentence(r, 1, 3).replace('.', ''), value: Math.round(r() * 100000) / 100, series };
    }
    default:
      throw new Error(`unknown letter ${letter}`);
  }
}

/** Fractional z keys in order (base-62, fixed width). */
function zKey(i) {
  const D = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  return 'a' + D[Math.floor(i / 62)] + D[i % 62];
}

/**
 * A space from rows of grid letters. Live windows are listed first, each kind
 * in its number order, which is the order the prototype makes them live.
 */
function fromGrid(name, seed, rows, bench) {
  const r = rng(seed);
  const counters = {};
  const placed = [];
  rows.forEach((row, ry) => {
    [...row].forEach((letter, cx) => {
      counters[letter] = (counters[letter] ?? 0) + 1;
      const n = counters[letter];
      const k = KIND[letter];
      placed.push({
        id: `${name}-${letter.toLowerCase()}${String(n).padStart(3, '0')}`,
        kind: k.kind,
        live_cost: k.live_cost,
        title: `${k.title} ${n}`,
        rect: { x: cx * CELL.w, y: ry * CELL.h, w: CELL.w - GAP, h: CELL.h - GAP },
        state: 'normal',
        props: props(letter, n, r),
        _letter: letter,
        _n: n,
        _cell: `${ry},${cx}`,
      });
    });
  });
  const order = 'ITVSCNW';
  placed.sort((a, b) => order.indexOf(a._letter) - order.indexOf(b._letter) || a._n - b._n);
  const byCell = Object.fromEntries(placed.map((w) => [w._cell, w.id]));
  const windows = placed.map((w, i) => {
    const { _letter, _n, _cell, ...rest } = w;
    void _letter;
    void _n;
    void _cell;
    return { ...rest, z: zKey(i) };
  });
  const counts = {};
  for (const w of windows) counts[w.kind] = (counts[w.kind] ?? 0) + 1;
  const cols = Math.max(...rows.map((row) => row.length));
  return {
    version: 1,
    name,
    seed,
    viewport: VIEWPORT,
    cell: CELL,
    world: { w: cols * CELL.w - GAP, h: rows.length * CELL.h - GAP },
    counts,
    bench: {
      camera: bench.camera,
      drag: bench.drag ? byCell[bench.drag] : null,
      drag_world_dx: bench.drag ? 4 * CELL.w : 0,
      resize: bench.resize ? byCell[bench.resize] : null,
    },
    windows,
  };
}

/** Scenario A: 30 windows (SPEC §3.4). Row 0 holds the dragged notes window and the three iframes it crosses. */
const A_ROWS = ['NIIICW', 'TTVTTI', 'CTSTIN', 'WVTCTI', 'NCWNCW'];
/** The sweep's space: 12 iframes, 16 terminals, 4 videos, 3 streams and the dragged notes window. */
const SWEEP_ROWS = ['NIIITV', 'TITSIT', 'ITVTIT', 'TISTVI', 'TTITST', 'ITVTIT'];

function scenarioB() {
  // 200 windows in scenario A's mix: 6/30, 8/30, 2/30, 1/30 of 200, the rest static.
  const r = rng(2002);
  const bag = [];
  const add = (letter, n) => {
    for (let i = 0; i < n; i++) bag.push(letter);
  };
  add('I', 40);
  add('T', 53);
  add('V', 13);
  add('S', 7);
  add('C', 29);
  add('N', 29);
  add('W', 29);
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  const rows = [];
  for (let y = 0; y < 10; y++) rows.push(bag.slice(y * 20, y * 20 + 20).join(''));
  return fromGrid('b', 2002, rows, { camera: { zoom: 0.15 }, drag: null, resize: null });
}

export function buildFixtures() {
  return {
    'scenario-a.json': fromGrid('a', 1001, A_ROWS, { camera: { zoom: 'fit' }, drag: '0,0', resize: '1,3' }),
    'scenario-b.json': scenarioB(),
    'scenario-sweep.json': fromGrid('sweep', 3003, SWEEP_ROWS, { camera: { zoom: 'fit' }, drag: '0,0', resize: '1,2' }),
  };
}

export function writeJson(outDir) {
  mkdirSync(outDir, { recursive: true });
  const files = buildFixtures();
  for (const [name, data] of Object.entries(files)) writeFileSync(path.join(outDir, name), JSON.stringify(data, null, 2) + '\n');
  return Object.keys(files);
}

/** The ffmpeg jobs for the media, keyed by output name. */
export const MEDIA = {
  'clip-1.mp4': ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=20'],
  'clip-2.mp4': ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=20,hue=H=t*0.6'],
};
const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '8M', '-maxrate', '8M', '-bufsize', '16M', '-g', '60', '-movflags', '+faststart', '-an', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact'];
/** The fake desktop stream's frames: 1280x800 at 10 fps for 10 s, looped by the server. */
const DESKTOP = ['-f', 'lavfi', '-i', 'testsrc2=size=1280x800:rate=10:duration=10', '-q:v', '16', '-fflags', '+bitexact'];

export function writeMedia(mediaDir) {
  mkdirSync(mediaDir, { recursive: true });
  const stamp = createHash('sha256').update(JSON.stringify({ MEDIA, X264, DESKTOP })).digest('hex').slice(0, 16);
  const stampFile = path.join(mediaDir, 'params.txt');
  const desktopDir = path.join(mediaDir, 'desktop');
  const have = existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === stamp && Object.keys(MEDIA).every((f) => existsSync(path.join(mediaDir, f))) && existsSync(desktopDir) && readdirSync(desktopDir).length > 0;
  if (have) return { cached: true, dir: mediaDir };
  for (const [name, input] of Object.entries(MEDIA)) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, ...X264, path.join(mediaDir, name)], { stdio: 'inherit' });
  rmSync(desktopDir, { recursive: true, force: true });
  mkdirSync(desktopDir);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...DESKTOP, path.join(desktopDir, 'frame-%03d.jpg')], { stdio: 'inherit' });
  writeFileSync(stampFile, stamp + '\n');
  return { cached: false, dir: mediaDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const out = path.resolve(opt('--out', HERE));
  const names = writeJson(out);
  console.log(`canvas fixtures: ${names.join(', ')} -> ${out}`);
  if (!args.includes('--json-only')) {
    const media = path.resolve(opt('--media', path.join(HERE, '../../../node_modules/.cache/fos-canvas-media')));
    const res = writeMedia(media);
    console.log(`canvas media: ${res.cached ? 'cached' : 'made'} in ${media}`);
  }
}
