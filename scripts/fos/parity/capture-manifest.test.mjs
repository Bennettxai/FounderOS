// W16-13: node --test scripts/fos/parity/capture-manifest.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTURES_DIR, MANIFEST_FILE, manifestProblems, parseCaptureName, pngFiles, pngSize, readJson } from './lib.mjs';
import { join } from 'node:path';

const manifest = readJson(MANIFEST_FILE);

// 43 from research 01's baseline, plus skills--empty (2026-11-25, the empty
// instance at the baseline's sha) for the skills.grid-empty region.
test('44 entries, one per file in research/v2/captures/gladOS', () => {
  assert.equal(manifest.captures.length, 44);
  assert.equal(pngFiles(CAPTURES_DIR).length, 44);
  assert.deepEqual(manifestProblems(manifest), []);
  assert.deepEqual(manifest.captures.map((c) => c.file).sort(), pngFiles(CAPTURES_DIR));
});

test('names follow the rules', () => {
  for (const c of manifest.captures) {
    const n = parseCaptureName(c.id);
    assert.ok(n, `${c.id} parses`);
    assert.equal(c.viewport[0], n.phone ? 390 : 1440, `${c.id}: @390 is a phone`);
    if (n.full) assert.notEqual(c.page, 'first', `${c.id}: --full is the whole page`);
  }
  assert.deepEqual(parseCaptureName('studio--thread@390'), { route: 'studio', state: 'thread', phone: true, full: false });
  assert.deepEqual(parseCaptureName('studio--thread-full'), { route: 'studio', state: 'thread-full', phone: false, full: true });
  assert.deepEqual(parseCaptureName('studio-edit-DEMO-H2B1@390'), { route: 'studio-edit-DEMO-H2B1', state: null, phone: true, full: false });
  assert.equal(parseCaptureName('home--Full'), null);
  assert.equal(parseCaptureName('home@390--x'), null);
  assert.equal(parseCaptureName('home---x'), null);
});

test('first-screen captures are one window; phones are 390 wide', () => {
  for (const c of manifest.captures) {
    const { w, h } = pngSize(join(CAPTURES_DIR, c.file));
    assert.equal(w, c.viewport[0] === 390 ? 390 : 1440, `${c.file} width`);
    if (c.page === 'first' && c.viewport[0] === 1440) assert.equal(h, 900, `${c.file} height`);
  }
});

test('a broken manifest is caught', () => {
  const bad = structuredClone(manifest);
  bad.captures.pop();
  bad.captures.push({ ...bad.captures[0] });
  bad.captures.push({ id: 'Bad Name', file: 'x.png', instance: 'nope', route: 'x', viewport: [1, 1], page: 'odd' });
  const p = manifestProblems(bad);
  assert.ok(p.some((x) => /duplicate id/.test(x)));
  assert.ok(p.some((x) => /naming rules/.test(x)));
  assert.ok(p.some((x) => /in .* but not in the manifest/.test(x)));
});
