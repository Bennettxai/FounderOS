import { expect, test } from '../fixtures';
import { canvas, drag, engineWindow, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-20 (C §3.5): Cmd G groups the selection behind a labelled outline;
 * dragging the label moves every member in one batch; Cmd Shift G ungroups.
 */
const A = win({ x: 80, y: 120, w: 300, h: 200, title: 'A' });
const B = win({ x: 420, y: 160, w: 300, h: 200, title: 'B' });
const C = win({ x: 900, y: 120, w: 300, h: 200, title: 'Outside' });

test.use({ apiOptions: canvas({ windows: [A, B, C] }), viewport: { width: 1440, height: 900 } });

test('group, outline and label, move as one batch, ungroup', async ({ page, api }) => {
  await probes(page);
  await openWork(page, 3);
  await page.evaluate(([a, b]) => window.__eng().select([a!, b!]), [A.id, B.id]);
  await page.locator('[data-canvas-stage]').focus();
  const n0 = opsRequests(api).length;
  await page.keyboard.press('ControlOrMeta+g');
  await expect.poll(() => opsRequests(api).length - n0).toBe(1);
  const gid = (await engineWindow(page, A.id)).group_id as string;
  expect(gid).toBeTruthy();
  expect((await engineWindow(page, B.id)).group_id).toBe(gid);
  expect((await engineWindow(page, C.id)).group_id).toBeNull();
  const outline = page.locator(`[data-group-id="${gid}"]`);
  await expect(outline).toBeVisible();
  const label = page.locator(`[data-group-label="${gid}"]`);
  await expect(label).toHaveText('Group');
  // The outline holds both members.
  const o = (await outline.boundingBox())!;
  for (const id of [A.id, B.id]) {
    const b = (await page.locator(`[data-window-id="${id}"]`).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(o.x);
    expect(b.y + b.height).toBeLessThanOrEqual(o.y + o.height);
  }
  // Drag the label: both members move, in one request.
  const n1 = opsRequests(api).length;
  const l = (await label.boundingBox())!;
  await drag(page, { x: l.x + l.width / 2, y: l.y + l.height / 2 }, { x: l.x + l.width / 2 + 60, y: l.y + l.height / 2 + 80 }, 10, { modifiers: ['ControlOrMeta'] });
  await expect.poll(() => opsRequests(api).length - n1).toBe(1);
  expect((await engineWindow(page, A.id)).rect).toMatchObject({ x: 140, y: 200 });
  expect((await engineWindow(page, B.id)).rect).toMatchObject({ x: 480, y: 240 });
  expect((await engineWindow(page, C.id)).rect).toMatchObject({ x: 900, y: 120 });
  // Ungroup.
  await page.evaluate((a) => window.__eng().select([a]), A.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await expect(outline).toHaveCount(0);
  expect((await engineWindow(page, A.id)).group_id).toBeNull();
  expect((await engineWindow(page, B.id)).group_id).toBeNull();
});
