import { expect, test } from '../fixtures';
import { canvas, engineWindow, frames, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-17 (C §3.4): Arrange (the zoom pill, Shift A) is one op batch, so one
 * request and one undo step that restores every rect. Locked windows stay.
 */
const ws = [
  win({ kind: 'agent_chat', x: 2400, y: -300, title: 'Chat' }),
  win({ x: -800, y: 900, title: 'Notes' }),
  win({ kind: 'browser_embed', x: 300, y: 300, title: 'Web', props: {} }),
  win({ kind: 'table', x: 1200, y: 1200, title: 'Leads', locked: true }),
  win({ kind: 'canvas_board', x: -200, y: -500, title: 'Board' }),
];

test.use({ apiOptions: canvas({ windows: ws }), viewport: { width: 1440, height: 900 } });

test('one request; one undo restores every rect; locked stays put', async ({ page, api }) => {
  await probes(page);
  await openWork(page);
  const before = await page.evaluate(() => Object.fromEntries(window.__eng().windows().map((w) => [w.id, w.rect])));
  const n = opsRequests(api).length;
  await page.locator('[data-canvas-zoom-pill] [data-zoom="arrange"]').click();
  await expect.poll(() => opsRequests(api).length - n).toBe(1);
  await page.waitForTimeout(400);
  expect(opsRequests(api).length - n).toBe(1);
  const after = await page.evaluate(() => Object.fromEntries(window.__eng().windows().map((w) => [w.id, w.rect])));
  expect(after[ws[3]!.id]).toEqual(before[ws[3]!.id]);
  expect(Object.keys(after).filter((id) => JSON.stringify(after[id]) !== JSON.stringify(before[id])).length).toBe(4);
  // Purpose order, left to right: talk (Chat), build (Web), make (Board, Notes).
  const x = (i: number) => after[ws[i]!.id]!.x;
  expect(x(0)).toBeLessThan(x(2));
  expect(x(2)).toBeLessThan(Math.min(x(1), x(4)));
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await frames(page, 2);
  await expect.poll(() => page.evaluate(() => Object.fromEntries(window.__eng().windows().map((w) => [w.id, w.rect])))).toEqual(before);
  expect(opsRequests(api).length - n).toBe(2);
});

test('Shift A arranges too', async ({ page, api }) => {
  await probes(page);
  await openWork(page);
  const n = opsRequests(api).length;
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('Shift+A');
  await expect.poll(() => opsRequests(api).length - n).toBe(1);
  expect((await engineWindow(page, ws[1]!.id)).rect.x).not.toBe(-800);
});
