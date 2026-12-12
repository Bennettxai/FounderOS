// node --test scripts/fos/security-docs-check.test.mjs (W01-SEC-13): the
// docs check on fixture change sets, and the documents it names exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkChange, entryMatches, isReviewed, loadMap, mappedHits, missingDocs, reviewedCommits } from './security-docs-check.mjs';
import { currentPhase, phaseIndex, reached } from './s22-phase.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'testdata/security-docs', name), 'utf8').split('\n');
const map = loadMap();

test('a change with no mapped file passes', () => {
  const r = checkChange(fixture('unmapped.txt'), map);
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits, []);
});

test('a mapped file without the threat model fails, naming the file and its items', () => {
  const r = checkChange(fixture('mapped-without-doc.txt'), map);
  assert.equal(r.ok, false);
  assert.deepEqual(r.hits.map((h) => h.file), ['desktop/backend-go/internal/founderos/platform/secrets.go']);
  assert.ok(r.hits[0].items.includes('SEC-11a'));
});

test('a mapped file with the threat model passes', () => {
  assert.equal(checkChange(fixture('mapped-with-doc.txt'), map).ok, true);
});

test("W01's migrations are mapped; other workstreams' are not", () => {
  assert.equal(checkChange(fixture('w01-migration.txt'), map).ok, false);
  assert.equal(checkChange(fixture('other-migration.txt'), map).ok, true);
});

test('desktop and compose files are mapped', () => {
  const hits = mappedHits(fixture('desktop-and-compose.txt').filter(Boolean), map);
  assert.deepEqual(hits.map((h) => h.items[0]), ['SEC-05a', 'SEC-02c']);
});

test('every map entry matches a file that exists (no dead globs)', () => {
  const root = path.resolve(here, '../..');
  const all = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist', 'deps', '_build', '.cache'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else all.push(path.relative(root, p));
    }
  };
  for (const d of ['desktop/backend-go/internal', 'desktop/backend-go/cmd', 'desktop/src', 'web', 'scripts/fos']) walk(path.join(root, d));
  all.push(...fs.readdirSync(root).filter((f) => f.startsWith('docker-compose')));
  all.push('desktop/forge.config.ts');
  // A 2.2 entry ("from": "Pn") may name a folder that lands in Pn; from the
  // gate of Pn on it must match a file too (S-TM-04).
  const now = currentPhase();
  for (const m of map.map) {
    if (m.from && !reached(m.from, now)) continue;
    assert.ok(all.some((f) => entryMatches(f, m)), `no file matches ${m.glob}${m.from ? ` (due from ${m.from}, held to ${now})` : ''}`);
  }
});

// S-TM-04: T's daemon, launcher and importer, M's share, rooms and
// canvassync, C's browser view and S's own modules and migrations are mapped
// to the threat model, one fixture change set each.
const s22 = [
  ['s22-daemon.txt', 'S-H-15'],
  ['s22-launcher.txt', 'S-H-04'],
  ['s22-importer.txt', 'S-I-01'],
  ['s22-share.txt', 'S-SH-02'],
  ['s22-rooms.txt', 'S-SH-16'],
  ['s22-canvassync.txt', 'S-SH-03'],
  ['s22-browser-view.txt', 'S-E-01'],
  ['s22-security-modules.txt', 'S-I-02'],
  ['s22-migrations.txt', 'S migrations 350 to 354'],
];
for (const [name, item] of s22) {
  test(`2.2: ${name} without the threat model fails, and with it passes`, () => {
    const files = fixture(name).filter(Boolean);
    const r = checkChange(files, map);
    assert.equal(r.ok, false);
    assert.deepEqual(r.hits.map((h) => h.file), files);
    for (const h of r.hits) assert.ok(h.items.includes(item), `${h.file} maps to ${h.items.join(', ')}, not ${item}`);
    assert.equal(checkChange([...files, map.doc], map).ok, true);
  });
}

test('2.2: tests, testdata and unmapped files in those folders need no threat-model edit', () => {
  const r = checkChange(fixture('s22-tests-and-unmapped.txt'), map);
  assert.deepEqual(r.hits, []);
  assert.equal(r.ok, true);
});

test('"except" leaves a file out of its entry only', () => {
  const entry = { glob: 'a/**', items: ['X'], except: ['**/*.test.ts'] };
  assert.equal(entryMatches('a/b/c.ts', entry), true);
  assert.equal(entryMatches('a/b/c.test.ts', entry), false);
  assert.equal(entryMatches('a/b/c.test.ts', { glob: 'a/**', items: ['X'] }), true);
});

test('every "from" names a 2.2 phase, and W01 entries carry none', () => {
  for (const m of map.map) {
    if (m.from !== undefined) assert.ok(phaseIndex(m.from) >= 0, `${m.glob}: from ${m.from}`);
    if (m.items.some((i) => /^(SEC|LOG|MOB|W01)/.test(i))) assert.equal(m.from, undefined, `${m.glob} is a W01 entry`);
  }
});

test('the security documents exist', () => {
  assert.deepEqual(missingDocs(map), []);
});

test('CR79: the 2.2 build review table names reviewed commits, each with the section that covers it', () => {
  const md = [
    '## 8. Something',
    '| `aaaaaaaa` | before the table | §5 H1 |',
    '## 9. 2.2 build review',
    '',
    '| Commit | What it changed | Covered by |',
    '|---|---|---|',
    '| `0123abcd` | the env module | §5 H1 |',
    '| `89abcdef01` | no section named | the importer |',
    '| `fedcba98` |  | §6 I1 |',
    '| 7654321a | not backticked | §5 H2 |',
    '## 10. After',
    '| `bbbbbbbb` | after the table | §5 H1 |',
  ].join('\n');
  const r = reviewedCommits(md);
  assert.deepEqual(r, ['0123abcd']);
  assert.equal(isReviewed('0123abcdef0123456789', r), true);
  assert.equal(isReviewed('0123abce', r), false);
  assert.deepEqual(reviewedCommits('## 9. Other\n| `0123abcd` | x | §5 H1 |'), []);
});

test("CR79: every row of the threat model's review table names a commit in this repo and a section", () => {
  const md = fs.readFileSync(path.join(here, '..', '..', map.doc), 'utf8');
  const rows = md.slice(md.indexOf('2.2 build review')).split('\n').filter((l) => /^\| `[0-9a-f]/.test(l));
  const r = reviewedCommits(md);
  assert.equal(r.length, rows.length, 'a review row has no section');
  for (const h of r) {
    const out = spawnSync('git', ['cat-file', '-t', h], { cwd: path.join(here, '..', '..'), encoding: 'utf8' });
    assert.equal(out.stdout.trim(), 'commit', `${h} isn't a commit here`);
  }
});
