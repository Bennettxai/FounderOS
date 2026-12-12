import { expect, test, type Page } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { withCanvas } from '../mocks/canvas';

/**
 * C-63 (C §3.1, §3.11): Work's layout on the production build, at 1440 x 900
 * and 1280 x 800 (the layout project: dark, reduced motion). The rail on the
 * left; Work's top bar 48 px, its controls in one row inside it, left to
 * right, nothing clipped; the stage fills the rest of the column; the
 * conductor bar clamp(480px, 50vw, 760px) wide, centred over the stage at its
 * foot, with the Needs you pill to its left and Add window to its right; no
 * sideways scroll. Not a W16 parity record: GladOS has no Work page.
 */

const box = async (page: Page, sel: string) => {
  const b = await page.locator(sel).first().boundingBox();
  expect(b, sel).not.toBeNull();
  return b!;
};

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
]) {
  test(`work at ${size.width} x ${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockApi(page, { welcomeChecked: true, ...withCanvas({ windows: [] }) });
    await page.addInitScript((id) => {
      localStorage.setItem('fos-workspace-id', id);
      localStorage.setItem('fos-sidebar', '1');
    }, E2E_WORKSPACE_ID);
    await page.goto('/work');
    await expect(page.locator('[data-canvas-stage]')).toBeVisible({ timeout: 20_000 });

    const rail = await box(page, '[data-slot="sidebar"]:not([data-mobile]) > nav');
    const bar = await box(page, '[data-work-topbar]');
    const stage = await box(page, '[data-canvas-stage]');
    expect(rail.x).toBe(0);
    expect(bar.x).toBeGreaterThanOrEqual(rail.x + rail.width - 1);
    expect(bar.height).toBe(48);
    // Controls in one row inside the bar, in order, none clipped.
    const parts = await page.locator('[data-work-topbar]').evaluate((el) =>
      ['[data-space-menu]', '[data-views]', '[data-work-topbar] > [data-mode]', '[data-layouts-menu]'].map((s) => {
        const r = (el.querySelector(s.replace('[data-work-topbar] > ', ':scope > ')) as HTMLElement | null)?.getBoundingClientRect();
        return r ? { x: r.x, top: r.top, bottom: r.bottom, right: r.right } : null;
      }),
    );
    for (const p of parts) {
      expect(p).not.toBeNull();
      expect(p!.top).toBeGreaterThanOrEqual(bar.y - 0.5);
      expect(p!.bottom).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
      expect(p!.right).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
    }
    expect(parts.map((p) => p!.x)).toEqual([...parts.map((p) => p!.x)].sort((a, b) => a - b));
    // The stage fills the column under the bar, to the foot of the viewport.
    expect(Math.abs(stage.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);
    expect(Math.abs(stage.x - bar.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(stage.width - bar.width)).toBeLessThanOrEqual(1);
    expect(stage.y + stage.height).toBeLessThanOrEqual(size.height + 0.5);
    expect(size.height - (stage.y + stage.height)).toBeLessThanOrEqual(16);
    // The conductor bar.
    const cb = await box(page, '[data-conductor-bar]');
    expect(Math.abs(cb.width - Math.min(760, Math.max(480, size.width / 2)))).toBeLessThanOrEqual(1);
    const frame = await box(page, '[data-conductor-frame]');
    expect(Math.abs(frame.x + frame.width / 2 - (stage.x + stage.width / 2))).toBeLessThanOrEqual(2);
    expect(stage.y + stage.height - (cb.y + cb.height)).toBeLessThanOrEqual(32);
    const pill = await box(page, '[data-needs-you]');
    const add = await box(page, '[data-conductor-frame] [data-add-window]');
    expect(pill.x + pill.width).toBeLessThanOrEqual(cb.x + 0.5);
    expect(add.x).toBeGreaterThanOrEqual(cb.x + cb.width - 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}
