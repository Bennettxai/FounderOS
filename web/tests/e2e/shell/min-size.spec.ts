import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withGround } from './shell-helpers';
import { instrumentRoutes } from '../mocks/instrument';

/**
 * W02-10 to W02-15: every screen holds its layout at the minimum window
 * (1024 x 700, W02-16) at zoom 1.0, 1.1, 1.25 and 1.5, which lays the page
 * out at these CSS sizes (a window W wide at zoom z lays out at W / z,
 * research 05 §3). Below 768 CSS px the kit's mobile layout takes over
 * (sidebar off canvas, no dock). Each case runs on the grey and white grounds.
 *
 * W03's fit probe (W03-17) gates every route; these are the targeted cases.
 */
const MIN = [
  { width: 1024, height: 700 },
  { width: 931, height: 636 },
  { width: 819, height: 560 },
  { width: 683, height: 467 },
] as const;
const GROUNDS = ['grey', 'white'] as const;
const DESKTOP = (w: number) => w >= 768;

type Box = { x: number; y: number; width: number; height: number };

async function box(page: Page, selector: string): Promise<Box | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }, selector);
}

const overlapArea = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

async function setSidebar(page: Page, state: 'expanded' | 'collapsed') {
  const sidebar = page.locator('[data-slot="sidebar"]:not([data-mobile])');
  if ((await sidebar.getAttribute('data-state')) !== state) {
    await page.locator('[data-slot="sidebar-trigger"]').click();
    await expect(sidebar).toHaveAttribute('data-state', state);
  }
  // The width transition settles before measuring.
  await page.waitForTimeout(400);
}

/** The document never scrolls sideways. */
const docOverflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Elements whose right edge is past the viewport, outside any sideways scroll container. */
async function pastRightEdge(page: Page, root = 'main'): Promise<string[]> {
  return page.evaluate((rootSel) => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const scrolls = (el: Element | null): boolean => {
      for (let p = el?.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (['auto', 'scroll', 'hidden', 'clip'].includes(s.overflowX)) return true;
      }
      return false;
    };
    for (const el of document.querySelectorAll(`${rootSel} *`)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.position === 'fixed') continue;
      if (r.right > vw + 1 && !scrolls(el)) out.push(`${el.tagName.toLowerCase()}${el.getAttribute('data-slot') ? `[${el.getAttribute('data-slot')}]` : ''} right ${Math.round(r.right)} > ${vw}`);
    }
    return out.slice(0, 10);
  }, root);
}

