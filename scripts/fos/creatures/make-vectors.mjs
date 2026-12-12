#!/usr/bin/env node
// B-52 (spec/v3/workstreams/B-brain.md §6.7, §12): writes
// web/src/creatures/vectors.json, the shared test vectors for the creature
// default rule. Go (creature_test.go, TestCreatureDefaultVectors) and the web
// (vectors.test.ts) both check them. The rule is written out here once, from
// the spec, independently of either implementation:
//   seed = fnv1a32(utf8(lowercase(agent_id)))
//   family: conductor -> conductor; other built-in or no department -> builtin;
//           colour_token chart-N -> dept-N; else dept-(slot mod 8 + 1)
//   source: row migrated_from 'avatar:...' -> migrated; other row -> chosen; none -> default
//   seed from a row unless it is a carried-over row still at 0
//   swatch: the row's (never for the Conductor), else null
//   carried-over swatch = palette number mod 6
// Usage: node scripts/fos/creatures/make-vectors.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../web/src/creatures/vectors.json');

function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
const family = (builtin, dept) => {
  if (builtin === 'conductor') return 'conductor';
  if (builtin) return 'builtin';
  if (!dept) return 'builtin';
  const m = /^chart-([1-8])$/.exec(dept.colour_token ?? '');
  if (m) return `dept-${m[1]}`;
  return `dept-${(dept.slot % 8) + 1}`;
};
const swatchFromPalette = (p) => {
  const m = /[0-9]+/.exec(p ?? '');
  return m ? Number(m[0]) % 6 : null;
};

const IDS = [
  '018f2a3b-4c5d-7e6f-8a9b-0c1d2e3f4a5b',
  '018F2A3B-4C5D-7E6F-8A9B-0C1D2E3F4A5B',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  '0193b2c4-1111-7aaa-9bbb-123456789abc',
  '0193b2c4-2222-7aaa-9bbb-123456789abc',
  '0193b2c4-3333-7aaa-9bbb-123456789abc',
  '0193b2c4-4444-7aaa-9bbb-123456789abc',
  '0193b2c4-5555-7aaa-9bbb-123456789abc',
  '0193b2c4-6666-7aaa-9bbb-123456789abc',
  '0193b2c4-7777-7aaa-9bbb-123456789abc',
  '0193b2c4-8888-7aaa-9bbb-123456789abc',
];
const DEPTS = [null, { slot: 0, colour_token: null }, { slot: 3, colour_token: 'g-cat-7' }, { slot: 9, colour_token: null }, { slot: 1, colour_token: 'chart-3' }, { slot: 6, colour_token: 'chart-8' }, { slot: 2, colour_token: 'chart-9' }];
const ROWS = [
  null,
  { seed: 0, swatch: 1, migrated_from: 'avatar:nova:cat-7:headset' },
  { seed: 12345, swatch: 4, migrated_from: 'avatar:pip:cat-10:' },
  { seed: 777, swatch: 5, migrated_from: null },
];
const BUILTINS = [null, null, null, 'conductor', 'studio'];

const cases = [];
IDS.forEach((id, i) => {
  const builtin_key = BUILTINS[i % BUILTINS.length];
  const department = DEPTS[i % DEPTS.length];
  const row = ROWS[i % ROWS.length];
  const fam = family(builtin_key, department);
  const migrated = !!row?.migrated_from?.startsWith('avatar:');
  const def = fnv1a32(id.toLowerCase());
  const seed = row && (row.seed > 0 || !migrated) ? row.seed : def;
  const swatch = row && fam !== 'conductor' && row.swatch !== null ? row.swatch : null;
  const source = row ? (migrated ? 'migrated' : 'chosen') : 'default';
  cases.push({ input: { agent_id: id, builtin_key, department, row }, expect: { seed, swatch, hue_family: fam, source, variant: seed % 8 } });
});

const palettes = ['cat-7', 'cat-8', 'cat-9', 'cat-10', 'cat-11', 'cat-12', 'cat-0'].map((palette) => ({ palette, swatch: swatchFromPalette(palette) }));

const doc = {
  version: 1,
  rule: 'seed = fnv1a32(utf8(lowercase(agent_id))); hue_family: conductor | builtin (other built-ins, no department) | dept-N (colour_token chart-N) | dept-(slot mod 8 + 1), slot by (position, id); swatch from the row (never the Conductor); source chosen | migrated | default; a carried-over row with seed 0 uses the default seed; carried-over swatch = palette number mod 6; variant = seed mod 8 (web only)',
  fnv: [
    { s: '', h: fnv1a32('') },
    { s: 'a', h: fnv1a32('a') },
    { s: 'foobar', h: fnv1a32('foobar') },
    { s: 'é', h: fnv1a32('é') },
  ],
  cases,
  palettes,
};
const text = JSON.stringify(doc, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const cur = readFileSync(OUT, 'utf8');
  if (cur !== text) {
    console.error('vectors.json is out of date: run node scripts/fos/creatures/make-vectors.mjs');
    process.exit(1);
  }
  console.log('creature vectors: in sync');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(process.cwd(), OUT)} (${cases.length} cases)`);
}
