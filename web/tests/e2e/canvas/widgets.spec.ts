import { expect, test } from '../fixtures';
import type { MockApiOptions } from '../mock-api';
import { withCanvas } from '../mocks/canvas';
import { layoutStates as homeStates } from '../mocks/home';
import { HOME_WIDGETS } from '../../../src/modules/apps/widgets/map';
import { addMenu, content, openWork, win } from './helpers';

/**
 * C-43 (C §3.9): the widget window. C draws the frame; the body is what P
 * registered for props.widget (P's 12 Home widgets, CR42) or C's own Space
 * activity. Each Home widget renders from its 2.1 mock, and keeps its layout
 * (a body of its own, never "Not available yet") when nothing is set up. The
 * catalog itself is TestWidgetCatalog.
 */

const WIDGETS = HOME_WIDGETS.map((w, i) => win('widget', { x: (i % 4) * 500, y: Math.floor(i / 4) * 380, w: 480, h: 360, title: w.title, ref: { type: 'widget', id: w.key }, props: { widget: w.key } }));
const ACTIVITY = win('widget', { x: 2000, y: 0, w: 360, h: 320, title: 'Space activity', ref: { type: 'widget', id: 'canvas.activity' }, props: { widget: 'canvas.activity' } });
const opts = (base: MockApiOptions) => withCanvas({ windows: [...WIDGETS, ACTIVITY] }, base);

for (const [mode, base] of [
  ['ready', homeStates.ready!.api],
  ['not set up', homeStates.not_set_up!.api],
] as const) {
  test.describe(mode, () => {
    test.use({ viewport: { width: 2440, height: 1400 }, apiOptions: opts(base as MockApiOptions) });

    test(`each Home widget renders its body (${mode})`, async ({ page }) => {
      await openWork(page);
      for (const w of HOME_WIDGETS) {
        const frame = page.locator(`[data-window][data-kind="widget"][aria-label="${w.title}"]`);
        await expect(frame, w.key).toHaveAttribute('data-level', 'hot');
        const body = content(frame);
        await expect(body, w.key).not.toContainText('Not available yet');
        await expect.poll(async () => (await body.innerText()).trim().length, w.key).toBeGreaterThan(0);
        const b = (await body.boundingBox())!;
        expect(b.width, w.key).toBeGreaterThanOrEqual(48);
        expect(b.height, w.key).toBeGreaterThanOrEqual(48);
      }
      await expect(content(page.locator('[data-window][aria-label="Space activity"]'))).toContainText(/No changes yet|A member/);
    });
  });
}

test('the Add menu lists the catalog: Space activity opens as a widget window', async ({ page }) => {
  await openWork(page);
  const menu = await addMenu(page, 'Widgets');
  await menu.locator('[data-add-widget="canvas.activity"]').click();
  const w = page.locator('[data-window][data-kind="widget"]');
  await expect(w).toHaveCount(1);
  await expect(w).toHaveAttribute('aria-label', 'Space activity');
  await expect(content(w)).toContainText('A member opened a window');
});
