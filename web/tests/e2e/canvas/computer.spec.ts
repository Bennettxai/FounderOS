import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { mockComputer, withCompute } from '../mocks/compute';
import { content, openWork, win, windowOf } from './helpers';

/**
 * C-47 (C §3.9): the computer window is M06's desktop view, against the
 * MIOSA fake (mocks/compute.ts). Without MIOSA it keeps its frame and is
 * needs_setup (Not configured, Set up); with it, the viewer's owner link
 * loads in the window, re-minted before it runs out.
 */

const PC = mockComputer({ id: 'cmp-e2e-1', name: 'Render box', status: 'running' });
const COMPUTER = win('computer', { x: 20, y: 20, w: 960, h: 540, ref: { type: 'computer', id: PC.id }, title: 'Render box' });

test.describe('without MIOSA', () => {
  test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [COMPUTER] }, withCompute({ computers: [PC] }, { connections: 'not_set_up' })) });

  test('needs_setup: Not configured and a Set up link, no viewer', async ({ page, api }) => {
    await openWork(page);
    const c = content(windowOf(page, 'computer'));
    await expect(c).toContainText('Not configured');
    await expect(c.locator('[data-setup-slug="miosa"]')).toHaveAttribute('href', /\/connections[^#]*#miosa$/);
    await expect(c.locator('iframe')).toHaveCount(0);
    expect(api.calls.filter((x) => x.url.pathname.endsWith('/viewer'))).toHaveLength(0);
  });
});

test.describe('with MIOSA', () => {
  test.use({
    viewport: { width: 1600, height: 1000 },
    apiOptions: withCanvas({ windows: [COMPUTER] }, withCompute({ source: 'fake', computers: [PC], renewInMs: 2_000 }, { connectionsOptions: { states: { miosa: 'live' } } })),
  });

  test("M06's desktop view, its owner link re-minted before it runs out", async ({ page, api }) => {
    await openWork(page);
    const frame = content(windowOf(page, 'computer')).locator('iframe');
    await expect(frame).toHaveAttribute('src', new RegExp(`/fos-fake/miosa/desktop/${PC.id}\\?link=\\d+$`));
    const first = await frame.getAttribute('src');
    await expect(frame).toHaveAttribute('title', 'Render box desktop');
    await expect(page.frameLocator(`[data-window-id="${COMPUTER.id}"] iframe`).getByText(`Fake desktop ${PC.id}`)).toBeVisible();
    // renew_at is 2 s out (the client waits at least 1 s): a new link replaces the first.
    await expect.poll(() => frame.getAttribute('src'), { timeout: 10_000 }).not.toBe(first);
    expect(api.calls.filter((x) => x.url.pathname.endsWith(`/computers/${PC.id}/viewer`)).length).toBeGreaterThanOrEqual(2);
  });
});
