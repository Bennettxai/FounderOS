import assert from 'node:assert/strict';
import { rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkFixtures, checkRegistry, coverage, fixtureRef } from '../src/fixtures.ts';
import { ID_BASE, SchemaRegistry } from '../src/registry.ts';
import { CONTRACTS, readJson, scratchContracts, writeJson } from './helpers.ts';

const reg = new SchemaRegistry(CONTRACTS);

test('the registry loads every schema under contracts/ and compiles each', () => {
  for (const area of ['canvas/space.json', 'canvas/window.json', 'canvas/group.json', 'canvas/layout.json', 'canvas/viewport.json', 'canvas/kind-registry.json',
    'ws/canvas-client.json', 'ws/canvas-server.json', 'share/link.json', 'share/session.json', 'share/redeem.json', 'share/audit.json',
    'brain/events.json', 'agents/events.json', 'modules/manifest.json', 'video/timeline.json', 'video/edit-op.json', 'import/records.json']) {
    assert.ok(reg.has(area), `${area} is a schema`);
  }
  for (const s of reg.schemas) assert.doesNotThrow(() => reg.validator(s), s);
  assert.deepEqual(reg.data, ['canvas/kinds.json'], 'kinds.json is the registry itself, not a schema');
});

test('a schema whose $id does not match its path is refused', () => {
  const dir = scratchContracts();
  try {
    const p = join(dir, 'canvas', 'group.json');
    writeJson(p, { ...readJson<object>(p), $id: ID_BASE + 'canvas/elsewhere.json' });
    assert.throws(() => new SchemaRegistry(dir), /\$id must be/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fixture names map to a schema or one of its $defs', () => {
  assert.equal(fixtureRef('canvas', 'window--video.json'), 'canvas/window.json');
  assert.equal(fixtureRef('share', 'link.create--role-control.json'), 'share/link.json#/$defs/create');
  assert.equal(fixtureRef('brain', 'events.guest_knowledge_read--uri.json'), 'brain/events.json#/$defs/guest_knowledge_read');
  assert.equal(fixtureRef('canvas', 'window.json'), null);
  assert.equal(fixtureRef('canvas', 'Window--x.json'), null);
});

test('every fixture in the tree checks out, and every schema has both kinds', () => {
  const results = checkFixtures(reg);
  const bad = results.filter((r) => !r.ok);
  assert.deepEqual(bad, [], bad.map((r) => `${r.file}: ${r.detail}`).join('\n'));
  assert.ok(results.length >= 200, `only ${results.length} fixtures`);
  assert.deepEqual(coverage(reg, results), []);
});

test('the named CONTRACTS rules each have an invalid fixture that fails', () => {
  const results = checkFixtures(reg);
  const failing = new Set(results.filter((r) => r.kind === 'invalid' && r.ok).map((r) => r.file));
  for (const f of [
    'import/fixtures/invalid/records.preset--env-value-arg.json', // K10 env value
    'import/fixtures/invalid/records.project--email-name.json', // K10 email
    'share/fixtures/invalid/link--role-control.json', // K5 role control
    'canvas/fixtures/invalid/window--props-over-8kb.json', // K1 props over 8 KB
    'ws/fixtures/invalid/canvas-client--hello-no-space.json', // K3 client frame shape
    'ws/fixtures/invalid/canvas-client--frame-over-16kb.json', // K3 frame size
    'agents/fixtures/invalid/events--state-needs-setup.json', // K7 CR55
  ]) {
    assert.ok(failing.has(f), `${f} fails as named`);
  }
});

test('an invalid fixture that passes is reported', () => {
  const dir = scratchContracts();
  try {
    const p = join(dir, 'share', 'fixtures', 'invalid', 'link--role-control.json');
    writeJson(p, { ...readJson<object>(p), role: 'view' });
    const r = checkFixtures(new SchemaRegistry(dir)).find((x) => x.file === 'share/fixtures/invalid/link--role-control.json');
    assert.equal(r?.ok, false);
    assert.match(r?.detail ?? '', /passed, but must fail/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an invalid fixture that fails for another reason is reported', () => {
  const dir = scratchContracts();
  try {
    const p = join(dir, 'share', 'fixtures', 'invalid', 'link--role-control.json');
    writeJson(p, { ...readJson<object>(p), role: 'view', max_guests: 0 });
    const r = checkFixtures(new SchemaRegistry(dir)).find((x) => x.file === 'share/fixtures/invalid/link--role-control.json');
    assert.equal(r?.ok, false);
    assert.match(r?.detail ?? '', /failed, but not at \/role/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a valid fixture that fails, an unlisted invalid one and a missing kind are reported', () => {
  const dir = scratchContracts();
  try {
    const v = join(dir, 'canvas', 'fixtures', 'valid', 'viewport--member.json');
    writeJson(v, { ...readJson<object>(v), zoom: 9 });
    const expectPath = join(dir, 'brain', 'fixtures', 'invalid', '_expect.json');
    const expect = readJson(expectPath);
    delete expect['events--unknown-type.json'];
    writeJson(expectPath, expect);
    for (const f of ['manifest--user-module-available', 'manifest--unshareable-guest-edit', 'manifest--permission-shape', 'manifest--window-kind', 'manifest--no-routes', 'manifest.list--major-2']) {
      unlinkSync(join(dir, 'modules', 'fixtures', 'invalid', `${f}.json`));
    }
    const r2 = new SchemaRegistry(dir);
    const results = checkFixtures(r2);
    const byFile = (f: string) => results.find((x) => x.file === f);
    assert.equal(byFile('canvas/fixtures/valid/viewport--member.json')?.ok, false);
    assert.match(byFile('brain/fixtures/invalid/events--unknown-type.json')?.detail ?? '', /missing from _expect.json/);
    assert.ok(results.some((x) => !x.ok && /lists manifest--no-routes.json, which doesn't exist/.test(x.detail ?? '')));
    assert.ok(coverage(r2, results).includes('modules/manifest.json has no invalid fixture'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the K2 registry checks pass, and catch drift from window.json', () => {
  assert.deepEqual(checkRegistry(reg), []);
  const dir = scratchContracts();
  try {
    const p = join(dir, 'canvas', 'kinds.json');
    const kinds = readJson(p);
    const video = kinds.kinds.find((k: { kind: string }) => k.kind === 'video');
    video.min.w = 300;
    video.props_schema = 'canvas/props/missing.json';
    kinds.kinds.push({ ...kinds.kinds[0] });
    writeJson(p, kinds);
    const problems = checkRegistry(new SchemaRegistry(dir)).join('\n');
    assert.match(problems, /video: props_schema canvas\/props\/missing\.json doesn't resolve/);
    assert.match(problems, /window\.json video: sizes 360\/4000\/300\/3000 differ/);
    assert.match(problems, /lists agent_chat twice/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the registry holds all 18 kinds with CR69 video sizes and the K2 table', () => {
  const { kinds } = readJson(join(CONTRACTS, 'canvas', 'kinds.json'));
  assert.equal(kinds.length, 18);
  const by = (k: string) => kinds.find((e: { kind: string }) => e.kind === k);
  assert.deepEqual([by('video').min, by('video').default, by('video').max], [{ w: 360, h: 300 }, { w: 640, h: 520 }, { w: 4000, h: 3000 }]);
  assert.equal(by('video').ref_type, 'media_edit');
  for (const k of ['terminal_local', 'browser_local', 'whatsapp', 'user_module']) assert.equal(by(k).shareable, false, k);
  for (const k of ['whatsapp', 'user_module']) assert.equal(by(k).available, 'reserved', k);
  for (const k of ['terminal_local', 'browser_local']) assert.equal(by(k).available, 'operator_only', k);
  for (const k of ['terminal_cloud', 'browser_cloud', 'computer']) assert.equal(by(k).available, 'needs_setup', k);
  assert.equal(by('browser_local').live_cost, 'native');
  assert.equal(by('browser_embed').ref_type, null);
  assert.deepEqual(by('agent_chat').guest.edit, ['send']);
  assert.deepEqual(by('video').guest.edit, ['play', 'comment']);
});
