// W09-09: node --test scripts/fos/parity/capture-founderos-2.0.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { baselineConfig, baselineSpec, keptProblems, keptTargets, refuseScratchInsideCheckout, tagCommit } from './capture-founderos-2.0.mjs';
import { HERE, KEPT_RECORDS_DIR, KEPT_REGIONS_FILE, ROOT, WEB, loadAnnotations, readJson } from './lib.mjs';

const regions = readJson(KEPT_REGIONS_FILE);
const annotations = loadAnnotations(KEPT_RECORDS_DIR);

test('the kept regions file matches the kept annotations', () => {
  assert.deepEqual(keptProblems(regions, annotations), []);
  const broken = structuredClone(regions);
  delete broken['studio-calendar'].regions['studio-calendar.list'];
  broken['studio-calendar'].regions['studio-calendar.extra'] = '.x';
  assert.deepEqual(keptProblems(broken, annotations), ['studio-calendar: no selector for studio-calendar.list', 'studio-calendar: selector for unknown region studio-calendar.extra']);
});

test('the worktree and the build are refused inside this checkout', () => {
  assert.throws(() => refuseScratchInsideCheckout(join(ROOT, 'tmp')), /inside this checkout/);
  assert.throws(() => refuseScratchInsideCheckout(ROOT), /inside this checkout/);
  assert.doesNotThrow(() => refuseScratchInsideCheckout('/private/tmp/fos-parity-2.0'));
});

test("the 2.0 tag resolves, and an unknown one says so", () => {
  assert.match(tagCommit(regions['studio-calendar'].tag), /^[0-9a-f]{40}$/);
  assert.throws(() => tagCommit('fos-p999'), /no tag fos-p999/);
});

test("the spec run in the worktree uses that tag's own mocks and the harness's measure", () => {
  const def = regions['studio-calendar'];
  const src = baselineSpec({ screen: 'studio-calendar', def, measurePath: join(WEB, 'tests/e2e/layout/harness/measure.ts'), outDir: '/tmp/out' });
  assert.match(src, /from '\.\.\/mock-api'/);
  assert.match(src, /import \{ studioLibrary as mockOptions \} from '\.\.\/studio-helpers'/);
  assert.ok(src.includes(JSON.stringify(join(WEB, 'tests/e2e/layout/harness/measure.ts'))), 'measures with the harness file');
  assert.ok(src.includes(JSON.stringify(keptTargets(def))));
  assert.match(src, /countMatches: true/);
  const cfg = baselineConfig({ port: 5393, dist: '/tmp/dist', testDir: '/tmp/t' });
  assert.match(cfg, /npx vite preview --outDir \/tmp\/dist/);
  assert.match(cfg, /headless: true/);
  assert.match(cfg, /reuseExistingServer: false/);
});

test('--check starts nothing and passes on this checkout', async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  const out = execFileSync(process.execPath, [join(HERE, 'capture-founderos-2.0.mjs'), '--check', '--scratch', '/private/tmp/fos-parity-2.0-check'], { encoding: 'utf8', env: { ...process.env, FOS_BASELINE_PORT: String(port) } });
  assert.match(out, new RegExp(`check: 1 screen\\(s\\), port ${port} free`));
});
