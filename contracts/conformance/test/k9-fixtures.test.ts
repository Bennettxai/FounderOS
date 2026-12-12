// V-02: the K9 fixtures, the stress timeline and the 40 snap golden cases.
// Run alone with `npm --prefix contracts/conformance test -- k9-fixtures`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { checkFixtures } from '../src/fixtures.ts';
import { type Timeline, snap } from '../src/k9-snap.ts';
import { SchemaRegistry } from '../src/registry.ts';
import { CONTRACTS, readJson } from './helpers.ts';

const reg = new SchemaRegistry(CONTRACTS);
const FIX = join(CONTRACTS, 'video', 'fixtures');
const STRESS = resolve(CONTRACTS, '..', 'scripts', 'video', 'make-stress-timeline.mjs');

test('k9-fixtures: every video fixture checks out', () => {
  const results = checkFixtures(reg).filter((r) => r.file.startsWith('video/'));
  const bad = results.filter((r) => !r.ok);
  assert.deepEqual(bad, [], bad.map((r) => `${r.file}: ${r.detail}`).join('\n'));
  const names = (kind: string) => results.filter((r) => r.kind === kind).map((r) => r.file.split('/').pop());
  for (const n of ['bp3d-mini', 'hf-mini', 'footage-edl', 'vsl-v4-shape']) assert.ok(names('valid').includes(`timeline--${n}.json`), n);
  for (const n of ['end-before-start', 'word-t1-before-t0', 'unknown-track-kind', '5001-items']) assert.ok(names('invalid').includes(`timeline--${n}.json`), n);
});

test('k9-fixtures: the invalid timelines fail on the rule they name', () => {
  const v = (name: string) => reg.validate('video/timeline.json', readJson(join(FIX, 'invalid', `timeline--${name}.json`)));
  assert.ok(v('end-before-start').issues.some((i) => i.keyword === 'x-fos-lte' && i.path === '/tracks/0/items/0'));
  assert.ok(v('word-t1-before-t0').issues.some((i) => i.keyword === 'x-fos-lte' && i.path === '/words/1'));
  assert.ok(v('unknown-track-kind').issues.some((i) => i.path === '/tracks/2/kind'));
  const many = v('5001-items');
  assert.ok(many.issues.some((i) => i.keyword === 'x-fos-maxTotal'));
  assert.ok(!many.issues.some((i) => i.keyword === 'maxItems'), 'no single track is over 5,000: only the total is');
  const tl = readJson(join(FIX, 'invalid', 'timeline--5001-items.json'));
  assert.equal(tl.tracks.reduce((n: number, t: { items: unknown[] }) => n + t.items.length, 0), 5001);
});

test('k9-fixtures: bp3d-mini has V-42 shape (36 words over 12 s)', () => {
  const tl = readJson(join(FIX, 'valid', 'timeline--bp3d-mini.json'));
  assert.equal(tl.words.length, 36);
  assert.equal(tl.fps, 24);
  assert.equal(tl.duration_frames, 12 * 24);
  assert.ok(tl.words.at(-1).t1 <= 12);
  assert.deepEqual(tl.words.map((w: { id: number }) => w.id), [...Array(36).keys()], 'stable word ids');
  assert.equal(tl.kit.id, 'blueprint_3d');
});

test('k9-fixtures: hf-mini has 3 clips, a relative start and a nested composition', () => {
  const tl = readJson(join(FIX, 'valid', 'timeline--hf-mini.json'));
  const clips = tl.tracks.filter((t: { kind: string }) => t.kind === 'clip').flatMap((t: { items: unknown[] }) => t.items);
  assert.equal(clips.filter((c: { id: string }) => !c.id.includes('/')).length, 3);
  assert.ok(clips.some((c: { anchor: { type: string } }) => c.anchor.type === 'item'), 'a relative start');
  assert.ok(clips.some((c: { id: string }) => c.id.includes('/')), 'a clip inside a nested composition');
});

