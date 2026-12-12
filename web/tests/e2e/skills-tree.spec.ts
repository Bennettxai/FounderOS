import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { domainTabs, skillsHierarchy, uniqueSkills } from '../../src/graph/layout/skills-group';
import { withSkills } from './mocks/skills';
import { FX79, firstLeaf, hostBox, openTree, seatOf, treePoint } from './skills-data';

/**
 * W07-08: the Skills tree on W06's engine, one test per row of W07 §5.5, plus
 * the view prefs (W07-14) and the empty and not-set-up states (W07-15). The
 * stage publishes its state on its host (`data-focus`, `data-isolate`,
 * `data-dimmed`, `data-hash`; the hover chain is checked on the GPU build), so these run on a
 * production build without the test hooks.
 */

const stage = (page: Page) => page.getByTestId('skills-stage');
const settle = (page: Page) => page.waitForTimeout(1300);

test.describe('the Skills tree (W07-08)', () => {
  test.use({ apiOptions: withSkills({ fixture: 79 }, { connections: 'live' }), viewport: { width: 1440, height: 900 } });

  test('draws 1 + D + G + S nodes: the core, 9 domains, their groups and all 79 skills', async ({ page }) => {
    await openTree(page);
    const h = skillsHierarchy(FX79, 'domain');
    await expect(stage(page)).toHaveAttribute('data-leaves', '79');
    await expect(stage(page)).toHaveAttribute('data-mode', 'radial');
    await expect(page.getByTestId('skills-subline')).toHaveText('79 skills · 9 domains · 8 unused · indexed 79');
    await expect(page.getByTestId('skills-orb-caption')).toContainText('skills · 9 domains');
    // Domain labels always show, with their counts.
    await expect(page.locator('[data-testid="skills-label"][data-kind="seat"]')).toHaveCount(h.seats.length);
    await expect(page.getByTestId('skills-sr-table').locator('tbody tr')).toHaveCount(1 + h.seats.length + h.seats.reduce((t, s) => t + s.groups.length, 0) + 79);
  });

  test('hover a leaf (40 ms intent): the chip names it and the scene leans toward the pointer; away from the nodes it goes', async ({ page }) => {
    await openTree(page);
    await settle(page);
    const f = firstLeaf('Content');
    const p = await treePoint(page, f.leaf.id);
    await page.mouse.move(p.x, p.y);
    const chip = page.getByTestId('skills-chip');
    const shown = () => chip.evaluate((el) => Number(getComputedStyle(el).opacity));
    await expect.poll(shown).toBe(1);
    await expect(chip).toContainText(f.leaf.name);
    await expect(chip).toContainText(`Content / ${f.groupName}`);
    await expect(chip).toContainText('First seen');
    // The lean: the layer moved toward the pointer, at most 6 px each way (the chain itself is checked on the GPU build).
    await page.waitForTimeout(250);
    const [lx, ly] = await page.locator('.sk-lean').evaluate((el) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return [m.m41, m.m42];
    });
    expect(Math.abs(lx) + Math.abs(ly)).toBeGreaterThan(0);
    expect(Math.abs(lx)).toBeLessThanOrEqual(6);
    expect(Math.abs(ly)).toBeLessThanOrEqual(6);
    // Away from every node, the chip goes.
    const box = await hostBox(page);
    await page.mouse.move(box.x + 30, box.y + 30);
    await expect.poll(shown).toBe(0);
  });

  test('click a domain, or its tab: focus, the grid filters, and the tabs and the tree stay in step both ways', async ({ page }) => {
    await openTree(page);
    await settle(page);
    const eng = await treePoint(page, 'seat:Engineering');
    await page.mouse.click(eng.x, eng.y);
    await expect(stage(page)).toHaveAttribute('data-focus', 'Engineering');
    await expect(page.getByTestId('skills-tabs').locator('[aria-current="page"]')).toContainText('Engineering 11');
    await expect(page.getByTestId('skills-grid-group')).toHaveCount(1);
    await expect(page.getByTestId('skills-grid-head')).toHaveText('Engineering · 11');
    // Its groups are labelled in focus.
    await expect(page.locator('[data-testid="skills-label"][data-kind="group"]').first()).toBeVisible();
    // The tab moves the tree.
    await page.getByTestId('skills-tabs').getByText('Revenue 7').click();
    await expect(stage(page)).toHaveAttribute('data-focus', 'Revenue');
    await page.getByTestId('skills-tabs').getByText('All 79').click();
    await expect(stage(page)).toHaveAttribute('data-focus', '');
    await expect(page.getByTestId('skills-grid-group')).toHaveCount(9);
  });

  test('click a group: its leaves bloom into a labelled fan and the rest dim', async ({ page }) => {
    await openTree(page);
    await page.getByTestId('skills-tabs').getByText('Content 26').click();
    await expect(stage(page)).toHaveAttribute('data-focus', 'Content');
    // Clicking a tab below the fold scrolls the page (Playwright's own scroll into view), which can
    // put the group's point under the sticky top bar: click it with the stage back at the top.
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    const f = firstLeaf('Content');
    const g = await treePoint(page, f.groupId, { focus: f.seat });
    await page.mouse.click(g.x, g.y);
    await expect(stage(page)).toHaveAttribute('data-isolate', f.groupName);
    const size = skillsHierarchy(FX79, 'domain').seats[f.seat].groups[0].leaves.length;
    await expect(page.locator('[data-testid="skills-label"][data-kind="leaf"]')).toHaveCount(Math.min(size, 40 - 9 - 5));
  });

  test('click a leaf: the reader opens (?skill=)', async ({ page }) => {
    await openTree(page);
    await settle(page);
    const f = firstLeaf('Engineering');
    const p = await treePoint(page, f.leaf.id);
    await page.mouse.click(p.x, p.y);
    await expect(page).toHaveURL(new RegExp(`skill=${f.leaf.slug}`));
    await expect(page.getByTestId('skills-reader-name')).toHaveText(f.leaf.name);
  });

  test('type in search: non-matches dim live, and the grid and tab counts filter', async ({ page }) => {
    await openTree(page);
    await page.getByTestId('skills-search').fill('script');
    const hits = uniqueSkills(FX79).filter((n) => `${n.label} ${n.data.slug} ${n.data.description} ${n.data.domain} ${n.data.group_name}`.toLowerCase().includes('script'));
    await expect(stage(page)).toHaveAttribute('data-dimmed', String(79 - hits.length));
    await expect(page.getByTestId('skills-grid-card')).toHaveCount(hits.length);
    await expect(page.getByTestId('skills-tabs')).toContainText(`All ${hits.length}`);
    await page.getByTestId('skills-search').fill('');
    await expect(stage(page)).toHaveAttribute('data-dimmed', '0');
  });

  test('Esc closes, in order: the reader, then the isolate, then the focus, then the search text', async ({ page }) => {
    await openTree(page);
    await page.getByTestId('skills-search').fill('a');
    await page.getByTestId('skills-tabs').getByText(/^Content/).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    const f = firstLeaf('Content');
    const g = await treePoint(page, f.groupId, { focus: f.seat });
    await page.mouse.click(g.x, g.y);
    await expect(stage(page)).toHaveAttribute('data-isolate', f.groupName);
    await page.getByTestId('skills-grid-card').first().click();
    await expect(page.getByTestId('skills-reader')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('skills-reader')).toHaveCount(0);
    await expect(stage(page)).toHaveAttribute('data-isolate', f.groupName);
    await page.keyboard.press('Escape');
    await expect(stage(page)).toHaveAttribute('data-isolate', '');
    await expect(stage(page)).toHaveAttribute('data-focus', 'Content');
    await page.keyboard.press('Escape');
    await expect(stage(page)).toHaveAttribute('data-focus', '');
    await expect(page.getByTestId('skills-search')).toHaveValue('a');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('skills-search')).toHaveValue('');
  });

  test('wheel, trackpad and drag scroll the page only: 600 px of wheel over the card moves scrollY by at least 540 and the scene stays put', async ({ page }) => {
    await openTree(page);
    await settle(page);
    const hash = await stage(page).getAttribute('data-hash');
    const box = await hostBox(page);
    await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 100);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(540);
    await expect(stage(page)).toHaveAttribute('data-hash', hash!);
    // A drag pans nothing either.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 420, box.y + 260, { steps: 6 });
    await page.mouse.up();
    await expect(stage(page)).toHaveAttribute('data-hash', hash!);
  });

  test('keys: one tab stop into the card, arrows between domains, down into groups, Enter opens', async ({ page }) => {
    await openTree(page);
    await page.locator('[data-kg-canvas]').focus();
    await page.keyboard.press('ArrowRight');
    const first = skillsHierarchy(FX79, 'domain').seats[0].key;
    await expect(stage(page)).toHaveAttribute('data-focus', first);
    await page.keyboard.press('ArrowRight');
    await expect(stage(page)).toHaveAttribute('data-focus', skillsHierarchy(FX79, 'domain').seats[1].key);
    await page.keyboard.press('ArrowLeft');
    await expect(stage(page)).toHaveAttribute('data-focus', first);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('skills-cursor')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(stage(page)).toHaveAttribute('data-isolate', skillsHierarchy(FX79, 'domain').seats[0].groups[0].name);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/skill=/);
    // One tab stop: Tab from the canvas leaves the card.
    await page.keyboard.press('Escape');
    // The sheet hands focus back to the canvas when its exit ends; wait for that before tabbing.
    await expect(page).not.toHaveURL(/skill=/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('[data-kg-canvas]').focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="skills-stage"]'))).toBe(false);
  });

  test('a layout and grouping pref survives a reload (W07-14)', async ({ page }) => {
    await openTree(page);
    await page.getByTestId('skills-filter').click();
    await page.getByTestId('skills-layout-columns').click();
    await expect(stage(page)).toHaveAttribute('data-mode', 'columns');
    await page.getByTestId('skills-group-department').click();
    await expect(stage(page)).toHaveAttribute('data-groupby', 'department');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.locator('[data-kg-canvas]')).toBeAttached();
    await expect(stage(page)).toHaveAttribute('data-mode', 'columns');
    await expect(stage(page)).toHaveAttribute('data-groupby', 'department');
  });

  test('the domain tabs: All first, then domains alphabetically, General last', async ({ page }) => {
    await openTree(page);
    const want = ['All 79', ...domainTabs(FX79).map((t) => `${t.name} ${t.count}`)];
    expect(want.at(-1)).toBe('General 6');
    await expect(page.getByTestId('skills-tabs').getByRole('button')).toHaveText(want);
  });

  test('group by agent: the core caption counts links and agents', async ({ page }) => {
    await openTree(page);
    await page.getByTestId('skills-filter').click();
    await page.getByTestId('skills-group-agent').click();
    await page.keyboard.press('Escape');
    await expect(stage(page)).toHaveAttribute('data-groupby', 'agent');
    await expect(page.getByTestId('skills-orb-caption')).toContainText('agents');
  });
});

