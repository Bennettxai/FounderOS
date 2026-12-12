import { expect, test, type Page } from '@playwright/test';
import { expectGpu, instrument, openSpike, requireChrome, stats, statsReset, waitMs } from './gl-helpers';

/**
 * W06-04, W06-06 and the perf-gl half of W06-08, on the spike (brain-530):
 * - at idle, at most 5 draw calls and 8 uniform writes a frame;
 * - at deviceScaleFactor 3 the backing store is at most 2x the CSS size;
 * - a resize draws in the same frame (the ResizeObserver callback draws
 *   before the frame paints), so there is never a blank frame;
 * - hit testing never reads pixels back;
 * - WEBGL_lose_context swaps to the 2D renderer within a frame and the
 *   focused department stays focused.
 */
test.use({ trace: 'off' });
test.beforeAll(() => requireChrome());

const STAGE = '[data-testid="kg-stage"]';

async function spyReadPixels(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __readPixels: number };
    w.__readPixels = 0;
    for (const C of [WebGL2RenderingContext, WebGLRenderingContext]) {
      const orig = C.prototype.readPixels;
      C.prototype.readPixels = function (this: unknown, ...args: unknown[]) {
        w.__readPixels++;
        return (orig as (...a: unknown[]) => void).apply(this, args);
      } as typeof orig;
    }
  });
}

test('idle frames: at most 5 draw calls and 8 uniform writes each', async ({ page }) => {
  await expectGpu(page);
  await instrument(page);
  await openSpike(page, 'brain-530');
  await statsReset(page);
  const f0 = (await stats(page)).frames;
  await waitMs(page, 1000);
  const s = await stats(page);
  expect(s.renderer).toBe('webgl2');
  expect(s.frames - f0, 'idle drift keeps drawing').toBeGreaterThan(30);
  expect(s.drawCallsMax).toBeGreaterThan(0);
  expect(s.drawCallsMax).toBeLessThanOrEqual(5);
  expect(s.uniformWritesMax).toBeLessThanOrEqual(8);
  expect(await page.locator(STAGE).getAttribute('data-renderer')).toBe('webgl2');
});

test.describe('at deviceScaleFactor 3', () => {
  test.use({ deviceScaleFactor: 3 });
  test('the backing store is at most twice the canvas CSS size', async ({ page }) => {
    await instrument(page);
    await openSpike(page, 'brain-530');
    const box = await page.locator('[data-kg-canvas]').evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, dpr: devicePixelRatio }));
    expect(box.dpr).toBe(3);
    expect(box.w).toBeLessThanOrEqual(2 * box.cw);
    expect(box.h).toBeLessThanOrEqual(2 * box.ch);
    expect(box.w).toBe(2 * box.cw);
  });
});

test('a resize draws in the same frame: 20 steps, each drawn before the next frame', async ({ page }) => {
  await instrument(page);
  await openSpike(page, 'brain-530');
  const steps = await page.evaluate(async () => {
    const stage = document.querySelector<HTMLElement>('[data-testid="kg-stage"]')!;
    const out: { h: number; drewBeforeNextFrame: boolean; backingH: number; inCallback: boolean }[] = [];
    for (let k = 1; k <= 20; k++) {
      const h = 900 - k * 10;
      out.push(
        await new Promise((resolve) =>
          requestAnimationFrame(() => {
            const before = window.__kgStats!.resize.count;
            stage.style.height = `${h}px`;
            requestAnimationFrame(() => {
              const r = window.__kgStats!.resize;
              resolve({ h, drewBeforeNextFrame: r.count > before && r.css[1] === h, backingH: r.backing[1], inCallback: r.drewInCallback });
            });
          }),
        ),
      );
    }
    return out;
  });
  for (const s of steps) {
    expect(s.drewBeforeNextFrame, `step to ${s.h}px`).toBe(true);
    expect(s.inCallback).toBe(true);
    expect(s.backingH).toBe(s.h * 2);
  }
});

test('hit testing never reads pixels back (hover sweep, focus, the core)', async ({ page }) => {
  await spyReadPixels(page);
  await instrument(page);
  await openSpike(page, 'brain-530');
  const ids = (await page.evaluate(() => window.__kgSpike!.ids('agent'))).slice(0, 20);
  for (const id of ids) {
    const p = (await page.evaluate((i) => window.__kgSpike!.nodeAt(i), id))!;
    await page.mouse.move(p.x, p.y);
    await waitMs(page, 60);
  }
  await page.evaluate(() => window.__kgSpike!.focus(2));
  await waitMs(page, 300);
  await page.evaluate(() => window.__kgSpike!.openCore());
  await waitMs(page, 300);
  expect(await page.evaluate(() => (window as unknown as { __readPixels: number }).__readPixels)).toBe(0);
});

test('losing the WebGL context swaps to 2D within one frame and keeps the focus', async ({ page }) => {
  await instrument(page);
  await openSpike(page, 'brain-530');
  await page.evaluate(() => window.__kgSpike!.focus(3));
  await waitMs(page, 900);
  const r = await page.evaluate(
    () =>
      new Promise<{ frames: number; renderer: string; attr: string | null; focused: number; mode: string; lost: boolean }>((resolve) => {
        const lost = window.__kgSpike!.loseContext();
        let frames = 0;
        const check = () => {
          const attr = document.querySelector('[data-testid="kg-stage"]')!.getAttribute('data-renderer');
          if (attr === '2d' || frames > 5) {
            resolve({ frames, renderer: window.__kgSpike!.renderer(), attr, focused: window.__kgSpike!.focused(), mode: window.__kgSpike!.mode(), lost });
            return;
          }
          frames++;
          requestAnimationFrame(check);
        };
        check();
      }),
  );
  expect(r.lost).toBe(true);
  expect(r.attr).toBe('2d');
  expect(r.frames).toBeLessThanOrEqual(1);
  expect(r.renderer).toBe('2d');
  expect(r.mode).toBe('focus');
  expect(r.focused).toBe(3);
  // The 2D renderer drew the focused scene.
  const before = (await stats(page)).frames;
  await page.evaluate(() => window.__kgSpike!.step(1));
  await waitMs(page, 300);
  expect((await stats(page)).frames).toBeGreaterThan(before);
  expect(await page.evaluate(() => window.__kgSpike!.focused())).toBe(4);
});

test('?kgRenderer=2d forces the Canvas 2D renderer (test builds)', async ({ page }) => {
  await instrument(page);
  await openSpike(page, 'brain-530', '&kgRenderer=2d');
  await expect(page.locator(STAGE)).toHaveAttribute('data-renderer', '2d');
  expect((await stats(page)).renderer).toBe('2d');
});
