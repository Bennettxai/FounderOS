import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { requireChrome } from './gl-helpers';
import { appearance, openBrainGl, pageApi } from './brain-page-gl';

/**
 * W06-45: the visual review set for Brody. Ten frames over 5 s at 1440 px for
 * each of the entrance, idle, focus and core open, stepped through the
 * frozen clock (kgTime), plus one contact sheet per moment. Written to
 * research/v2/parity/brain/ only when FOS_BRAIN_FRAMES=1 (a gate run never
 * writes into the repo).
 *
 * The transitions are front-loaded so the moves read: the focus frames show
 * the wheel turning the department to 6 o'clock, its fan unfolding upright,
 * the other departments riding the sunk wheel and the core folding to the
 * 0.86H band; the core frames show the pages flying out and the orb growing.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off', apiOptions: pageApi('brain-530'), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../research/v2/parity/brain');
const MOMENTS: Record<string, { marks: number[]; note: string }> = {
  entrance: { marks: [0, 120, 240, 360, 520, 680, 860, 1100, 1500, 5000], note: 'first visit: the orb, trunks, seats, agents, skills, files' },
  idle: { marks: [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500], note: 'at rest: drift, the turning constellation, particles' },
  focus: { marks: [0, 120, 240, 360, 480, 600, 720, 900, 2000, 5000], note: 'Sales: the wheel turns it to 6 o’clock, the fan unfolds upright' },
  'core-open': { marks: [0, 100, 200, 300, 400, 560, 800, 1000, 2000, 5000], note: 'the dive: pages fly out, the orb grows to 0.9R' },
};

async function frame(page: Page, ms: number): Promise<Buffer> {
  await page.evaluate((t) => window.__kgBrain!.setTime(t), ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.screenshot({ type: 'jpeg', quality: 88, animations: 'disabled' });
}

async function sheet(page: Page, name: string, shots: Buffer[], marks: number[], note: string): Promise<Buffer> {
  const ctx = page.context();
  const p = await ctx.newPage();
  const cells = shots.map((b, i) => `<figure><img src="data:image/jpeg;base64,${b.toString('base64')}"><figcaption>${marks[i]} ms</figcaption></figure>`).join('');
  await p.setViewportSize({ width: 2400, height: 1000 });
  await p.setContent(
    `<html><body style="margin:0;background:#0b0d12;color:#c9ced8;font:14px system-ui"><h1 style="font:500 18px system-ui;margin:16px 20px">Brain: ${name}, ${note}</h1><main style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;padding:0 20px 20px">${cells}</main><style>figure{margin:0}img{width:100%;display:block;border-radius:6px}figcaption{padding:4px 0}</style></body></html>`,
  );
  const out = await p.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await p.close();
  return out;
}

for (const [name, m] of Object.entries(MOMENTS)) {
  test(`frames: ${name}`, async ({ page }) => {
    test.skip(process.env.FOS_BRAIN_FRAMES !== '1', 'writes the review set only with FOS_BRAIN_FRAMES=1');
    mkdirSync(OUT, { recursive: true });
    // The default dark ground (grey), as Brody's references are; the entrance from its first frame, and
    // every other moment from 3,000 ms, once the entrance (from 0) has settled.
    await appearance(page, 'grey');
    const base = name === 'entrance' ? 0 : 3000;
    await openBrainGl(page, '?kgTime=0');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1500);
    await page.evaluate((t) => window.__kgBrain!.setTime(t), base);
    if (name === 'focus') await page.evaluate(() => window.__kgBrain!.focus(0));
    if (name === 'core-open') {
      await page.waitForFunction(() => window.__kgBrain!.coreLoaded(), null, { timeout: 15_000 });
      await page.evaluate(() => window.__kgBrain!.openCore());
    }
    const shots: Buffer[] = [];
    for (const [k, t] of m.marks.entries()) {
      const b = await frame(page, base + t);
      shots.push(b);
      writeFileSync(path.join(OUT, `${name}-${String(k + 1).padStart(2, '0')}-${t}ms.jpg`), b);
    }
    writeFileSync(path.join(OUT, `${name}--sheet.jpg`), await sheet(page, name, shots, m.marks, m.note));
    expect(shots).toHaveLength(10);
  });
}
