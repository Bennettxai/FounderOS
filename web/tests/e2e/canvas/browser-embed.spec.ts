import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { API_URL, addMenu, content, openWork, win, windowOf } from './helpers';

/**
 * C-51 (C §3.10, tier 1): a web page in an embedded window. The iframe runs
 * in exactly `allow-scripts allow-forms allow-popups` (never
 * allow-same-origin), with allow="", no referrer and credentialless; only
 * http and https load (javascript: and data: are refused, in the address
 * bar and in a stored window); a page the embed check says can't be framed
 * shows the fallback instead of a broken frame.
 *
 * The app's CSP frames only 'self', the API and FOS_CSP_FRAME_SRC's origins
 * (W01-SEC-05c), so an embedded site loads only where the deployment lists
 * it: with the default policy every third-party embed is refused by the
 * browser (BLOCKERS.md, C-51). The fixture pages here are served from the
 * API origin, which the policy allows.
 */

// Served from the API origin, which the app's frame-src already allows (see above).
const PAGE = `${API_URL}/e2e-embed/open`;
// Another origin: the embed check is per origin. It answers no, so nothing is framed.
const BLOCKED = 'https://blocked.example.test/';
const WINDOWS = [
  win('browser_embed', { x: 20, y: 20, w: 640, h: 420, props: { url: PAGE }, title: 'Open site' }),
  win('browser_embed', { x: 680, y: 20, w: 640, h: 420, props: { url: BLOCKED }, title: 'Blocked site' }),
  win('browser_embed', { x: 20, y: 460, w: 640, h: 300, props: { url: 'javascript:alert(1)' }, title: 'Script' }),
];

test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: WINDOWS }) });

test.beforeEach(async ({ page }) => {
  await page.route(`${API_URL}/e2e-embed/**`, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Fixture</title><p>Embedded fixture page</p>' }));
  // The embed check (C-50) says the blocked origin refuses framing.
  await page.route(`${API_URL}/api/v1/fos/canvas/embed-check**`, (r) => {
    const url = new URL(r.request().url()).searchParams.get('url') ?? '';
    // The embed check runs on the Go server; here it says the blocked page refuses framing.
    const body = url.startsWith(BLOCKED) ? { embeddable: 'no', reason: 'x-frame-options' } : { embeddable: 'yes' };
    return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': r.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  });
});

const byTitle = (page: Page, title: string) => page.locator(`[data-window][aria-label="${title}"]`);

test('the attribute string is exact', async ({ page }) => {
  await openWork(page);
  const frame = content(byTitle(page, 'Open site')).locator('iframe[data-embed]');
  await expect(frame).toHaveAttribute('src', PAGE);
  expect(await frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-popups');
  expect(await frame.getAttribute('allow')).toBe('');
  expect(await frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(await frame.getAttribute('credentialless')).toBe('');
  await expect(page.frameLocator(`[data-window][aria-label="Open site"] iframe`).getByText('Embedded fixture page')).toBeVisible();
});

test('javascript: and data: are refused', async ({ page }) => {
  await openWork(page);
  // A stored window with a script URL loads nothing.
  const script = content(byTitle(page, 'Script'));
  await expect(script).toContainText('Only http and https pages can be shown.');
  await expect(script.locator('iframe')).toHaveCount(0);
  // The Add menu's address bar won't open either.
  const menu = await addMenu(page, 'Browser');
  const address = menu.getByRole('textbox', { name: 'Web address' });
  const open = menu.getByRole('button', { name: 'Open' });
  for (const bad of ['javascript:alert(1)', 'data:text/html,<p>hi</p>', 'file:///etc/passwd']) {
    await address.fill(bad);
    await expect(open, bad).toBeDisabled();
  }
  await address.fill('example.test');
  await expect(open).toBeEnabled();
});

test('a frame-blocked page shows the fallback', async ({ page }) => {
  await openWork(page);
  const blocked = content(byTitle(page, 'Blocked site'));
  await expect(blocked).toContainText("This site can't be shown in an embedded window");
  await expect(blocked.locator('iframe')).toHaveCount(0);
  await expect(windowOf(page, 'browser_embed')).toHaveCount(3);
});
