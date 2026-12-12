import { expect, test } from '../fixtures';
import { canvas, commits, engineWindow, frames, openWork, opsRequests, probes, quiet, titleBar, win } from './canvas-helpers';

/**
 * C-13 (C §3.2): drag writes straight to the DOM inside rAF, with no React
 * commit during the drag, and the gesture becomes exactly one ops request
 * at pointer-up, holding the move and the bring-to-front z.
 */
const A = win({ x: 100, y: 100, title: 'A' });
const B = win({ x: 700, y: 100, title: 'B' });

test.use({ apiOptions: canvas({ windows: [A, B] }), viewport: { width: 1440, height: 900 } });

test('0 React commits during a drag; exactly 1 ops request after pointer-up', async ({ page, api }) => {
  await probes(page);
  await openWork(page, 2);
  const start = await titleBar(page, A.id);
  const before = opsRequests(api).length;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // The press focuses the window (a React update); the drag starts after it.
  await page.mouse.move(start.x + 10, start.y + 4);
  await quiet(page, 300);
  const c0 = await commits(page);
  for (let i = 1; i <= 40; i++) {
    await page.mouse.move(start.x + 10 + i * 7, start.y + 4 + i * 3);
    await frames(page, 1);
    if (i === 20) {
      // In flight: the DOM moved, the engine has not.
      const t = await page.locator(`[data-window-id="${A.id}"]`).evaluate((el) => (el as HTMLElement).style.transform);
      expect(t).not.toBe('translate3d(100px, 100px, 0px)');
      expect((await engineWindow(page, A.id)).rect).toMatchObject({ x: 100, y: 100 });
    }
  }
  const during = (await commits(page)) - c0;
  expect(opsRequests(api).length - before, 'nothing saved before pointer-up').toBe(0);
  await page.mouse.up();
  expect(during, 'React commits during the drag').toBe(0);
  await expect.poll(() => opsRequests(api).length - before).toBe(1);
  await page.waitForTimeout(300);
  expect(opsRequests(api).length - before).toBe(1);
  const body = opsRequests(api).at(-1)!.body as { ops: Array<{ k: string; id: string; p: Record<string, unknown> }> };
  const mine = body.ops.filter((o) => o.id === A.id);
  expect(mine.some((o) => o.p.rect)).toBe(true);
  // A was below B: the same batch brought it to front.
  expect(mine.some((o) => typeof o.p.z === 'string')).toBe(true);
  const r = (await engineWindow(page, A.id)).rect;
  expect(r.x).toBeGreaterThan(300);
});
