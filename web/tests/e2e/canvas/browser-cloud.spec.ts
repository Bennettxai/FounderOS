import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { content, openWork, win, windowOf } from './helpers';

/**
 * C-53 (C §3.10): the cloud browser against the MIOSA fake. Without MIOSA it
 * is needs_setup (Not configured, a Set up link to /connections#miosa). With
 * MIOSA set up it still says "Not available yet": neither M06's routes nor
 * the MIOSA client have a browser viewer (only a computer's /viewer and
 * stream token), so there is no live view to show and none is faked. The
 * gap is in BLOCKERS.md; when MIOSA serves one, this case turns into the
 * re-minted viewer, as computer.spec.ts has it.
 */

const CLOUD = win('browser_cloud', { x: 20, y: 20, w: 1024, h: 600, title: 'Cloud browser' });

test.describe('without MIOSA', () => {
  test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [CLOUD] }, { connections: 'not_set_up' }) });

  test('needs_setup: Not configured and a Set up link', async ({ page }) => {
    await openWork(page);
    const c = content(windowOf(page, 'browser_cloud'));
    await expect(c).toContainText('Not configured');
    await expect(c.locator('[data-setup-slug="miosa"]')).toHaveAttribute('href', /\/connections[^#]*#miosa$/);
    await expect(windowOf(page, 'browser_cloud').locator('[data-window-runtime]')).toHaveText('Cloud');
  });
});

test.describe('with MIOSA', () => {
  test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [CLOUD] }, { connectionsOptions: { states: { miosa: 'live' } } }) });

  test('no browser viewer on this server yet: Not available yet, and nothing live pretends', async ({ page, api }) => {
    await openWork(page);
    const c = content(windowOf(page, 'browser_cloud'));
    await expect(c).toContainText('Not available yet');
    await expect(c.locator('iframe, img, video, [data-setup-slug]')).toHaveCount(0);
    expect(api.calls.filter((x) => /viewer|stream-token|browser/.test(x.url.pathname) && !x.url.pathname.includes('/canvas/'))).toHaveLength(0);
  });
});
