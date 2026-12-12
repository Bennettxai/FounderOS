import { expect, test, waitForScreen } from './fixtures';

// C-65: /work is always Work. P owns / and FOS_LANDING (CR42).
test('/work renders Work', async ({ page, api }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-work]')).toBeVisible();
  await expect(page.locator('[data-work-topbar]')).toBeVisible();
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
  await expect(page.locator('[data-conductor-frame]')).toBeVisible();
  // The member's default space, made once.
  expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/canvas/spaces/default').length).toBeGreaterThan(0);
  // First visit: the empty state.
  await expect(page.locator('[data-work-empty]')).toContainText('Talk to the conductor, or add a window');
});

// The top bar's share slot is work-topbar.spec.ts (C-63); Needs you is canvas/needs-you.spec.ts (C-67);
// the Add menu's notes window is canvas/notes.spec.ts (C-44); the empty state and Home widgets are
// work-empty.spec.ts (C-68); the rail (C-64, CR80) is work-rail.spec.ts.
