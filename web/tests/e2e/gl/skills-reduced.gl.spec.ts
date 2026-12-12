import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { appearance } from './brain-page-gl';
import { requireChrome } from './gl-helpers';
import { liveFor, openSkillsGl, sample, treeApi } from './skills-page-gl';
import { withExtraSkill } from '../mocks/skills';

/**
 * W07-16: reduced motion (§5.8, with W06 §6.5's rules), both through the
 * app's own setting (data-motion="reduced") and the OS (emulated). Settled,
 * nothing draws; growth is a 2 s static ring; the replay steps without tweens.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off' });

const rafCounter = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __raf: number; requestAnimationFrame: typeof requestAnimationFrame };
    w.__raf = 0;
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      orig((t) => {
        w.__raf++;
        cb(t);
      });
  });
const rafs = (page: Page) => page.evaluate(() => (window as unknown as { __raf: number }).__raf);

for (const how of ['setting', 'os'] as const) {
  test.describe(`reduced motion by the ${how === 'setting' ? 'app setting' : 'OS'}`, () => {
    const live = liveFor(79);
    test.use({ apiOptions: treeApi(79, { live }), ...(how === 'os' ? { reducedMotion: 'reduce' as const } : {}) });

    test('settled: 0 rAF callbacks; growth is a static ring for 2 s; the replay steps without tweening', async ({ page }) => {
      await rafCounter(page);
      if (how === 'setting') await appearance(page, 'grey', 'reduced');
      await openSkillsGl(page);
      if (how === 'setting') await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
      await page.waitForTimeout(800);
      const r0 = await rafs(page);
      await page.waitForTimeout(2000);
      expect((await rafs(page)) - r0, 'rAF callbacks over 2 s, settled').toBe(0);
      // The lean is off.
      const box = (await page.getByTestId('skills-stage').boundingBox())!;
      await page.mouse.move(box.x + box.width - 20, box.y + 20);
      expect(await page.locator('.sk-lean').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
      // Growth: the leaf is there at once, with a static ring for 2 s and no burst.
      live.push([{ type: 'skills.created', data: { slug: 'calm-one' } }], withExtraSkill(live.payload, 'calm-one', 'Voice', 'Style'));
      await page.waitForFunction(() => window.__skillsTree!.ids().includes('leaf:calm-one'), null, { timeout: 10_000 });
      await expect(page.getByTestId('skills-static-ring')).toHaveCount(1);
      const s = (await sample(page, 'leaf:calm-one'))!;
      expect(s.alpha).toBeCloseTo(1, 2);
      expect(s.scale).toBeCloseTo(1, 2);
      expect(s.burstA).toBe(0);
      await page.waitForTimeout(2150);
      await expect(page.getByTestId('skills-static-ring')).toHaveCount(0);
      // The replay: every leaf is either hidden or whole at every sample (no tween), and appearances ring for 600 ms.
      await page.getByTestId('skills-replay-play').click();
      await page.getByTestId('skills-replay-speed-4').click();
      let rings = 0;
      for (let k = 0; k < 12; k++) {
        await page.waitForTimeout(150);
        const alphas = await page.evaluate(() => {
          const t = window.__skillsTree!;
          return t.ids().filter((id) => id.startsWith('leaf:')).map((id) => t.sample(id)!.alpha);
        });
        for (const a of alphas) expect(a < 0.02 || a > 0.68, `alpha ${a} is mid-tween`).toBe(true);
        rings = Math.max(rings, await page.getByTestId('skills-static-ring').count());
      }
      expect(rings).toBeGreaterThan(0);
    });
  });
}
