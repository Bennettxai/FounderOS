// W16-15: node --test scripts/fos/parity/pairs.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HERE, CAPTURES_DIR, harness, pngSize } from './lib.mjs';
import { makePairs, missingPairs, pairEntries, readApprovals } from './pairs.mjs';
import { playwrightArgs } from './capture-founderos.mjs';

const { loadRecord } = await harness();
// Pinned pending: the live record's status changes as W11 lands it.
const funnel = { ...loadRecord('funnel'), status: 'pending' };

test('a pair: the GladOS capture beside the FounderOS one, with labels, and INDEX.md', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  // Stand in for a FounderOS capture of Funnel's ready state.
  copyFileSync(join(CAPTURES_DIR, 'funnel--not-set-up.png'), join(dir, 'funnel.founderos.png'));
  const made = await makePairs({ records: [funnel], dir, capturesDir: CAPTURES_DIR, commit: 'abc1234' });
  assert.deepEqual(made.map((m) => m.name), ['funnel']);
  const fos = pngSize(join(dir, 'funnel.founderos.png'));
  const pair = pngSize(join(dir, 'funnel.pair.png'));
  assert.equal(pair.w, 1440 + fos.w + 64);
  assert.ok(pair.h >= Math.max(900, fos.h) + 20, `pair height ${pair.h}`);
  assert.deepEqual(readFileSync(join(dir, 'funnel.gladOS.png')), readFileSync(join(CAPTURES_DIR, 'funnel.png')));
  const index = readFileSync(join(dir, 'INDEX.md'), 'utf8');
  assert.match(index, /\| `funnel` \| ready \| W11, P4 \| pending \| `funnel.png` \| yes \| \[funnel.pair.png\]\(funnel.pair.png\) \| not reviewed \|/);
  assert.match(index, /\| `funnel` \| not_set_up \| W11, P4 \| pending \| `funnel--not-set-up.png` \| no \| not yet \|/);
  assert.equal(existsSync(join(dir, 'funnel--not-set-up.pair.png')), false);
});

test('entries cover every record state with a capture, 390 included', async () => {
  const names = (await pairEntries([funnel, loadRecord('studio-watch'), loadRecord('studio-chat')])).map((e) => e.name);
  assert.deepEqual(names, ['funnel', 'funnel--not-set-up', 'studio-watch', 'studio-watch@390', 'studio-chat', 'studio-chat--history-open', 'studio-chat--thread', 'studio-chat@390', 'studio-chat@390--thread']);
});

test('the report lists enforced records without a current pair', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  const enforced = { ...funnel, status: 'enforced' };
  assert.deepEqual(await missingPairs({ records: [enforced], dir }), ['funnel: no pair', 'funnel--not-set-up: no pair']);
  assert.deepEqual(await missingPairs({ records: [funnel], dir }), []);
  const out = execFileSync(process.execPath, [join(HERE, 'pairs.mjs'), '--report'], { encoding: 'utf8' });
  assert.match(out, /pairs --report: \d+ enforced record\(s\); \d+ missing or stale pair\(s\) \(a warning, not a gate\)/);
});

test("Brody's approvals are read from APPROVALS.md", () => {
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  writeFileSync(join(dir, 'APPROVALS.md'), '| Screen | State | Pair date | Approved | Notes |\n|---|---|---|---|---|\n| funnel | ready | 2026-12-01 | yes | matches |\n');
  assert.deepEqual(readApprovals(dir), { 'funnel ready': { date: '2026-12-01', approved: 'yes', notes: 'matches' } });
});

test('capture-founderos runs the layout project headless, minus the self-test', () => {
  const args = playwrightArgs(['studio-chat', 'home'], '/tmp/out');
  assert.deepEqual(args.slice(0, 5), ['playwright', 'test', '--project=layout', '--grep-invert', 'self-test']);
  assert.equal(args.at(-1), 'layout: studio-chat |layout: home ');
});

test('a kept screen pairs with its 2.0 capture, labelled with the tag (W09-09)', async () => {
  const { KEPT_CAPTURES_DIR, KEPT_RECORDS_DIR } = await import('./lib.mjs');
  const cal = loadRecord('studio-calendar', KEPT_RECORDS_DIR);
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  copyFileSync(join(KEPT_CAPTURES_DIR, 'studio-calendar.png'), join(dir, 'studio-calendar.founderos.png'));
  const made = await makePairs({ records: [cal], dir, commit: 'abc1234' });
  assert.deepEqual(made.map((m) => m.name), ['studio-calendar']);
  assert.deepEqual(readFileSync(join(dir, 'studio-calendar.founderos-2.0.png')), readFileSync(join(KEPT_CAPTURES_DIR, 'studio-calendar.png')));
  assert.equal(existsSync(join(dir, 'studio-calendar.gladOS.png')), false);
  assert.match(readFileSync(join(dir, 'INDEX.md'), 'utf8'), /\| `studio-calendar` \| ready \| W09, P4 \| enforced \| 2\.0 fos-p10 `studio-calendar.png` \| yes \| \[studio-calendar.pair.png\]\(studio-calendar.pair.png\) \|/);
});
