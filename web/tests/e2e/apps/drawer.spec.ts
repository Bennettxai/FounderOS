import { NAV } from '../../../src/app/nav';
import { expect, test, waitForScreen } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { openDrawer } from './helpers';

// P-08 (spec/v3/workstreams/P-apps.md §3): the Apps drawer on Work, opened
// from the rail's Apps item (C §3.11, C-64, CR80): rows in 2.1's order plus
// Coming later, search, keyboard, Esc, and non-modal (the canvas takes a
// click while it is open); visible within 100 ms of the click at p95.

test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [] }) });

test.beforeEach(async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
});

test('rows in 2.1 order plus Coming later; search; Enter opens; Esc closes', async ({ page }) => {
  await openDrawer(page);
  const rows = page.locator('[data-testid="apps-drawer"] [data-app-row]');
  await expect(rows).toHaveCount(17);
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-app-row')));
  const sidebar = NAV.flatMap((s) => [...s.items.map((i) => (i.id === 'lab' ? 'contentlab' : i.id)), ...(s.launchers ?? []).map((l) => l.id)]);
  expect(ids).toEqual([...sidebar, 'whatsapp', 'user_module']);
  await expect(page.getByTestId('apps-search')).toBeFocused();
  await page.getByTestId('apps-search').fill('fun');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-app-row', 'funnel');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/funnel$/);
  await expect(page.getByTestId('apps-drawer')).toHaveCount(0);

  await page.goto('/work');
  await openDrawer(page);
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-testid="apps-drawer"] [data-app-row][data-active]')).toHaveAttribute('data-app-row', 'chat');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('apps-drawer')).toHaveCount(0);
});

test('non-modal: no scrim, and the canvas takes a click while the drawer is open', async ({ page }) => {
  await openDrawer(page);
  await expect(page.locator('.glass-scrim')).toHaveCount(0);
  const stage = await page.locator('[data-canvas-stage]').boundingBox();
  // A point on the canvas right of the drawer: the click reaches the stage (and closes the drawer).
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-canvas-stage]'), [stage!.x + stage!.width - 80, stage!.y + stage!.height / 2]);
  expect(hit).toBe(true);
  await page.mouse.click(stage!.x + stage!.width - 80, stage!.y + stage!.height / 2);
  await expect(page.getByTestId('apps-drawer')).toHaveCount(0);
});

test('the drawer is visible within 100 ms of the click at p95 over 20 opens', async ({ page }) => {
  await openDrawer(page);
  await page.keyboard.press('Escape');
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    await expect(page.getByTestId('apps-drawer')).toHaveCount(0);
    const t = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const btn = [...document.querySelectorAll<HTMLElement>('[data-slot="sidebar"] [data-slot="sidebar-menu-button"]')].find((b) => b.textContent?.trim() === 'Apps')!;
          const t0 = performance.now();
          btn.click();
          const tick = () => {
            const d = document.querySelector<HTMLElement>('[data-testid="apps-drawer"]');
            if (d && d.getBoundingClientRect().width > 0) resolve(performance.now() - t0);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    times.push(t);
    await page.keyboard.press('Escape');
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  expect(p95, `open times ${times.map((t) => t.toFixed(0)).join(', ')} ms`).toBeLessThanOrEqual(100);
});
