import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectGpu, requireChrome } from './gl-helpers';
import { lookdev, openLookdev } from './instrument-lookdev-page';

/**
 * B-04 (spec/v3/workstreams/B-brain.md §9): the look-dev sheet. Every frame
 * renders twice with identical hashes (frozen with kgTime, no clock), and
 * the sheet's files are present in research/v3-canvas/lookdev/ (written by
 * scripts/fos/instrument/lookdev.mjs).
 */
test.use({ trace: 'off', colorScheme: 'dark' });
test.beforeAll(() => requireChrome());
test.setTimeout(300_000);

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../research/v3-canvas/lookdev');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('every frame renders twice with identical hashes', async ({ page }) => {
  await expectGpu(page);
  await openLookdev(page, 'frame=01-dial&kgTime=4000');
  const ld = lookdev(page);
  const frames = (await ld.frames()).filter((f) => !f.id.startsWith('05f'));
  expect(frames.map((f) => f.id.slice(0, 2))).toEqual(['01', '02', '03', '04', '05', '06', '06', '07', '08', '09', '10', '11']);
  const stage = page.locator('[data-fos-stage="instrument"]');
  for (const f of frames) {
    await ld.render(f.id, f.defaultT);
    const a = sha(await stage.screenshot({ animations: 'disabled' }));
    // Something else in between, so the second draw starts from a different picture.
    await ld.render('01-dial', 0);
    await ld.render(f.id, f.defaultT);
    const b = sha(await stage.screenshot({ animations: 'disabled' }));
    expect(b, `${f.id} hash`).toBe(a);
  }
  // The clip's frames are deterministic too: one mid-sequence frame, twice.
  await ld.render('05f-dive-clip', 1000);
  const c1 = sha(await stage.screenshot());
  await ld.render('05f-dive-clip', 1000);
  expect(sha(await stage.screenshot())).toBe(c1);
});

test('the sheet files are in research/v3-canvas/lookdev', async () => {
  const files = ['01-dial', '02-shapes', '03-lock-on', '04-sweep', '05-dive', '06a-l2', '06b-l2-card', '07-l3', '08-creatures', '09-zoom', '10-pulses', '11-calm'].map((f) => `${f}.png`);
  for (const f of [...files, 'sheet.png', 'dive.mp4', 'frames.json', 'ORIGINALITY.md', 'APPROVALS.md']) expect(existsSync(path.join(OUT, f)), f).toBe(true);
});
