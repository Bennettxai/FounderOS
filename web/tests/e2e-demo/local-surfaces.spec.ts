import { expect, test, type Page } from '@playwright/test';
import { CONTROL, WORKSPACE, open } from './helpers';

// W12-29 (W12 Q5): the BusinessOS desktop and Canopy aren't part of the demo
// workspace. Their sidebar launchers, their command palette entries and the
// Canopy card on Compute are absent there, and the server refuses them for
// it: Canopy's routes answer 404, the desktop isn't offered and local
// operator mode is off. The control run's real workspace is blank (it opens
// on the welcome steps, with no sidebar), so there it checks the server half:
// Canopy's routes answer the real workspace.

/** A same-origin API read as the page makes it, in the suite's workspace. */
async function read(page: Page, path: string) {
  return page.evaluate(
    async ({ path, ws }) => {
      const r = await fetch(path, { credentials: 'include', headers: { 'X-Workspace-ID': ws, Accept: 'application/json' } });
      let body: unknown = null;
      try {
        body = await r.json();
      } catch {
        /* not JSON */
      }
      return { status: r.status, body: body as Record<string, unknown> | null };
    },
    { path, ws: WORKSPACE },
  );
}

test('the desktop and Canopy are absent from the nav, the palette and Compute; their routes refuse the workspace', async ({ page }) => {
  await open(page, '/');
  if (CONTROL) {
    const canopy = await read(page, '/api/v1/fos/canopy/status');
    expect(canopy.status, 'canopy status in the real workspace').not.toBe(404);
    return;
  }
  const nav = page.locator('[data-slot="sidebar"]');
  await expect(nav.getByText('Home', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await expect(nav.getByText(/^(Desktop|Canopy)$/)).toHaveCount(0);

  // The command palette: no Open Desktop or Open Canopy.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await expect(page.getByRole('dialog').first(), 'the palette opened').toBeVisible();
  await page.keyboard.type('Open');
  await page.waitForTimeout(500);
  await expect(page.getByText(/^Open (Desktop|Canopy)/)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await open(page, '/compute');
  await expect(page.getByTestId('canopy-card')).toHaveCount(0);

  // The server: Canopy's routes are off for the workspace, the desktop isn't
  // offered, and local operator mode is off.
  expect((await read(page, '/api/v1/fos/canopy/status')).status, 'canopy status in the demo workspace').toBe(404);
  const desktop = await read(page, '/api/v1/fos/desktop/apps');
  expect(desktop.status).toBe(200);
  expect(desktop.body?.available, 'the desktop offered in demo').toBe(false);
  expect(desktop.body?.url ?? null).toBeNull();
  expect((await read(page, '/api/v1/fos/local/operator')).body?.operator, 'local operator mode in demo').toBe(false);
});
