import { expect, test } from '../fixtures';
import { activate, addMenu, content, openWork, windowOf } from './helpers';

/**
 * C-46 (C §3.9): the board window. Pen strokes, sticky notes and text, each
 * item saved on its own (last writer wins), the count against the 2,000
 * cap in view; a reload shows the same board. The caps themselves are
 * TestBoardItemCap and TestBoardStrokePoints.
 */

// Room for the board's default 800 x 600 under the top bar and above the conductor bar.
test.use({ viewport: { width: 1600, height: 1000 } });

const itemCalls = (api: { calls: { method: string; url: URL; body: unknown }[] }) => api.calls.filter((c) => /\/canvas\/boards\/[^/]+\/items/.test(c.url.pathname) && c.method !== 'GET');

test('a stroke, a sticky note and text, kept through a reload', async ({ page, api }) => {
  await openWork(page);
  const menu = await addMenu(page, 'Widgets');
  await menu.locator('[data-add-kind="canvas_board"]').click();
  const board = windowOf(page, 'canvas_board');
  await expect(board).toHaveCount(1);
  await expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/canvas/boards'))).toHaveLength(1);
  await activate(board);
  const surface = content(board).locator('.cv-board-surface');
  await expect(content(board).getByRole('toolbar', { name: 'Board tools' })).toContainText('0 of 2,000 items');

  // Pen (the default tool): one stroke, one item.
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 40 + i * 12, box.y + 40 + i * 6);
  await page.mouse.up();
  await expect.poll(() => itemCalls(api).length).toBe(1);
  const stroke = itemCalls(api)[0]!.body as { kind: string; data: { points: number[][] } };
  expect(stroke.kind).toBe('stroke');
  expect(stroke.data.points.length).toBeGreaterThan(2);
  expect(stroke.data.points.length).toBeLessThanOrEqual(2000);

  // A sticky note, then its text on blur (PUT: last writer wins).
  await content(board).getByRole('button', { name: 'Sticky note' }).click();
  await surface.click({ position: { x: 200, y: 120 } });
  const sticky = content(board).getByRole('textbox', { name: 'Sticky note' });
  await expect(sticky).toBeVisible();
  await sticky.fill('Ship the canvas');
  await content(board).getByRole('button', { name: 'Text' }).focus();
  await expect.poll(() => itemCalls(api).filter((c) => c.method === 'PUT').length).toBe(1);

  // Text.
  await content(board).getByRole('button', { name: 'Text' }).click();
  await surface.click({ position: { x: 320, y: 260 } });
  await expect(content(board).getByRole('textbox', { name: 'Text' })).toHaveValue('Text');
  await expect(content(board).getByRole('toolbar', { name: 'Board tools' })).toContainText('3 of 2,000 items');

  await page.reload();
  const again = windowOf(page, 'canvas_board');
  await expect(content(again).getByRole('textbox', { name: 'Sticky note' })).toHaveValue('Ship the canvas');
  await expect(content(again).locator('.cv-board-ink path')).toHaveCount(1);
});
