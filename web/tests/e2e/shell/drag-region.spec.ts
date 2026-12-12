import { expect, test } from '../fixtures';
import { buildBlueprint } from '../blueprint-data';
import { withBlueprint } from '../mocks/blueprint';
import { INTERACTIVE, asMacShell } from './shell-helpers';

/**
 * W02-07: in the Mac shell the top bar and the sidebar header drag the
 * window, and every control inside them stays clickable. The real drag is
 * checked on the Mac (W03-31 M-04); here, the computed app-region.
 */

const region = (sel: string) => `getComputedStyle(document.querySelector('${sel}')).getPropertyValue('-webkit-app-region')`;

test('the top bar and the sidebar header drag; every control inside them is no-drag', async ({ page }) => {
  await asMacShell(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-shell', 'desktop-darwin');
  await expect(page.locator('[data-slot="app-topbar"]')).toBeVisible();
  expect(await page.evaluate(region('[data-slot="app-topbar"]'))).toBe('drag');
  expect(await page.evaluate(region('[data-slot="sidebar-inner"] > [data-slot="sidebar-header"]'))).toBe('drag');
  // The header's top 44 px is the strip under the traffic lights.
  const header = (await page.locator('[data-slot="sidebar-inner"] > [data-slot="sidebar-header"]').boundingBox())!;
  expect(header.y).toBe(0);
  expect(header.height).toBeGreaterThanOrEqual(44);

  const controls = await page.evaluate((interactive) => {
    const out: { name: string; region: string }[] = [];
    for (const root of document.querySelectorAll('[data-slot="app-topbar"], [data-slot="sidebar-inner"] > [data-slot="sidebar-header"]')) {
      for (const el of root.querySelectorAll(interactive)) {
        out.push({
          name: `${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 24) ?? ''}`,
          region: getComputedStyle(el).getPropertyValue('-webkit-app-region'),
        });
      }
    }
    return out;
  }, INTERACTIVE);
  expect(controls.length).toBeGreaterThanOrEqual(4);
  expect(controls.filter((c) => c.region !== 'no-drag')).toEqual([]);
  test.info().annotations.push({ type: 'controls', description: `${controls.length} interactive elements, all no-drag` });
});

test('in a browser (no data-shell) nothing drags', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-slot="app-topbar"]')).toBeVisible();
  expect(await page.locator('html').getAttribute('data-shell')).toBeNull();
  const dragging = await page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') === 'drag').length);
  expect(dragging).toBe(0);
});

test.describe('a full-bleed canvas below the top bar', () => {
  test.use({ apiOptions: withBlueprint({ graph: buildBlueprint() }) });

  test('on /blueprint, the point 10 px below the top bar is the canvas, and it does not drag', async ({ page }) => {
    await asMacShell(page);
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-svg')).toBeVisible();
    const bar = (await page.locator('[data-slot="app-topbar"]').boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x, y)!;
        let dragging = false;
        for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).getPropertyValue('-webkit-app-region') === 'drag') dragging = true;
        return { inCanvas: !!el.closest('[data-testid="bp-page"]'), dragging };
      },
      [bar.x + bar.width / 2, bar.y + bar.height + 10],
    );
    expect(hit).toEqual({ inCanvas: true, dragging: false });
  });
});
