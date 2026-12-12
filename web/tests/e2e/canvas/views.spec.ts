import { expect, test } from '../fixtures';
import { canvas, crossSiteFrames, domMoves, frameUrl, iframeLoads, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-60 (C §3.11): views are personal render modes, never ops; the plane
 * stays mounted, so no iframe reloads and no DOM node moves. Grid places
 * every window on the plane in an even grid in screen space, by per-window
 * transforms with the camera held at identity.
 */
// Both embeds on screen in Space (live, so a switch can't count as their first load); two notes far off screen.
const ws = [
  win({ x: 0, y: 0, w: 400, h: 300, title: 'A' }),
  win({ kind: 'browser_embed', x: 450, y: 0, w: 640, h: 480, title: 'Web 1', props: { url: frameUrl(1) } }),
  win({ x: 900, y: 1800, w: 800, h: 600, title: 'C' }),
  win({ kind: 'browser_embed', x: 0, y: 350, w: 400, h: 300, title: 'Web 2', props: { url: frameUrl(2) } }),
  win({ x: -1200, y: 600, w: 300, h: 500, title: 'E' }),
  win({ x: 100, y: 400, w: 300, h: 200, title: 'Hidden', state: 'minimized' }),
];

test.use({ apiOptions: canvas({ windows: ws }), viewport: { width: 1440, height: 900 }, bypassCSP: true });

test('grid', async ({ page, api }) => {
  await probes(page);
  await crossSiteFrames(page);
  await openWork(page, 5);
  // Both embeds live before the switch.
  await expect.poll(() => iframeLoads(page)).toBe(2);
  await page.evaluate(() => window.__eng().camera.set({ x: 37, y: -12, zoom: 0.8 }));
  await page.waitForTimeout(300);
  const loads = await iframeLoads(page);
  const moves = await domMoves(page);
  const ops = opsRequests(api).length;
  const cam = await page.evaluate(() => window.__eng().camera.get());

  await page.getByRole('radio', { name: 'Grid' }).or(page.getByRole('button', { name: 'Grid' })).first().click();
  await expect(page).toHaveURL(/view=grid/);
  const stage = page.locator('[data-canvas-stage]');
  await expect(stage).toHaveAttribute('data-layout', 'grid');
  await expect(page.locator('[data-canvas-world]')).toHaveAttribute('style', /translate3d\(0px, 0px, 0px\) scale\(1\)/);
  const sb = (await stage.boundingBox())!;
  const boxes = await page.locator('[data-window]:not([hidden])').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-window-id'), ...JSON.parse(JSON.stringify(e.getBoundingClientRect())) })));
  expect(boxes).toHaveLength(5);
  for (const b of boxes) {
    // Inside the stage, above the conductor bar's safe area.
    expect(b.x).toBeGreaterThanOrEqual(sb.x - 1);
    expect(b.y).toBeGreaterThanOrEqual(sb.y - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(sb.x + sb.width + 1);
    expect(b.y + b.height).toBeLessThanOrEqual(sb.y + sb.height - 96 + 1);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, `${a.id} and ${b.id} overlap`).toBe(false);
    }
  // An even grid: rows share a top line, in reading order (A, Web 2 in the first row... by y, then x).
  const tops = [...new Set(boxes.map((b) => Math.round(b.y / 4)))];
  expect(tops.length).toBeLessThan(boxes.length);
  // Personal and free: no op, no reload, no DOM move; the camera kept its value.
  expect(opsRequests(api).length).toBe(ops);
  expect(await iframeLoads(page)).toBe(loads);
  expect(await domMoves(page)).toBe(moves);
  expect(await page.evaluate(() => window.__eng().camera.get())).toEqual(cam);
  // The wheel moves nothing in Grid.
  await page.mouse.move(sb.x + sb.width - 40, sb.y + 300);
  await page.mouse.wheel(0, 400);
  expect(await page.evaluate(() => window.__eng().camera.get())).toEqual(cam);

  // Back to Space: every frame where the camera puts it.
  await page.getByRole('radio', { name: 'Space' }).or(page.getByRole('button', { name: /^Space/ })).first().click();
  await expect(stage).not.toHaveAttribute('data-layout', 'grid');
  const off = await page.evaluate(() => {
    const e = window.__eng();
    const st = document.querySelector('[data-canvas-stage]')!.getBoundingClientRect();
    return Math.max(
      ...e.windows().filter((w) => w.state === 'normal').map((w) => {
        const s = e.screenRectOf(w)!;
        const b = document.querySelector(`[data-window-id="${w.id}"]`)!.getBoundingClientRect();
        return Math.max(Math.abs(b.x - st.x - s.x), Math.abs(b.y - st.y - s.y), Math.abs(b.width - s.w), Math.abs(b.height - s.h));
      }),
    );
  });
  expect(off).toBeLessThan(1);
  expect(opsRequests(api).length).toBe(ops);
  expect(await iframeLoads(page)).toBe(loads);
  expect(await domMoves(page)).toBe(moves);
});
