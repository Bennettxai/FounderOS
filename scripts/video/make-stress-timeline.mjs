#!/usr/bin/env node
// make-stress-timeline (V-02, reused by V-46): writes the vsl-v4-shape K9
// timeline, a synthetic stand-in shaped like the Blueprint 3D VSL v4 project:
// 3,515 frames at 24 fps, 34 shots, 524 group items, 204 packets, 25 planes,
// 36 labels, 12 voice sections and 3 segments (838 items), plus about 280
// narration words. Every label and word is synthetic. The output is
// deterministic, so the committed fixture can be checked for drift.
//
// Usage:
//   node scripts/video/make-stress-timeline.mjs                write the fixture
//   node scripts/video/make-stress-timeline.mjs --out <file>   write elsewhere
//   node scripts/video/make-stress-timeline.mjs --check        exit 1 if the fixture differs
//   node scripts/video/make-stress-timeline.mjs --stdout       print it
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_OUT = resolve(ROOT, 'contracts/video/fixtures/valid/timeline--vsl-v4-shape.json');

export const SHAPE = {
  fps: 24,
  durationFrames: 3515,
  sections: 12,
  shots: 34,
  groups: 524,
  packets: 204,
  planes: 25,
  labels: 36,
  wordsPerSecond: 2.55,
};

// mulberry32: a small seeded PRNG, so every run gives the same bytes.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEXICON = [
  'the', 'system', 'runs', 'while', 'you', 'sleep', 'every', 'agent', 'reads', 'one', 'file', 'and', 'writes', 'the',
  'next', 'step', 'so', 'nothing', 'waits', 'on', 'a', 'person', 'server', 'rack', 'builds', 'render', 'frames',
  'in', 'order', 'this', 'is', 'where', 'it', 'gets', 'fast', 'data', 'moves', 'through', 'each', 'packet', 'lands',
  'then', 'ships', 'by', 'morning', 'your', 'team', 'sees', 'results', 'not', 'tasks',
];

const pad = (n, w = 2) => String(n).padStart(w, '0');
const r3 = (x) => Math.round(x * 1000) / 1000;

