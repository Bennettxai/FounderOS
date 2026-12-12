/**
 * W07-06 at 1280 x 800 and W07-21 on phones (390 x 844, 430 x 932). The
 * generated `skills.spec.ts` runs W16's harness on the record at 1440; this
 * file holds what the harness can't say at other widths: the grid's column
 * rule from the content width, and the phone hook (a 360 px card, columns,
 * tabs that scroll sideways, one grid column).
 */
import { expect, test, type Page } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';

const record = loadRecord('skills');
type Box = { x: number; y: number; w: number; h: number };

async function regions(page: Page) {
  return page.evaluate(() => {
    const box = (sel: string): Box | null => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height };
    };
    // The content box: the page's own (data-layout-content), as W16's harness reads it.
    const content = document.querySelector('[data-layout-content]')!.getBoundingClientRect().width;
    const grid = document.querySelector('[data-layout="skills.grid"]');
    const cards = grid ? Array.from(grid.children).map((c) => c.getBoundingClientRect()) : [];
    const top = cards.length ? Math.min(...cards.map((c) => c.y)) : 0;
    const row = cards.filter((c) => Math.abs(c.y - top) < 2).sort((a, b) => a.x - b.x);
    const tabs = document.querySelector('[data-layout="skills.tabs"] ul') as HTMLElement | null;
    return {
      content,
      search: box('[data-layout="skills.search"]'),
      tree: box('[data-layout="skills.tree"]'),
      tabs: box('[data-layout="skills.tabs"]'),
      grid: box('[data-layout="skills.grid"]'),
      cols: row.length,
      gap: row.length > 1 ? row[1].x - (row[0].x + row[0].width) : null,
      tabsScroll: tabs ? tabs.scrollWidth > tabs.clientWidth + 1 || (tabs.parentElement?.scrollWidth ?? 0) > (tabs.parentElement?.clientWidth ?? 0) + 1 : false,
      sideways: document.scrollingElement!.scrollWidth > innerWidth,
      mode: document.querySelector('[data-testid="skills-stage"]')?.getAttribute('data-mode') ?? null,
    };
  });
}

test.describe('1280 x 800 (W07-06)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  test('search 520, the card full width x 540, tabs 24 under it, the grid by the column rule with a 12 px gap; the page scrolls', async ({ page }) => {
    await openState(page, record, 'ready');
    await expect(page.locator('[data-layout="skills.grid"]')).toBeVisible();
    const r = await regions(page);
    expect(r.search!.w).toBeCloseTo(520, -1);
    expect(Math.abs(r.search!.w - 520)).toBeLessThanOrEqual(4);
    expect(Math.abs(r.tree!.w - r.content) / r.content).toBeLessThanOrEqual(0.02);
    expect(Math.abs(r.tree!.h - 540)).toBeLessThanOrEqual(4);
    expect(Math.abs(r.tabs!.y - (r.tree!.y + r.tree!.h) - 24)).toBeLessThanOrEqual(4);
    expect(r.cols).toBe(Math.min(5, Math.max(1, Math.floor((r.content + 12) / 224))));
    expect(Math.abs(r.gap! - 12)).toBeLessThanOrEqual(2);
    expect(r.sideways).toBe(false);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight > innerHeight)).toBe(true);
  });
});

for (const vp of [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
]) {
  test.describe(`phone ${vp.width} x ${vp.height} (W07-21)`, () => {
    test.use({ viewport: vp, colorScheme: 'dark', reducedMotion: 'reduce' });
    test('the card is 360 tall in columns, the tabs scroll sideways, the grid is one column, no sideways page scroll', async ({ page }) => {
      await openState(page, record, 'ready');
      await expect(page.locator('[data-testid="skills-stage"]')).toHaveAttribute('data-mode', 'columns', { timeout: 15_000 });
      const r = await regions(page);
      expect(Math.abs(r.tree!.h - 360)).toBeLessThanOrEqual(4);
      expect(r.search!.w).toBeLessThanOrEqual(r.content + 1);
      expect(r.tabsScroll).toBe(true);
      expect(r.cols).toBe(1);
      expect(r.sideways).toBe(false);
      // Order: search, tree, tabs, grid, top to bottom, one column.
      expect(r.search!.y).toBeLessThan(r.tree!.y);
      expect(r.tree!.y).toBeLessThan(r.tabs!.y);
      expect(r.tabs!.y).toBeLessThan(r.grid!.y);
    });
  });
}