test.describe('empty and not set up keep the layout (W07-15)', () => {
  test.describe('no skills', () => {
    test.use({ apiOptions: withSkills({ skills: [] }, { connections: 'live' }), viewport: { width: 1440, height: 900 } });
    test('the card stays 540 px with the orb at 0, New skill and Import inside it, the tabs read All 0, and the grid is one empty card', async ({ page }) => {
      await page.goto('/skills');
      const card = page.getByTestId('skills-tree-card');
      await expect(card).toBeVisible();
      expect((await card.boundingBox())!.height).toBeCloseTo(540, 0);
      await expect(page.getByTestId('skills-orb-caption')).toContainText('skills');
      await expect(page.getByTestId('skills-card-empty').getByTestId('skills-new')).toBeVisible();
      await expect(page.getByTestId('skills-card-empty').getByTestId('skills-import')).toBeVisible();
      await expect(page.getByTestId('skills-tabs')).toHaveText('All 0');
      await expect(page.getByTestId('skills-empty')).toBeVisible();
      await expect(page.getByTestId('skills-empty').getByTestId('skills-new')).toBeVisible();
      await expect(page.getByTestId('skills-subline')).toContainText('0 skills · 0 domains · 0 unused');
    });
  });

  test.describe('the brain not set up', () => {
    test.use({ apiOptions: withSkills({ fixture: 79, oe: 'none' }, { connections: 'not_set_up' }), viewport: { width: 1440, height: 900 } });
    test('the tree works, and the subline says Not indexed: brain not set up with a Set up link', async ({ page }) => {
      await openTree(page);
      await expect(page.getByTestId('skills-not-indexed')).toContainText('Not indexed: brain not set up');
      await expect(page.getByTestId('skills-not-indexed').getByText('Set up', { exact: true })).toBeVisible();
      // No made-up index count.
      await expect(page.getByTestId('skills-subline')).not.toContainText('indexed 0');
      await expect(stage(page)).toHaveAttribute('data-leaves', '79');
    });
  });
});

test.describe('the tree card holds still', () => {
  test.use({ apiOptions: withSkills({ fixture: 79 }, { connections: 'live' }), viewport: { width: 1440, height: 900 } });
  test('the page scrolls; the card never does (overflow hidden, no scroller)', async ({ page }) => {
    await openTree(page);
    const card = page.getByTestId('skills-tree-card');
    expect(await card.evaluate((el) => getComputedStyle(el).overflow)).toBe('hidden');
    expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight > innerHeight)).toBe(true);
    void seatOf;
  });
});