export function buildTimeline(shape = SHAPE, seed = 4) {
  const rand = rng(seed);
  const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const { fps, durationFrames } = shape;
  const seconds = durationFrames / fps;
  const toFrame = (t) => Math.round(t * fps);

  // Section boundaries, in seconds: roughly even, with jitter.
  const cuts = [0];
  for (let s = 1; s < shape.sections; s++) cuts.push(r3((seconds * s) / shape.sections + (rand() - 0.5) * 3));
  cuts.push(r3(seconds - 0.4));

  // Narration words with a pause at each section start.
  const words = [];
  for (let s = 0; s < shape.sections; s++) {
    let t = cuts[s] + 0.4;
    const end = cuts[s + 1] - 0.3;
    while (t < end) {
      const len = r3(0.12 + rand() * 0.35);
      if (t + len > end) break;
      words.push({ id: words.length, w: LEXICON[between(0, LEXICON.length - 1)], t0: r3(t), t1: r3(t + len), section: s });
      t = t + len + 1 / shape.wordsPerSecond - 0.24 + rand() * 0.08;
    }
  }
  const sectionWords = (s) => words.filter((w) => w.section === s);
  const wordAnchor = (i0, i1) => ({ type: 'words', i0, i1 });
  const flags = (trim, move, del) => ({ trim, move, delete: del });

  // Shots: contiguous, cut on word starts.
  const shotStarts = [0];
  const step = Math.floor(words.length / shape.shots);
  for (let k = 1; k < shape.shots; k++) shotStarts.push(toFrame(words[k * step].t0));
  const camera = shotStarts.map((start, k) => {
    const end = k + 1 < shotStarts.length ? shotStarts[k + 1] : durationFrames;
    const i0 = k === 0 ? 0 : k * step;
    return { id: `cam-${pad(k + 1)}`, start, end, label: `Shot ${k + 1}`, anchor: wordAnchor(i0, i0), edit: flags(false, false, true) };
  });

  // Spread a count across sections by section length.
  const spread = (count) => {
    const lengths = cuts.slice(1).map((c, s) => c - cuts[s]);
    const total = lengths.reduce((a, b) => a + b, 0);
    const out = lengths.map((l) => Math.floor((count * l) / total));
    let left = count - out.reduce((a, b) => a + b, 0);
    for (let s = 0; left > 0; s = (s + 1) % out.length, left--) out[s]++;
    return out;
  };
  const clampEnd = (start, len, s) => Math.max(start + 1, Math.min(start + len, toFrame(cuts[s + 1])));

  const groups = [];
  spread(shape.groups).forEach((count, s) => {
    const ws = sectionWords(s);
    for (let k = 0; k < count; k++) {
      const w = ws[Math.floor((k * ws.length) / count)];
      const i1 = Math.min(w.id + between(0, 3), ws[ws.length - 1].id);
      const start = toFrame(w.t0);
      groups.push({
        id: `s${s + 1}-g${pad(k + 1, 3)}`, start, end: clampEnd(start, between(24, 120), s), label: `Group ${s + 1}.${k + 1}`,
        source: { file: 'build_world.py', line: 200 + groups.length }, anchor: wordAnchor(w.id, i1), edit: flags(false, false, false),
      });
    }
  });

  const packets = [];
  for (let k = 0; k < shape.packets; k++) {
    const g = groups[Math.floor((k * groups.length) / shape.packets)];
    const s = Number(g.id.slice(1, g.id.indexOf('-'))) - 1;
    const start = between(g.start, Math.max(g.start, g.end - 1));
    packets.push({
      id: `s${s + 1}-p${pad(k + 1, 3)}`, start, end: clampEnd(start, between(12, 48), s), label: `Packet ${k + 1}`,
      source: { file: 'build_world.py', line: 900 + k }, anchor: { type: 'item', item_id: g.id }, edit: flags(false, false, false),
    });
  }

  const planes = [];
  spread(shape.planes).forEach((count, s) => {
    for (let k = 0; k < count; k++) {
      const start = toFrame(cuts[s]) + k * 6;
      planes.push({
        id: `s${s + 1}-pl${pad(k + 1)}`, start, end: toFrame(cuts[s + 1]), label: `Plane ${s + 1}.${k + 1}`,
        source: { file: 'build_world.py', line: 60 + planes.length }, anchor: { type: 'frame' }, edit: flags(false, false, false),
      });
    }
  });

  const labels = [];
  spread(shape.labels).forEach((count, s) => {
    const ws = sectionWords(s);
    for (let k = 0; k < count; k++) {
      const w = ws[Math.floor(((k + 0.5) * ws.length) / count)];
      const start = toFrame(w.t0);
      labels.push({
        id: `s${s + 1}-l${pad(k + 1)}`, start, end: clampEnd(start, between(48, 96), s), label: `${w.w} ${LEXICON[between(0, LEXICON.length - 1)]}`,
        source: { file: 'build_world.py', line: 1200 + labels.length }, anchor: wordAnchor(w.id, Math.min(w.id + 1, ws[ws.length - 1].id)), edit: flags(false, false, false),
      });
    }
  });

  const voice = cuts.slice(0, -1).map((c, s) => {
    const ws = sectionWords(s);
    return {
      id: `vo-s${s + 1}`, start: toFrame(c), end: toFrame(cuts[s + 1]), label: `Section ${s + 1}`,
      source: { file: 'sections.json', pointer: `/${s}` }, anchor: wordAnchor(ws[0].id, ws[ws.length - 1].id), edit: flags(false, false, true),
    };
  });

  const showAt = durationFrames - 215;
  const logoAt = durationFrames - 95;
  const segments = [
    { id: 'seg-world', start: 0, end: showAt, label: 'World', anchor: { type: 'frame' }, edit: flags(false, false, false) },
    { id: 'seg-show', start: showAt, end: logoAt, label: 'Show', anchor: { type: 'frame' }, edit: flags(false, false, false) },
    { id: 'seg-logo', start: logoAt, end: durationFrames, label: 'Logo', anchor: { type: 'frame' }, edit: flags(false, false, false) },
  ];

  return {
    v: 1,
    rev: 0,
    kit: { id: 'blueprint_3d', version: 'stress-fixture' },
    fps,
    duration_frames: durationFrames,
    words: words.map(({ id, w, t0, t1 }) => ({ id, w, t0, t1 })),
    tracks: [
      { id: 'camera', kind: 'camera', name: 'Camera', items: camera },
      { id: 'groups', kind: 'object', name: 'Groups', items: groups },
      { id: 'packets', kind: 'object', name: 'Packets', items: packets },
      { id: 'planes', kind: 'object', name: 'Planes', items: planes },
      { id: 'labels', kind: 'label', name: 'Labels', items: labels },
      { id: 'voice', kind: 'voice', name: 'Voice', items: voice },
      { id: 'segments', kind: 'segment', name: 'Segments', items: segments },
    ],
  };
}

/** One word or item per line, so diffs stay readable. */
export function serialize(tl) {
  const line = (x) => JSON.stringify(x);
  const tracks = tl.tracks.map((t) => {
    const items = t.items.map((it) => `        ${line(it)}`).join(',\n');
    return `    {\n      "id": ${line(t.id)},\n      "kind": ${line(t.kind)},\n      "name": ${line(t.name)},\n      "items": [\n${items}\n      ]\n    }`;
  });
  return [
    '{',
    `  "v": ${tl.v},`,
    `  "rev": ${tl.rev},`,
    `  "kit": ${line(tl.kit)},`,
    `  "fps": ${tl.fps},`,
    `  "duration_frames": ${tl.duration_frames},`,
    '  "words": [',
    tl.words.map((w) => `    ${line(w)}`).join(',\n'),
    '  ],',
    '  "tracks": [',
    tracks.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
}

function main(argv) {
  const text = serialize(buildTimeline());
  const outAt = argv.indexOf('--out');
  if (argv.includes('--stdout')) {
    process.stdout.write(text);
    return 0;
  }
  if (argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(DEFAULT_OUT, 'utf8');
    } catch {
      // A missing file differs.
    }
    if (current !== text) {
      console.error(`make-stress-timeline: ${DEFAULT_OUT} differs from the generator's output; run it without --check`);
      return 1;
    }
    console.log('make-stress-timeline: the fixture matches');
    return 0;
  }
  const out = outAt >= 0 ? resolve(argv[outAt + 1]) : DEFAULT_OUT;
  writeFileSync(out, text);
  const tl = JSON.parse(text);
  const items = tl.tracks.reduce((n, t) => n + t.items.length, 0);
  console.log(`make-stress-timeline: wrote ${out} (${tl.words.length} words, ${tl.tracks.length} tracks, ${items} items)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
