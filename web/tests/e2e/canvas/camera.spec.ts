import { expect, test } from '../fixtures';
import { camera, canvas, drag, frames, openWork, probes, quiet, stageBox, win, withEngine } from './canvas-helpers';

/**
 * C-10 (C §3.2): the camera. Plain wheel and two-finger scroll pan; Ctrl or
 * Cmd with the wheel, and pinch (a ctrlKey wheel), zoom about the pointer;
 * a background drag pans; a 2 s pan causes no React commit. C-18: Fit all,
 * 100% and zoom to selection, and Fit never puts a window under the
 * conductor bar.
 */
const A = win({ x: 0, y: 0, title: 'Alpha' });
const B = win({ x: 600, y: 300, title: 'Beta' });
const C = win({ x: 1500, y: 1400, w: 600, h: 500, title: 'Gamma' });

test.use({ apiOptions: canvas({ windows: [A, B, C] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 3);
});

test('wheel pans', async ({ page }) => {
  const s = await stageBox(page);
  const before = await camera(page);
  await page.mouse.move(s.x + 700, s.y + 200);
  await page.mouse.wheel(120, 300);
  await frames(page, 2);
  const after = await camera(page);
  expect(after.x).toBeCloseTo(before.x - 120, 3);
  expect(after.y).toBeCloseTo(before.y - 300, 3);
  expect(after.zoom).toBe(before.zoom);
});

test('Ctrl wheel and pinch zoom about the pointer', async ({ page }) => {
  const s = await stageBox(page);
  const p = { x: s.x + 900, y: s.y + 330 };
  const worldUnder = () => withEngine(page, (q) => window.__eng().camera.toWorld(q) as { x: number; y: number }, { x: p.x - s.x, y: p.y - s.y });
  const w0 = await worldUnder();
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await frames(page, 2);
  const c1 = await camera(page);
  expect(c1.zoom).toBeGreaterThan(1.5);
  const w1 = await worldUnder();
  expect(Math.hypot(w1.x - w0.x, w1.y - w0.y) * c1.zoom).toBeLessThan(0.01);
  // A pinch arrives as a ctrlKey wheel: dispatch one the way a trackpad does.
  await page.dispatchEvent('[data-canvas-stage]', 'wheel', { deltaY: 80, ctrlKey: true, clientX: p.x, clientY: p.y, bubbles: true, cancelable: true });
  await frames(page, 2);
  const c2 = await camera(page);
  expect(c2.zoom).toBeLessThan(c1.zoom);
  const w2 = await worldUnder();
  expect(Math.hypot(w2.x - w0.x, w2.y - w0.y) * c2.zoom).toBeLessThan(0.01);
  // The world is drawn where the camera says.
  const t = await page.locator('[data-canvas-world]').evaluate((el) => (el as HTMLElement).style.transform);
  const [tx, ty, tz] = /translate3d\(([-\d.e]+)px, ([-\d.e]+)px, 0px\) scale\(([-\d.e]+)\)/.exec(t)!.slice(1).map(Number);
  expect(tx).toBeCloseTo(c2.x, 2);
  expect(ty).toBeCloseTo(c2.y, 2);
  expect(tz).toBeCloseTo(c2.zoom, 3);
});

test('a background drag pans', async ({ page }) => {
  const s = await stageBox(page);
  const before = await camera(page);
  // Right of Beta, below the zoom pill: background.
  await drag(page, { x: s.x + 1100, y: s.y + 150 }, { x: s.x + 900, y: s.y + 250 });
  const after = await camera(page);
  expect(after.x).toBeCloseTo(before.x - 200, 3);
  expect(after.y).toBeCloseTo(before.y + 100, 3);
});

test('0 React commits during a 2 s pan; will-change only while moving', async ({ page }) => {
  await quiet(page);
  // The pan runs in the page, one wheel event a frame for 2 s, so the test's own round trips never pause it.
  const r = await page.evaluate(async () => {
    const stage = document.querySelector<HTMLElement>('[data-canvas-stage]')!;
    const world = document.querySelector<HTMLElement>('[data-canvas-world]')!;
    const b = stage.getBoundingClientRect();
    const g = window as unknown as { __fosCanvasCommits: number; __commits: number };
    const before = g.__fosCanvasCommits;
    const beforeAll = g.__commits;
    const seen = new Set<string>();
    let frames = 0;
    const t0 = performance.now();
    await new Promise<void>((done) => {
      const step = () => {
        if (frames > 0) seen.add(world.style.willChange);
        if (performance.now() - t0 >= 2000) return done();
        const i = frames++;
        stage.dispatchEvent(new WheelEvent('wheel', { deltaX: i % 60 < 30 ? 6 : -6, deltaY: i % 40 < 20 ? 4 : -4, clientX: b.x + b.width - 100, clientY: b.y + 160, bubbles: true, cancelable: true }));
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    return { commits: g.__fosCanvasCommits - before, pageCommits: g.__commits - beforeAll, frames, willChange: [...seen] };
  });
  expect(r.frames).toBeGreaterThan(60);
  expect(r.commits, 'React commits in the canvas during the pan (its Profiler)').toBe(0);
  // Recorded, not judged: the rest of the page (chrome, polling) may commit for its own reasons.
  test.info().annotations.push({ type: 'page commits during the pan', description: String(r.pageCommits) });
  expect(r.willChange).toEqual(['transform']);
  // 150 ms after the camera settles, will-change comes off so text re-rasterises crisp.
  await expect.poll(() => page.locator('[data-canvas-world]').evaluate((el) => (el as HTMLElement).style.willChange)).toBe('');
});

test('the zoom pill: +, - and the percentage', async ({ page }) => {
  const pill = page.locator('[data-canvas-zoom-pill]');
  await pill.locator('[data-zoom="in"]').click();
  await expect(pill.locator('[data-zoom-pct]')).toHaveText('125%');
  await pill.locator('[data-zoom="out"]').click();
  await pill.locator('[data-zoom="out"]').click();
  await expect(pill.locator('[data-zoom-pct]')).toHaveText('75%');
  await pill.locator('[data-zoom="100"]').click();
  await expect.poll(async () => (await camera(page)).zoom).toBe(1);
});

test('fit avoids the conductor bar', async ({ page }) => {
  await page.locator('[data-canvas-zoom-pill] [data-zoom="fit"]').click();
  await expect.poll(async () => (await camera(page)).zoom).toBeLessThan(1);
  await page.waitForTimeout(350);
  const stage = await stageBox(page);
  const bar = await page.locator('[data-conductor-frame]').boundingBox();
  expect(bar).not.toBeNull();
  const wins = await page.locator('[data-window]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })));
  expect(wins).toHaveLength(3);
  for (const w of wins) {
    // Inside the stage, above its 96 px safe area, and clear of the conductor bar itself.
    expect(w.y + w.h).toBeLessThanOrEqual(stage.y + stage.height - 96 + 1);
    expect(w.x).toBeGreaterThanOrEqual(stage.x - 1);
    expect(w.x + w.w).toBeLessThanOrEqual(stage.x + stage.width + 1);
    const b = bar!;
    expect(w.x < b.x + b.width && b.x < w.x + w.w && w.y < b.y + b.height && b.y < w.y + w.h, 'a window under the conductor bar').toBe(false);
  }
});

test('Shift 0 fits all, Shift 1 is 100%, Shift 2 zooms to the selection', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(async () => (await camera(page)).zoom).toBeLessThan(1);
  await page.keyboard.press('Shift+Digit1');
  await expect.poll(async () => (await camera(page)).zoom).toBe(1);
  await withEngine(page, (id) => window.__eng().select([id]), C.id);
  await page.keyboard.press('Shift+Digit2');
  await page.waitForTimeout(300);
  const stage = await stageBox(page);
  const b = await page.locator(`[data-window-id="${C.id}"]`).boundingBox();
  // Gamma alone fills the usable stage (at most 100%).
  expect(b!.y + b!.height).toBeLessThanOrEqual(stage.y + stage.height - 96 + 1);
  expect(b!.x + b!.width / 2).toBeCloseTo(stage.x + stage.width / 2, -1);
});
