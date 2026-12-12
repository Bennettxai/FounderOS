import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { appearance, pageApi } from './brain-page-gl';
import { requireChrome } from './gl-helpers';
import { openInstrument, settle } from './instrument-page-gl';

/**
 * B-74: the visual review set for Brody after P3. Ten frames at 1440 x 900
 * (DPR 2) over the full path on the real /brain page: the entrance, idle,
 * lock-on, the sweep with pulses, the rotate, dive and grow to L2, the skill
 * card, the L3 field and its zoom, and Replay. Stepped through the frozen
 * clock, so each frame is exact. Written to research/v3-canvas/lookdev/p3/
 * only with FOS_INSTRUMENT_FRAMES=1 (a gate run never writes into the repo).
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off', apiOptions: pageApi('brain-530'), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../research/v3-canvas/lookdev/p3');

async function shot(page: Page, name: string, t: number): Promise<void> {
  await page.evaluate((x) => window.__instrument!.setTime(x), t);
  await settle(page);
  const b = await page.getByTestId('kg-stage').screenshot({ type: 'png', animations: 'disabled' });
  writeFileSync(path.join(OUT, `${name}.png`), b);
}

test('B-74 review frames', async ({ page }) => {
  test.skip(process.env.FOS_INSTRUMENT_FRAMES !== '1', 'writes the review set only with FOS_INSTRUMENT_FRAMES=1');
  test.setTimeout(180_000);
  mkdirSync(OUT, { recursive: true });
  await appearance(page, 'grey');
  // The entrance from 0, on a frozen clock.
  await openInstrument(page, '?kgTime=0&kgEntrance=1');
  await shot(page, '01-entrance-420ms', 420);

  // Idle, with the hover crosshair on a skill and lock-on on a Sales creature (its plate in).
  const ids = await page.evaluate(() => {
    const L = window.__instrument!.layout()!;
    return { creature: L.creatures.find((c) => c.slot === 0)!.id, skill: L.skills.find((s) => s.slot === 1)!.id };
  });
  await page.evaluate((x) => {
    const i = window.__instrument!;
    i.setTime(4000);
    i.hover(x.skill);
    i.lock('creature', x.creature);
  }, ids);
  await shot(page, '02-idle-hover-lock-on', 4400);
  await page.evaluate(() => {
    window.__instrument!.hover(null);
    window.__instrument!.card(null);
  });

  // The sweep (an ingest's started and progress, as K6 sends them) with read and write pulses from the payload's agents.
  await page.evaluate(() => {
    const i = window.__instrument!;
    i.setTime(5000);
    i.feed({ type: 'ingest.started', at: '', ingest_id: 'i1', source: 'uploads', done: 0, total: 120 });
    i.setTime(6200);
    i.feed({ type: 'ingest.progress', at: '', ingest_id: 'i1', source: 'uploads', done: 42, total: 120 });
    const L = i.layout()!;
    L.creatures
      .filter((_, k) => k % 5 === 0)
      .forEach((c, k) => {
        i.setTime(6750 + (k % 6) * 50);
        i.feed({ type: k % 2 ? 'knowledge.write' : 'knowledge.read', at: '', agent_id: c.id, target: {} });
      });
  });
  await shot(page, '03-sweep-and-pulses', 7000);
  await page.evaluate(() => window.__instrument!.feed({ type: 'ingest.finished', at: '', ingest_id: 'i1', source: 'uploads', done: 120, total: 120 }));

  // Rotate, dive and grow: Marketing (slot 3, bearing 315) turns 135 degrees the short way to 6 o'clock.
  await page.evaluate(() => {
    window.__instrument!.setTime(10_000);
    window.__instrument!.enter(3);
  });
  await shot(page, '04-rotate-450ms', 10_450);
  await shot(page, '05-dive-900ms', 10_900);
  await shot(page, '06-grow-1100ms', 11_100);
  await shot(page, '07-l2-settled', 13_000);

  // The skill card on one of Marketing's skills.
  const skill = await page.evaluate(() => window.__instrument!.layout()!.skills.find((s) => s.slot === 3)!.id);
  await page.evaluate((id) => window.__instrument!.card(id), skill);
  await shot(page, '08-l2-skill-card', 14_000);
  await page.evaluate(() => window.__instrument!.card(null));

  // L3: back to the dial, then into the core; then 4x on Tech's newest band.
  await page.evaluate(() => {
    window.__instrument!.back();
    window.__instrument!.setTime(20_000);
    window.__instrument!.core();
  });
  await shot(page, '09-l3-field', 21_000);
  await page.evaluate(() => {
    const i = window.__instrument!;
    const L = i.layout()!;
    const tech = L.sectors.find((s) => s.slot === 4)!;
    const b = (tech.bearing * Math.PI) / 180;
    i.zoom(4, 0.8 * L.R * Math.sin(b), -0.8 * L.R * Math.cos(b));
  });
  await shot(page, '10-l3-zoom-4x', 21_500);
  expect(await page.evaluate(() => window.__instrument!.stats().blankFrames)).toBe(0);
});

test('B-74 review frame: Replay the week', async ({ page }) => {
  test.skip(process.env.FOS_INSTRUMENT_FRAMES !== '1', 'writes the review set only with FOS_INSTRUMENT_FRAMES=1');
  test.setTimeout(120_000);
  await appearance(page, 'grey');
  await openInstrument(page, '?kgTime=4000');
  await page.getByTestId('instrument-replay').click();
  await expect(page.getByTestId('instrument-replay-date')).not.toHaveText('REPLAY NOT AVAILABLE');
  // Replay plays on its own clock: let it reach mid-week, pause, then show its pulses mid-flight.
  await page.waitForTimeout(9000);
  await page.getByTestId('instrument-replay-play').click();
  await shot(page, '11-replay-mid-week', 4250);
});
