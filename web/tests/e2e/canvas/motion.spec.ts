import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, frames, openWork, probes, win } from './canvas-helpers';

/**
 * C-27 (C §3.13, SPEC §3.4): one curve, and reduced motion (or Calm) makes
 * every move an instant cut. With reduced motion emulated the stage runs no
 * animation and an arrange lands in one frame; with motion on, the arrange
 * runs on the one curve.
 */
const ws = [win({ x: 900, y: 500, title: 'A' }), win({ x: -700, y: 40, title: 'B' }), win({ kind: 'agent_chat', x: 300, y: 900, title: 'C' })];

test.use({ apiOptions: canvas({ windows: ws }), viewport: { width: 1440, height: 900 } });

const arrangeAndRead = async (page: Page) => {
  // From the keyboard (Shift A): a pressed button's own hover transition isn't a canvas move.
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Shift+A');
  await frames(page, 1);
  return page.evaluate(() => {
    const stage = document.querySelector('[data-canvas-stage]')!;
    const anims = stage.getAnimations({ subtree: true }).length;
    const e = window.__eng();
    const z = e.camera.get();
    // Each frame's on-screen box against where the engine says it is.
    const off = e.windows().map((w) => {
      const s = e.screenRectOf(w)!;
      const b = document.querySelector(`[data-window-id="${w.id}"]`)!.getBoundingClientRect();
      const st = stage.getBoundingClientRect();
      return Math.max(Math.abs(b.x - st.x - s.x), Math.abs(b.y - st.y - s.y), Math.abs(b.width - w.rect.w * z.zoom));
    });
    return { anims, off: Math.max(...off), curves: [...stage.querySelectorAll('.cv-arranging')].map((el) => getComputedStyle(el).transitionTimingFunction) };
  });
};

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('getAnimations() on the stage is empty and an arrange lands in one frame', async ({ page }) => {
    await probes(page);
    await openWork(page, 3);
    // Even a sub-millisecond transition can hold the old geometry for a frame.
    const moving = await page.locator('[data-canvas-world], [data-window]').evaluateAll((els) =>
      els.filter((el) => {
        const css = getComputedStyle(el);
        return css.transitionProperty !== 'none' && css.transitionDuration !== '0s';
      }).map((el) => [el.className, getComputedStyle(el).transitionDuration]),
    );
    expect(moving).toEqual([]);
    const r = await arrangeAndRead(page);
    expect(r.anims).toBe(0);
    expect(r.off).toBeLessThan(1);
    expect(r.curves).toEqual([]);
  });
});

test('Calm cuts instantly too', async ({ page }) => {
  await probes(page);
  await openWork(page, 3);
  // Calm is B's mode, on <html>.
  await page.evaluate(() => document.documentElement.setAttribute('data-calm', 'on'));
  const r = await arrangeAndRead(page);
  expect(r.anims).toBe(0);
  expect(r.off).toBeLessThan(1);
});

test('with motion on, an arrange runs 240 ms on the one curve', async ({ page }) => {
  await probes(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openWork(page, 3);
  const r = await arrangeAndRead(page);
  expect(r.curves.length).toBeGreaterThan(0);
  // transform, width and height: each on the one curve.
  for (const c of r.curves) expect(c.split(/,\s*(?=cubic|ease|linear|step)/).map((x) => x.replace(/\s/g, ''))).toEqual(Array(3).fill('cubic-bezier(0.2,0.7,0.2,1)'));
  const durations = await page.locator('.cv-arranging').evaluateAll((els) => els.map((e) => getComputedStyle(e).transitionDuration));
  for (const d of durations) expect(d.split(',').map((x) => x.trim())).toEqual(['0.24s', '0.24s', '0.24s']);
});