for (const ground of GROUNDS) {
  test.describe(`on ${ground}`, () => {
    test.beforeEach(async ({ page, context, baseURL }) => {
      await withGround(context, baseURL!, ground);
      await instrumentRoutes(page);
    });

    // ---- W02-10 ------------------------------------------------------------
    test('dock never covers the sidebar', async ({ page }) => {
      const sizes = [...MIN.filter((s) => DESKTOP(s.width)), { width: 1184, height: 800 }, { width: 1400, height: 900 }];
      await page.setViewportSize(sizes[0]!);
      // Not /work: there the conductor bar replaces the dock (2.2 CR80).
      await page.goto('/home');
      await expect(page.getByTestId('chat-dock-bar')).toBeVisible({ timeout: 20_000 });
      for (const state of ['expanded', 'collapsed'] as const) {
        await setSidebar(page, state);
        for (const size of sizes) {
          await page.setViewportSize(size);
          await page.waitForTimeout(150);
          const at = `${size.width}x${size.height} ${state}`;
          const dock = (await box(page, '[data-testid="chat-dock-bar"]'))!;
          const sidebar = (await box(page, '[data-slot="sidebar"]:not([data-mobile]) [data-slot="sidebar-inner"]'))!;
          const column = (await box(page, '[data-slot="sidebar-inset"]'))!;
          expect(overlapArea(dock, sidebar), `${at}: dock over the sidebar`).toBe(0);
          expect(Math.abs(dock.x + dock.width / 2 - (column.x + column.width / 2)), `${at}: centred in the column`).toBeLessThanOrEqual(1);
          expect(dock.width, `${at}: width <= column - 32`).toBeLessThanOrEqual(column.width - 32 + 0.5);
        }
      }
    });

    // ---- W02-11 ------------------------------------------------------------
    test('sidebar at short heights', async ({ page }) => {
      const check = async (at: string, scope: string) => {
        const items = page.locator(`${scope} [data-slot="sidebar-content"] [data-slot="sidebar-menu-button"]`);
        const n = await items.count();
        // The rail (2.2 CR80): Work, Terminals, Brain, Agents and Apps here, Settings in the footer.
        expect(n, `${at}: nav items`).toBeGreaterThanOrEqual(5);
        const brandTop = (await box(page, `${scope} [data-slot="sidebar-header"]`))!.y;
        // The user menu is in view without scrolling.
        const user = (await box(page, `${scope} [data-slot="sidebar-footer"] button`))!;
        const vh = page.viewportSize()!.height;
        const side = (await box(page, `${scope} [data-slot="sidebar-inner"]`)) ?? (await box(page, scope))!;
        expect(user.y, `${at}: user menu top`).toBeGreaterThanOrEqual(side.y - 0.5);
        expect(user.y + user.height, `${at}: user menu bottom`).toBeLessThanOrEqual(Math.min(vh, side.y + side.height) + 0.5);
        for (let i = 0; i < n; i++) {
          await items.nth(i).scrollIntoViewIfNeeded();
          const b = (await items.nth(i).boundingBox())!;
          const content = (await box(page, `${scope} [data-slot="sidebar-content"]`))!;
          expect(b.y, `${at}: item ${i} top inside the nav section`).toBeGreaterThanOrEqual(content.y - 0.5);
          expect(b.y + b.height, `${at}: item ${i} bottom inside the nav section`).toBeLessThanOrEqual(content.y + content.height + 0.5);
          expect(b.y + b.height, `${at}: item ${i} inside the viewport`).toBeLessThanOrEqual(vh + 0.5);
        }
        // The brand row stays put while the nav scrolls.
        expect((await box(page, `${scope} [data-slot="sidebar-header"]`))!.y, `${at}: brand row`).toBeCloseTo(brandTop, 0);
      };
      for (const size of [MIN[0], MIN[2]]) {
        await page.setViewportSize(size);
        await page.goto('/');
        await expect(page.locator('[data-slot="sidebar-content"]').first()).toBeVisible();
        for (const state of ['expanded', 'collapsed'] as const) {
          await setSidebar(page, state);
          await check(`${size.width}x${size.height} ${state}`, '[data-slot="sidebar"]:not([data-mobile])');
        }
      }
      // Off canvas: the sheet.
      await page.setViewportSize(MIN[3]);
      await page.goto('/');
      await page.locator('[data-slot="sidebar-trigger"]').click();
      await expect(page.locator('[data-slot="sidebar"][data-mobile]')).toBeVisible();
      await check('683x467 sheet', '[data-slot="sidebar"][data-mobile]');
    });

    // ---- W02-12 ------------------------------------------------------------
    const TAB_SCREENS = [
      ...['/settings', '/settings/people', '/settings/models', '/settings/appearance', '/settings/notifications', '/settings/security', '/settings/setup', '/settings/danger'],
      // The Funnel's views are a pill row now (W11-01, a kit pill-nav of links, no role=tab): its own
      // scrolling and fit are W03's fit probe and layout/funnel-overview.spec.ts.
      // The Brain is one page now, with no tab list (W06-23): Usage keeps the check.
      '/usage',
    ];
    test('tab lists scroll inside their own box', async ({ page }) => {
      test.setTimeout(240_000);
      for (const route of TAB_SCREENS) {
        for (const size of MIN) {
          const at = `${route} ${size.width}x${size.height}`;
          await page.setViewportSize(size);
          await page.goto(route);
          const tabs = page.getByRole('tab');
          // (A route's chunk can take a while on a loaded machine.)
          await expect(tabs.first()).toBeVisible({ timeout: 20_000 });
          await page.waitForTimeout(150);
          expect(await docOverflowX(page), `${at}: the page scrolls sideways`).toBe(0);
          const cards = await page.evaluate(() => [...document.querySelectorAll('main [data-slot="card"]')].map((c) => c.getBoundingClientRect().right));
          const vw = size.width;
          expect(cards.filter((r) => r > vw + 1), `${at}: cards past the right edge`).toEqual([]);
          // The active tab is fully visible on load.
          const active = page.locator('[role="tab"][aria-selected="true"]');
          const list = (await active.evaluate((el) => {
            const l = el.closest('[role="tablist"]')!;
            const scroller = (() => {
              for (let p: HTMLElement | null = l as HTMLElement; p; p = p.parentElement) {
                const s = getComputedStyle(p);
                if (['auto', 'scroll'].includes(s.overflowX) && p.scrollWidth > p.clientWidth) return p;
              }
              return l as HTMLElement;
            })();
            const r = scroller.getBoundingClientRect();
            return { x: r.x, width: r.width };
          }))!;
          const a = (await active.boundingBox())!;
          expect(a.x, `${at}: active tab left`).toBeGreaterThanOrEqual(Math.max(0, list.x) - 1);
          expect(a.x + a.width, `${at}: active tab right`).toBeLessThanOrEqual(Math.min(vw, list.x + list.width) + 1);
          // Every tab can be scrolled into view.
          const n = await tabs.count();
          for (let i = 0; i < n; i++) {
            await tabs.nth(i).scrollIntoViewIfNeeded();
            const b = (await tabs.nth(i).boundingBox())!;
            expect(b.x + b.width, `${at}: tab ${i} reachable`).toBeLessThanOrEqual(vw + 1);
            expect(b.x, `${at}: tab ${i} reachable`).toBeGreaterThanOrEqual(-1);
          }
          expect(await docOverflowX(page), `${at}: scrolling a tab into view moved the page`).toBe(0);
        }
      }
    });

    // ---- W02-13 ------------------------------------------------------------
    const TOOLBAR_SCREENS = [
      { route: '/lab', toolbar: '[data-module="lab"] [data-slot="page-header"]' },
      // W11-01: the Funnel's controls are its title row (Copy link, the period and compare pills).
      { route: '/funnel', toolbar: '[data-testid="funnel-title-row"]' },
      { route: '/brain/files', toolbar: '[data-testid="brain-toolbar"]' },
    ];
    const actionNames = (page: Page, sel: string) =>
      page.evaluate((s) => {
        const root = document.querySelector(s);
        if (!root) return [] as string[];
        return [...root.querySelectorAll('button, a, [role="combobox"], [role="radio"]')]
          .filter((el) => (el as HTMLElement).offsetParent !== null && el.getAttribute('aria-haspopup') !== 'menu')
          .map((el) => (el.getAttribute('aria-label') || el.textContent || '').trim())
          .filter(Boolean);
      }, sel);
    test('toolbars wrap; secondary actions move into More', async ({ page }) => {
      test.setTimeout(240_000);
      for (const { route, toolbar } of TOOLBAR_SCREENS) {
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.goto(route);
        await expect(page.locator(toolbar)).toBeVisible({ timeout: 20_000 });
        const wide = await actionNames(page, toolbar);
        expect(wide.length, `${route}: toolbar actions at 1400`).toBeGreaterThan(0);
        for (const size of MIN) {
          const at = `${route} ${size.width}x${size.height}`;
          await page.setViewportSize(size);
          await page.waitForTimeout(150);
          expect(await docOverflowX(page), `${at}: the page scrolls sideways`).toBe(0);
          expect(await pastRightEdge(page, toolbar), `${at}: past the right edge`).toEqual([]);
          // No two controls overlap.
          const overlaps = await page.evaluate((s) => {
            const els = [...document.querySelectorAll(`${s} button, ${s} a, ${s} [role="combobox"], ${s} [role="radiogroup"]`)].filter((e) => (e as HTMLElement).offsetParent !== null);
            const rs = els.map((e) => e.getBoundingClientRect());
            const hits: string[] = [];
            for (let i = 0; i < rs.length; i++)
              for (let j = i + 1; j < rs.length; j++) {
                if (els[i]!.contains(els[j]!) || els[j]!.contains(els[i]!)) continue;
                const a = rs[i]!;
                const b = rs[j]!;
                const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (w > 1 && h > 1) hits.push(`${els[i]!.textContent?.trim()} x ${els[j]!.textContent?.trim()}`);
              }
            return hits;
          }, toolbar);
          expect(overlaps, `${at}: overlapping controls`).toEqual([]);
          // Every action is visible, or an item in More.
          const visible = await actionNames(page, toolbar);
          const more = page.locator(`${toolbar} [data-testid="toolbar-more"]`);
          let inMore: string[] = [];
          if (await more.isVisible()) {
            await more.click();
            await expect(page.getByRole('menuitem').first()).toBeVisible();
            inMore = (await page.getByRole('menuitem').allTextContents()).map((t) => t.trim());
            await page.keyboard.press('Escape');
            await expect(page.getByRole('menu')).toHaveCount(0);
          }
          for (const name of wide) {
            expect(visible.includes(name) || inMore.some((m) => m.includes(name)), `${at}: "${name}" visible or in More`).toBe(true);
          }
        }
      }
    });

    // ---- W02-14 ------------------------------------------------------------
    test('breadcrumb stays on one line inside the top bar', async ({ page }) => {
      for (const route of ['/connections', '/brain/files', '/settings/people']) {
        for (const size of [...MIN, { width: 800, height: 600 }]) {
          const at = `${route} ${size.width}x${size.height}`;
          await page.setViewportSize(size);
          await page.goto(route);
          await expect(page.locator('[data-slot="app-topbar"]')).toBeVisible({ timeout: 20_000 });
          const crumb = (await box(page, '[data-slot="app-topbar"] [data-slot="breadcrumb"]'))!;
          expect(crumb.height, `${at}: breadcrumb height`).toBeLessThanOrEqual(24);
          const bar = (await box(page, '[data-slot="app-topbar"]'))!;
          const outside = await page.evaluate(() => {
            const b = document.querySelector('[data-slot="app-topbar"]')!.getBoundingClientRect();
            return [...document.querySelectorAll('[data-slot="app-topbar"] > *')]
              .map((c) => ({ c, r: c.getBoundingClientRect() }))
              .filter(({ r }) => r.width > 0 && (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5 || r.left < b.left - 0.5 || r.right > b.right + 0.5))
              .map(({ c }) => c.getAttribute('data-slot') || c.tagName);
          });
          expect(outside, `${at}: top-bar children outside the bar (${bar.height} tall)`).toEqual([]);
          const ws = page.locator('[data-testid="breadcrumb-workspace"]');
          if (size.width < 900) await expect(ws, `${at}: workspace crumb hidden`).toBeHidden();
          else await expect(ws, `${at}: workspace crumb shown`).toBeVisible();
        }
      }
    });

    // ---- W02-15 ------------------------------------------------------------
    test('card header badges stay inside their cards', async ({ page }) => {
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.goto('/connections');
      await expect(page.locator('[data-section="core"]')).toBeVisible({ timeout: 20_000 });
      for (let w = 683; w <= 1400; w += 40) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.waitForTimeout(100);
        const spills = await page.evaluate(() => {
          const out: string[] = [];
          for (const badge of document.querySelectorAll('main [data-slot="card"] [data-slot="badge"]')) {
            const card = badge.closest('[data-slot="card"]')!;
            const cs = getComputedStyle(card);
            const c = card.getBoundingClientRect();
            const inner = {
              left: c.left + parseFloat(cs.borderLeftWidth),
              right: c.right - parseFloat(cs.borderRightWidth),
              top: c.top + parseFloat(cs.borderTopWidth),
              bottom: c.bottom - parseFloat(cs.borderBottomWidth),
            };
            const b = badge.getBoundingClientRect();
            if (b.width === 0) continue;
            if (b.left < inner.left - 0.5 || b.right > inner.right + 0.5 || b.top < inner.top - 0.5 || b.bottom > inner.bottom + 0.5) {
              out.push(`${badge.textContent?.trim()} in ${card.querySelector('[data-slot="card-title"]')?.textContent?.trim()}: ${Math.round(b.right - inner.right)} px`);
            }
          }
          return out;
        });
        expect(spills, `${w} px: badges outside their card`).toEqual([]);
      }
    });
  });
}