test('k9-fixtures: vsl-v4-shape matches its generator and the V-46 shape', () => {
  const res = spawnSync(process.execPath, [STRESS, '--check'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const tl = readJson(join(FIX, 'valid', 'timeline--vsl-v4-shape.json'));
  assert.equal(tl.fps, 24);
  assert.equal(tl.duration_frames, 3515);
  const count = (id: string) => tl.tracks.find((t: { id: string }) => t.id === id).items.length;
  assert.deepEqual([count('camera'), count('groups'), count('packets'), count('labels'), count('planes')], [34, 524, 204, 36, 25]);
  const items = tl.tracks.reduce((n: number, t: { items: unknown[] }) => n + t.items.length, 0);
  assert.ok(items >= 780 && items <= 900, `about 800 items, has ${items}`);
});

type Golden = {
  timelines: Record<string, Timeline>;
  cases: Array<{ id: string; timeline: string; kind: 'cut' | 'trim' | 'move' | 'retime' | 'swap_clip'; asked: { from_ms: number; to_ms: number }; item_id?: string; expect: ReturnType<typeof snap> }>;
};
const golden = readJson<Golden>(join(FIX, 'snap-cases.json'));

test('k9-fixtures: snap-cases.json has 40 well-formed cases', () => {
  assert.equal(golden.cases.length, 40);
  assert.equal(new Set(golden.cases.map((c) => c.id)).size, 40, 'unique ids');
  for (const [name, tl] of Object.entries(golden.timelines)) {
    const v = reg.validate('video/timeline.json', tl);
    assert.ok(v.ok, `${name}: ${JSON.stringify(v.issues)}`);
  }
  for (const c of golden.cases) {
    assert.ok(golden.timelines[c.timeline], `${c.id}: timeline ${c.timeline}`);
    for (const r of [c.asked, c.expect.snapped]) assert.ok(reg.validate('video/edit-op.json#/$defs/range', r).ok, `${c.id}: range`);
    assert.ok(reg.validate('video/timeline.json#/$defs/anchor', c.expect.anchor).ok, `${c.id}: anchor`);
  }
  const kinds = new Set(golden.cases.map((c) => c.expect.anchor.type));
  assert.deepEqual([...kinds].sort(), ['frame', 'item', 'shot', 'words'], 'every snapping rule is covered');
});

test('k9-fixtures: the reference snapping reproduces every golden case', () => {
  for (const c of golden.cases) {
    assert.deepEqual(snap(golden.timelines[c.timeline], c.kind, c.asked, c.item_id), c.expect, c.id);
  }
});

test('k9-fixtures: golden cases checked by hand against V-video.md 3.4', () => {
  const at = (id: string) => {
    const c = golden.cases.find((x) => x.id === id);
    assert.ok(c, id);
    return c.expect;
  };
  // "thing" is 900 to 1300 and "nobody" starts at 1600: the gap before stays, the gap after goes.
  assert.deepEqual(at('words-inside-one-word').snapped, { from_ms: 900, to_ms: 1600 });
  // "nobody" (1600 to 2100) is exactly half inside 1850 to 2700, so it counts.
  assert.deepEqual(at('words-half-in-counts').anchor, { type: 'words', i0: 5, i1: 7 });
  // The last word ends at its own t1.
  assert.deepEqual(at('words-last-word').snapped, { from_ms: 4700, to_ms: 5200 });
  // Both edges land on 3000: the shot holding the centre (s2, 3000 to 5500), and the end moved 2,300 ms.
  assert.deepEqual(at('shots-same-boundary'), { snapped: { from_ms: 3000, to_ms: 5500 }, anchor: { type: 'shot', shot_id: 's2' }, far: true });
  // 1000 to 1010 ms is one frame at 24 fps: 1000 to 1042.
  assert.deepEqual(at('frame-min-one-frame').snapped, { from_ms: 1000, to_ms: 1042 });
  // At 25 fps, 1020 ms is frame 25.5 and rounds up to 26 (1040 ms).
  assert.deepEqual(at('frame-round-half-up').snapped, { from_ms: 1040, to_ms: 2080 });
});
