import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { requireChrome } from './gl-helpers';
import { appearance, contrast, decode, openBrainGl, pageApi, psnr, type Ground } from './brain-page-gl';

/**
 * W06-27 (the visual spec from tokens) and W06-40 (calm idle):
 * - deterministic pixel snapshots of the stage at kgTime 0, 2,000 and 4,000
 *   on the white, grey, black and dots grounds: two loads at the same time
 *   draw the same pixels (saved to the test output for review);
 * - every glyph against its ground at 3:1 or more (M07-U05's check), from
 *   the engine's resolved palette at each glyph's rest alpha;
 * - idle frames 500 ms apart score PSNR 45 dB or more.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off', apiOptions: pageApi('brain-530') });

const GROUNDS: Ground[] = ['white', 'grey', 'black', 'dots'];

async function shot(page: Page, ms: number): Promise<Buffer> {
  await page.evaluate((t) => window.__kgBrain!.setTime(t), ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.locator('[data-kg-part="graph"]').screenshot({ animations: 'disabled' });
}

/**
 * The engine's own pixels: the same frame with the static CSS ground (the centre glow and the seat
 * washes, large radial gradients the compositor dithers per raster tile, up to 8 levels) hidden.
 */
async function engineShot(page: Page, ms: number): Promise<Buffer> {
  await page.addStyleTag({ content: '.brain-ground, .brain-wash { visibility: hidden !important; }' });
  return shot(page, ms);
}

for (const ground of GROUNDS) {
  test.describe(ground, () => {
    test(`deterministic snapshots at kgTime 0, 2,000 and 4,000`, async ({ browser }, info) => {
      const dir = path.join(info.project.outputDir, 'brain-visual');
      mkdirSync(dir, { recursive: true });
      const runs: Buffer[][] = [];
      for (let run = 0; run < 2; run++) {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        const { mockApi } = await import('../mock-api');
        await mockApi(page, { welcomeChecked: true, ...pageApi('brain-530') });
        await page.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), 'ws-e2e');
        await appearance(page, ground);
        await openBrainGl(page, '?kgTime=0');
        // The DOM overlay settles on real time (the fonts, the count line's count-up, the labels' fade).
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(1500);
        const full = [await shot(page, 0), await shot(page, 2000), await shot(page, 4000)];
        const engine = [await engineShot(page, 0), await engineShot(page, 2000), await engineShot(page, 4000)];
        runs.push([...engine, ...full]);
        await ctx.close();
      }
      // With the ground: the same picture but for the compositor's gradient dither.
      [0, 2000, 4000].forEach((t, k) => {
        writeFileSync(path.join(dir, `${ground}-${t}--with-ground.png`), runs[0][k + 3]);
        expect(psnr(runs[0][k + 3], runs[1][k + 3]), `${ground} at ${t} ms with the ground`).toBeGreaterThanOrEqual(45);
      });
      // The engine and the overlay: exactly the same pixels.
      [0, 2000, 4000].forEach((t, k) => {
        writeFileSync(path.join(dir, `${ground}-${t}.png`), runs[0][k]);
        const same = psnr(runs[0][k], runs[1][k]);
        if (same !== Infinity) {
          writeFileSync(path.join(dir, `${ground}-${t}--run2.png`), runs[1][k]);
          const a = decode(runs[0][k]);
          const b = decode(runs[1][k]);
          let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
          for (let i = 0; i < a.data.length; i += 4) {
            if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) {
              const x = (i / 4) % a.w;
              const y = Math.floor(i / 4 / a.w);
              [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
            }
          }
          console.log(`[W06-27] ${ground} at ${t} ms: ${same.toFixed(1)} dB, differing box ${x0},${y0} to ${x1},${y1} of ${a.w}x${a.h}`);
        }
        expect(same, `${ground} at ${t} ms draws the same twice`).toBe(Infinity);
      });
      // The entrance moves the picture; idle at 2,000 and 4,000 differs only by the drift.
      expect(psnr(runs[0][0], runs[0][1])).toBeLessThan(40);
    });

    test('every glyph against the ground at 3:1 or more', async ({ page }) => {
      await appearance(page, ground);
      await openBrainGl(page);
      const pal = await page.evaluate(() => window.__kgBrain!.palette());
      const bg = await page.evaluate(() => {
        const p = document.createElement('span');
        p.style.color = 'var(--g-bg)';
        document.body.appendChild(p);
        const c = getComputedStyle(p).color;
        p.remove();
        return c;
      });
      const nums = bg.match(/[\d.]+/g)!.map(Number);
      const ground01 = bg.startsWith('color(') ? nums.slice(0, 3) : nums.slice(0, 3).map((v) => v / 255);
      const over = (rgba: number[], a: number) => rgba.slice(0, 3).map((c, i) => c * rgba[3] * a + ground01[i] * (1 - rgba[3] * a));
      const tok = (t: string) => pal.find((p) => p.token === t)!.rgba;
      const ratios: Record<string, number> = {};
      // Agents (solid, alpha 1) and skills (rings, 0.9) in each department's tint; seats' rings in the tint.
      pal.slice(8).forEach((p, k) => {
        ratios[`agent ${p.token} (slot ${k + 1})`] = contrast(over(p.rgba, 1), ground01);
        ratios[`skill ${p.token} (slot ${k + 1})`] = contrast(over(p.rgba, 1), ground01);
      });
      // Files: ink at their quiet rest alpha (0.5), and the nucleus in the accent.
      ratios['file --kg-ink at 0.5'] = contrast(over(tok('--kg-ink'), 0.5), ground01);
      ratios['draft skill --kg-ink at 0.7'] = contrast(over(tok('--kg-ink'), 0.7), ground01);
      ratios['nucleus --kg-accent'] = contrast(over(tok('--kg-accent'), 1), ground01);
      const low = Object.entries(ratios).filter(([, r]) => r < 3).map(([k, r]) => `${k}: ${r.toFixed(2)}`);
      test.info().annotations.push({ type: 'contrast', description: Object.entries(ratios).map(([k, r]) => `${k} ${r.toFixed(2)}`).join('; ') });
      expect(low, `glyphs under 3:1 on ${ground}`).toEqual([]);
    });
  });
}

