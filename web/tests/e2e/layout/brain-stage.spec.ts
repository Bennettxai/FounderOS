import { expect, test, type Page } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { BRAIN_530, withBrain } from '../mocks/brain';
import { RING_R, brainRadial } from '../../../src/graph/layout/brain-radial';

/**
 * W06-24 (the stage, parity screen `brain`) and W06-36 (the phone hook), on
 * the layout project's production build. The generated brain.spec.ts checks
 * the record's regions; this file checks what the record can't say:
 * - the stage is the page's first region, spans the full width of the main
 *   region with nothing to its left or right, and is clamp(560, 100dvh - top
 *   bar, 1040) tall, at 1440 x 900 and 1280 x 800;
 * - at rest only the canvas, the core orb, the department labels (and the
 *   seats' monograms), the ask pill and the OE chip sit over it: a 9 x 9 grid
 *   of elementsFromPoint, and every visible element inside the stage;
 * - below 600 px the stage is full width, the graph a circle within 0.94 w,
 *   the canopy file band hidden, labels 11 px without sub-lines, and tapping
 *   a seat focuses it.
 */
const TOP_BAR = 56;

async function open(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await mockApi(page, { welcomeChecked: true, ...withBrain({}, { connections: 'live' }) });
  await page.addInitScript((id) => {
    localStorage.setItem('fos-workspace-id', id);
    localStorage.setItem('fos-sidebar', '1');
  }, E2E_WORKSPACE_ID);
  await page.goto('/brain');
  await expect(page.getByTestId('brain-ask-pill')).toHaveAttribute('data-typing', /true|false/, { timeout: 15_000 });
  await expect(page.locator('[data-kg-seat]').first()).toHaveCSS('opacity', /^(0\.9|1)/, { timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
}

for (const vp of [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${vp.width} x ${vp.height}`, () => {
    test('the stage is the first region, full width of the main region, nothing beside it, clamp(560, 100dvh - top bar, 1040) tall', async ({ page }) => {
      await open(page, vp);
      const r = await page.evaluate(() => {
        const stage = document.querySelector('[data-layout="brain.graph"]')!;
        const main = document.querySelector('main')!;
        const page = document.querySelector('[data-module="brain"]')!;
        const b = stage.getBoundingClientRect();
        const m = main.getBoundingClientRect();
        // Every visible element outside the stage whose box shares a band of rows with it.
        const beside = [...document.querySelectorAll<HTMLElement>('main *')]
          .filter((el) => !stage.contains(el) && !el.contains(stage) && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          // On screen only: the screen-reader table sits far off to the left by design.
          .filter(({ r }) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && r.bottom > b.top + 1 && r.top < b.bottom - 1 && (r.right <= b.left + 1 || r.left >= b.right - 1))
          .map(({ el }) => el.outerHTML.slice(0, 80));
        // The first region: no visible box in the page above the stage.
        const above = [...page.querySelectorAll<HTMLElement>('*')]
          .filter((el) => !stage.contains(el) && !el.contains(stage) && el.getClientRects().length && !el.closest('.sr-only'))
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 1 && r.height > 1 && r.right > 0 && r.left < innerWidth && r.bottom <= b.top + 1).length;
        return { b: { x: b.x, y: b.y, w: b.width, h: b.height }, m: { x: m.x, w: m.width }, beside, above, inner: innerHeight };
      });
      expect(r.beside, 'siblings to the left or right of the stage').toEqual([]);
      expect(r.above, 'boxes above the stage').toBe(0);
      expect(Math.abs(r.b.x - r.m.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(r.b.w - r.m.w)).toBeLessThanOrEqual(1);
      expect(Math.round(r.b.y)).toBe(TOP_BAR);
      expect(Math.round(r.b.h)).toBe(Math.min(1040, Math.max(560, r.inner - TOP_BAR)));
      expect(await page.locator('[data-layout="brain.graph"]').evaluate((el) => getComputedStyle(el).overflow)).toBe('hidden');
    });

    test('the clutter probe: at rest only the canvas, the orb, the labels and seats, the pill and the OE chip are over the stage', async ({ page }) => {
      await open(page, vp);
      const found = await page.evaluate(() => {
        const stage = document.querySelector('[data-layout="brain.graph"]') as HTMLElement;
        const b = stage.getBoundingClientRect();
        const part = (el: Element): string => {
          const p = el.closest('[data-kg-part]') as HTMLElement | null;
          if (el.matches('[data-kg-canvas]')) return 'canvas';
          if (el.matches('.brain-label') || el.closest('.brain-label')) return 'label';
          return p && stage.contains(p) ? p.dataset.kgPart! : el === stage ? 'stage' : 'other:' + (el as HTMLElement).outerHTML.slice(0, 60);
        };
        const grid = new Set<string>();
        for (let i = 1; i <= 9; i++)
          for (let j = 1; j <= 9; j++) {
            const x = b.left + (b.width * i) / 10;
            const y = b.top + (b.height * j) / 10;
            for (const el of document.elementsFromPoint(x, y)) {
              if (!stage.contains(el)) continue;
              grid.add(part(el));
            }
          }
        const visible = new Set<string>();
        for (const el of stage.querySelectorAll<HTMLElement>('*')) {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || el.closest('[hidden]') || el.closest('.sr-only')) continue;
          if (Number(cs.opacity) === 0) continue;
          visible.add(part(el));
        }
        const labels = stage.querySelectorAll('.brain-label').length;
        return { grid: [...grid].sort(), visible: [...visible].sort(), labels };
      });
      const allowed = ['canvas', 'chip', 'graph', 'ground', 'label', 'orb', 'pill', 'seat', 'stage'];
      for (const g of found.grid) expect(allowed, `over the stage: ${g}`).toContain(g);
      for (const v of found.visible) expect(allowed, `visible in the stage: ${v}`).toContain(v);
      expect(found.visible).toEqual(expect.arrayContaining(['canvas', 'orb', 'label', 'pill', 'chip']));
      expect(found.labels).toBeLessThanOrEqual(40);
    });
  });
}

for (const vp of [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
]) {
  test(`phone ${vp.width} x ${vp.height} (W06-36): full width, a circle within 0.94 w, no file band, 11 px labels without sub-lines, a tap focuses`, async ({ page }) => {
    await open(page, vp);
    const r = await page.evaluate(() => {
      const stage = document.querySelector('[data-layout="brain.graph"]')!.getBoundingClientRect();
      const labels = [...document.querySelectorAll<HTMLElement>('.brain-label')].map((l) => ({
        size: getComputedStyle(l.querySelector('.brain-label-name')!).fontSize,
        sub: l.querySelector('.brain-label-sub')?.textContent ?? '',
        r: l.getBoundingClientRect(),
      }));
      const seats = [...document.querySelectorAll<HTMLElement>('[data-kg-seat]')].map((s) => s.getBoundingClientRect());
      return { stage: { x: stage.x, w: stage.width }, inner: innerWidth, labels, seats };
    });
    expect(Math.round(r.stage.x)).toBe(0);
    expect(Math.round(r.stage.w)).toBe(vp.width);
    expect(r.labels.length).toBeGreaterThan(0);
    for (const l of r.labels) {
      expect(l.size).toBe('11px');
      expect(l.sub).toBe('');
      expect(l.r.left).toBeGreaterThanOrEqual(0);
      expect(l.r.right).toBeLessThanOrEqual(vp.width);
    }
    // The graph's circle: every drawn node and the label orbit within 0.94 w across, laid out at the
    // graph layer's size exactly as the page does.
    const layer = (await page.locator('[data-kg-part="graph"]').boundingBox())!;
    const l = brainRadial(BRAIN_530, { w: layer.width, h: layer.height });
    expect(l.phone).toBe(true);
    const reach = Math.max(...l.nodes.filter((n) => n.kind !== 'file').map((n) => Math.hypot(n.x - l.centre.x, n.y - l.centre.y) + n.r), RING_R.labels * l.R);
    expect(2 * reach).toBeLessThanOrEqual(0.94 * vp.width);
    expect(await page.locator('[data-testid="kg-stage"]').getAttribute('data-phone')).toBe('');
    // A tap on a seat focuses its department.
    const seat = r.seats[0];
    await page.mouse.click(seat.left + seat.width / 2, seat.top + seat.height / 2);
    await expect(page.getByTestId('kg-stage')).toHaveAttribute('data-mode', 'focus');
  });
}