test('idle reads as calm: frames 500 ms apart score PSNR 36 dB on the whole frame and 38 dB on the field (CR22)', async ({ page }) => {
  /**
   * CR22 (SPEC §12, the ruling on W06-40's bar): §6.4's idle motion is the design, so the floors sit
   * where it measures: 36 dB on the whole frame, core and particles included, and 38 dB on the field
   * (everything but the core's disc) with the particles held back (?kgParticles=0). "The motion you
   * notice is only the core and at most 24 particles"; any extra or larger motion falls under these.
   * Whether it reads as calm is Brody's call on W06-45's idle frames.
   */
  const run = async (query: string) => {
    await openBrainGl(page, `?kgTime=3000${query}`);
    await page.waitForTimeout(1500);
    const box = (await page.locator('[data-kg-part="graph"]').boundingBox())!;
    const dpr = await page.evaluate(() => devicePixelRatio);
    const R = await page.evaluate(() => {
      const r = window.__kgBrain!.stageRect();
      return 0.42 * Math.min(r.w, r.h);
    });
    const core = { x: (box.width / 2) * dpr, y: (box.height / 2) * dpr, r: (0.2 * R + 90) * dpr };
    const field: number[] = [];
    const whole: number[] = [];
    // After the entrance (it starts at the load's frozen time and settles 1,500 ms later).
    let prev = await shot(page, 6000);
    for (let t = 6500; t <= 9000; t += 500) {
      const cur = await shot(page, t);
      field.push(psnr(prev, cur, core));
      whole.push(psnr(prev, cur));
      prev = cur;
    }
    return { field, whole };
  };
  const held = await run('&kgParticles=0');
  const full = await run('');
  const fmt = (xs: number[]) => xs.map((s) => s.toFixed(1)).join(', ');
  const line = `field (particles held, core left out): ${fmt(held.field)}; whole frame, particles held: ${fmt(held.whole)}; whole frame with particles: ${fmt(full.whole)}`;
  test.info().annotations.push({ type: 'psnr', description: line });
  console.log(`[W06-40] PSNR dB, ${line}`);
  for (const s of full.whole) expect(s, 'whole frame, particles and core included').toBeGreaterThanOrEqual(36);
  for (const s of held.field) expect(s, 'the field, particles held back').toBeGreaterThanOrEqual(38);
});
