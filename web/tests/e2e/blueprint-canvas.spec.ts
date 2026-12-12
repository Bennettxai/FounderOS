import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildBlueprint, WS } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * M09-U02: the canvas, the three levels, focus mode, search, legend
 * filters, the camera, trace to the top and the keyboard, on the mocked
 * compile (blueprint-data.ts).
 */
const f = buildBlueprint();
const id = (label: string) => f.nodes.find((n) => n.label === label)!.id;
const things = (page: Page) => page.locator('[data-layer="nodes"] [data-node]');

test.use({ apiOptions: withBlueprint({ graph: f }) });

async function open(page: Page, query = '') {
  await page.goto(`/blueprint${query}`);
  await expect(page.getByTestId('bp-canvas')).toBeVisible();
}

// W08: Conductor is drawn as the routing diamond and the owner as the operator
// tile (W08-06, W08-07), so each leaves its group: every count is the 2.0
// count less those two glyphs (level 2 drew Conductor, level 3 both).
test('levels 1 to 3 open more of the hierarchy, from the URL and the toggle', async ({ page }) => {
  for (const [level, count] of [
    [1, 0],
    [2, 17],
    [3, 18],
  ] as const) {
    await open(page, `?level=${level}`);
    await expect(page.getByTestId('bp-page')).toHaveAttribute('data-level', String(level));
    await expect(things(page)).toHaveCount(count);
  }
  await page.getByTestId('bp-levels').getByText('Systems').click();
  await expect(page).toHaveURL(/level=2/);
  await expect(things(page)).toHaveCount(17);
  // A click on a group flips it: People opens at level 2.
  await page.locator('[data-group-toggle="group:people"]').dispatchEvent('click');
  await expect(things(page)).toHaveCount(18);
  // Containers in order, the workspace first.
  await expect(page.locator('[data-container]').first()).toHaveAttribute('data-container', 'container:workspace');
});

test('focus mode keeps the item and its relations in full ink and dims the rest', async ({ page }) => {
  await open(page);
  const rep = id('Rep');
  // W08-21: the rest dims as one layer (the world's data-bp-dimmed); the item and its relations are the
  // crisp copies on top of it. Per-node data-dim is search only, so a focus never restyles every node.
  const world = page.getByTestId('bp-svg');
  const crisp = (nodeId: string) => page.locator(`.bp-lit [data-clone-node="${nodeId}"]`);
  await page.locator(`[data-node="${rep}"]`).first().dispatchEvent('click');
  await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(rep)}`));
  await expect(world).toHaveAttribute('data-bp-dimmed', '');
  await expect(crisp(rep)).toHaveCount(1);
  for (const rel of f.edges.filter((e) => e.source === rep).map((e) => e.target)) {
    await expect(crisp(rel), rel).toHaveCount(1);
  }
  await expect(crisp(id('Planner'))).toHaveCount(0);
  await expect(page.locator('[data-layer="world"] [data-dim]')).toHaveCount(0);
  await expect(page.locator('[data-edge][data-lit]').first()).toBeVisible();
  // The path shows the chain; Esc clears focus.
  await expect(page.getByTestId('bp-path')).toContainText('Sales');
  await page.keyboard.press('Escape');
  await expect(world).not.toHaveAttribute('data-bp-dimmed', '');
  await expect(page.locator('.bp-lit .bp-clone')).toHaveCount(0);
  // A focus survives a reload.
  await open(page, `?focus=${encodeURIComponent(rep)}`);
  await expect(world).toHaveAttribute('data-bp-dimmed', '');
  await expect(crisp(rep)).toHaveCount(1);
  await expect(crisp(id('Planner'))).toHaveCount(0);
});

test('/ focuses search; non-matches dim live; Enter flies to the first hit and focuses it', async ({ page }) => {
  await open(page);
  const view = () => page.getByTestId('bp-svg').evaluate((el) => (el as HTMLElement).style.transform);
  const before = await view();
  await page.keyboard.press('/');
  await expect(page.getByTestId('bp-search')).toBeFocused();
  await page.keyboard.type('Planner');
  await expect(page.locator(`[data-node="${id('Rep')}"]`)).toHaveAttribute('data-dim', '');
  await expect(page.getByTestId('bp-hits').locator('[data-hit]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(id('Planner'))}`));
  await expect(page.getByTestId('bp-inspector')).toContainText('Planner');
  await expect.poll(view).not.toBe(before);
  // Esc in the box clears the search; the focus on Planner stays, so Rep stays in the dimmed world (W08-21:
  // the world layer dims it, not a per-node data-dim) and isn't one of the crisp copies.
  await page.getByTestId('bp-search').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('bp-svg')).toHaveAttribute('data-bp-dimmed', '');
  await expect(page.locator(`.bp-lit [data-clone-node="${id('Planner')}"]`)).toHaveCount(1);
  await expect(page.locator(`.bp-lit [data-clone-node="${id('Rep')}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-node="${id('Rep')}"]`)).not.toHaveAttribute('data-dim', '');
});

test('hiding a kind removes its nodes and edges; its chip keeps the count', async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-edge][data-kind="uses_skill"]').first()).toBeAttached();
  const chip = page.locator('[data-kind-chip="skill"]');
  await expect(chip).toContainText('3');
  await chip.click();
  await expect(page).toHaveURL(/hide=skill/);
  await expect(page.locator('[data-node][data-kind="skill"]')).toHaveCount(0);
  await expect(page.locator('[data-edge][data-kind="uses_skill"]')).toHaveCount(0);
  await expect(chip).toContainText('3');
  await chip.click();
  await expect(page.locator('[data-node][data-kind="skill"]')).toHaveCount(3);
});

test('camera: fit all, fit top and zoom move the view; trace to the top draws the chain', async ({ page }) => {
  await open(page);
  const world = page.getByTestId('bp-svg');
  const vb = () => world.evaluate((el) => (el as HTMLElement).style.transform || null);
  await expect.poll(vb).not.toBeNull();
  await page.waitForTimeout(400);
  let last = await vb();
  for (const key of ['+', '-', 't', 'f']) {
    await page.keyboard.press(key);
    await expect.poll(vb, key).not.toBe(last);
    await page.waitForTimeout(300);
    last = await vb();
  }
  await page.locator(`[data-node="${id('Rep')}"]`).first().dispatchEvent('click');
  await page.getByTestId('bp-trace-button').click();
  await expect(page.getByTestId('bp-trace')).toBeAttached();
});

test('keyboard: Tab reaches the screen-reader table; Enter there focuses the node', async ({ page }) => {
  await open(page);
  const table = page.getByTestId('bp-sr-table');
  await expect(table.locator('[data-sr-node]')).toHaveCount(f.nodes.length);
  const row = table.locator(`[data-sr-node="${id('Closer')}"]`);
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(id('Closer'))}`));
  await expect(table.locator(`[data-sr-node="${id('Closer')}"]`)).toContainText('Not set up');
});

test('hover shows name, kind, status and one fact', async ({ page }) => {
  await open(page);
  await page.locator(`[data-node="store:postgres"]`).dispatchEvent('pointerover');
  const card = page.getByTestId('bp-hover');
  await expect(card).toContainText('BusinessOS database');
  await expect(card).toContainText('Store');
  await expect(card).toContainText('Live');
  await expect(card).toContainText('where: This install');
  expect(WS).toBeTruthy();
});

// ---- W08: the GladOS look ----

type Cam = { x: number; y: number; s: number };
const cam = (page: Page): Promise<Cam> =>
  page.getByTestId('bp-svg').evaluate((el) => {
    const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/.exec((el as HTMLElement).style.transform);
    return m ? { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) } : { x: NaN, y: NaN, s: NaN };
  });
const settle = (page: Page) => page.waitForTimeout(450);

/** React commits, counted through the DevTools hook (production React calls it on every commit). */
async function countCommits(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => {
        w.__commits = (w.__commits as number) + 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      checkDCE: () => {},
      on: () => {},
      off: () => {},
      emit: () => {},
      sub: () => () => {},
    };
  });
}
const commits = (page: Page) => page.evaluate(() => (window as unknown as { __commits: number }).__commits);

/** A point on the bare canvas (left of every container). */
async function ground(page: Page) {
  const b = (await page.getByTestId('bp-canvas').boundingBox())!;
  return { x: b.x + 70, y: b.y + b.height / 2 - 40 };
}

test('W08-03: the dot grid follows a pan through CSS variables, with no React commit', async ({ page }) => {
  await countCommits(page);
  await open(page, '?level=2');
  await settle(page);
  const grid = page.getByTestId('bp-grid');
  const read = () =>
    grid.evaluate((el) => ({
      gox: parseFloat((el as HTMLElement).style.getPropertyValue('--gox')),
      gs: parseFloat((el as HTMLElement).style.getPropertyValue('--gs')),
      // W08-21: the tile pitch the layer is rastered at, and what moves it
      tile: getComputedStyle(el).backgroundSize,
      transform: getComputedStyle(el).transform,
    }));
  const before = await read();
  expect(before.gs).toBeGreaterThanOrEqual(18);
  expect(before.gs).toBeLessThan(36);
  const p = await ground(page);
  const c0 = await commits(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(p.x + i * 20, p.y);
  await page.mouse.up();
  const c1 = await commits(page);
  const after = await read();
  expect(c1 - c0, 'React commits during the pan').toBe(0);
  const mod = (v: number) => ((v % before.gs) + before.gs) % before.gs;
  expect(Math.abs(mod(after.gox - before.gox) - mod(200))).toBeLessThan(0.05);
  // W08-21: a pan moves the grid's layer by transform; its raster (the tile pitch) is untouched.
  expect(after.tile).toBe(before.tile);
  expect(after.transform).toMatch(/^matrix\(/);
  if (mod(200) > 0.05 && before.gs - mod(200) > 0.05) expect(after.transform).not.toBe(before.transform);
});

test('W08-04: the glow spot follows the pointer by transform', async ({ page }) => {
  await open(page);
  const spot = page.getByTestId('bp-spot');
  const p = await ground(page);
  await page.mouse.move(p.x, p.y);
  const a = await spot.evaluate((el) => (el as HTMLElement).style.transform);
  await page.mouse.move(p.x + 40, p.y + 30);
  const b = await spot.evaluate((el) => (el as HTMLElement).style.transform);
  expect(a).toMatch(/^translate\(/);
  expect(b).not.toBe(a);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('W08-04: the glow spot does not exist', async ({ page }) => {
    await open(page);
    await expect(page.getByTestId('bp-spot')).toHaveCount(0);
  });
});

test('W08-06, W08-07: glyphs per kind; Conductor is the diamond; the owner is the operator, once, at the top; machines are dashed', async ({ page }) => {
  await open(page, '?level=3');
  const conductor = id('Conductor');
  await expect(page.locator(`[data-node="${conductor}"]`)).toHaveAttribute('data-shape', 'diamond');
  const core = f.nodes.find((n) => n.kind === 'core')!.id;
  await expect(page.locator(`[data-node="${core}"]`)).toHaveAttribute('data-shape', 'hero');
  const op = f.meta.operator_id!;
  await expect(page.locator(`[data-node="${op}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-node="${op}"]`)).toHaveAttribute('data-shape', 'operator');
  const opBox = (await page.locator(`[data-node="${op}"]`).boundingBox())!;
  for (const c of await page.locator('[data-container]').all()) expect(opBox.y + opBox.height, 'the operator is above every container').toBeLessThan((await c.boundingBox())!.y);
  for (const kind of ['agent', 'skill', 'connector', 'model', 'store', 'daemon', 'person']) {
    const shapes = await page.locator(`[data-layer="nodes"] [data-node][data-kind="${kind}"]`).evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-shape')))]);
    expect(shapes.length, kind).toBeGreaterThan(0);
    for (const s of shapes) expect(['card', 'compact'], kind).toContain(s);
  }
  const border = (cid: string) => page.locator(`[data-container="${cid}"]`).evaluate((el) => getComputedStyle(el).borderTopStyle);
  expect(await border('container:install')).toBe('dashed');
  expect(await border(`container:computer:${id('Agent box').slice(9)}`)).toBe('dashed');
  expect(await border('container:workspace')).toBe('solid');
});

test('W08-06: edge labels: at most 24 at level 3, none below 0.6 zoom', async ({ page }) => {
  await open(page, '?level=3');
  await settle(page);
  const pills = page.locator('[data-layer="labels"] .bp-pill');
  expect(await pills.count()).toBeLessThanOrEqual(24);
  expect(await pills.count()).toBeGreaterThan(0);
  const shown = () => page.locator('[data-layer="labels"]').evaluate((el) => getComputedStyle(el).display !== 'none');
  for (let i = 0; i < 12 && (await cam(page)).s >= 0.6; i++) {
    await page.keyboard.press('-');
    await settle(page);
  }
  expect((await cam(page)).s).toBeLessThan(0.6);
  expect(await shown()).toBe(false);
  for (let i = 0; i < 12 && (await cam(page)).s < 0.6; i++) {
    await page.keyboard.press('+');
    await settle(page);
  }
  expect(await shown()).toBe(true);
});

test('W08-08: focus blurs the dim layer with one filter, none on the related cards, none while panning', async ({ page }) => {
  await open(page, '?level=2');
  const rep = id('Rep');
  await page.locator(`[data-node="${rep}"]`).first().dispatchEvent('click');
  await expect(page.getByTestId('bp-svg')).toHaveAttribute('data-bp-dimmed', '');
  await expect.poll(() => page.getByTestId('bp-svg').evaluate((el) => getComputedStyle(el).filter)).toContain('blur(3px)');
  expect(await page.getByTestId('bp-svg').evaluate((el) => getComputedStyle(el).filter)).toContain('saturate(0.6)');
  // The related cards are crisp copies on top: no filter on them or above them.
  const clone = page.locator(`[data-clone-of="${rep}"]`);
  await expect(clone).toHaveCount(1);
  expect(await clone.evaluate((el) => [el, ...el.querySelectorAll('*')].every((e) => getComputedStyle(e).filter === 'none'))).toBe(true);
  const filtered = () => page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).filter !== 'none').length);
  expect(await filtered()).toBeLessThanOrEqual(2);
  // While the camera moves, the blur drops.
  const p = await ground(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 30, p.y + 10);
  await page.mouse.move(p.x + 60, p.y + 20);
  expect(await page.getByTestId('bp-svg').evaluate((el) => getComputedStyle(el).filter)).toBe('none');
  await page.mouse.up();
  await expect.poll(() => page.getByTestId('bp-svg').evaluate((el) => getComputedStyle(el).filter)).toContain('blur(3px)');
});

test('W08-12: the legend is one row that never wraps', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await open(page);
  const tops = await page.locator('[data-testid="bp-legend"] [data-slot="chip"]').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().top)))]);
  expect(tops).toHaveLength(1);
});

test('W08-13: a wheel pans and keeps the zoom; ctrl+wheel zooms about the cursor; the readout tracks the zoom', async ({ page }) => {
  await open(page, '?level=2');
  await settle(page);
  const p = await ground(page);
  await page.mouse.move(p.x + 200, p.y);
  const a = await cam(page);
  await page.mouse.wheel(30, 120);
  await expect.poll(async () => (await cam(page)).y).not.toBe(a.y);
  const b = await cam(page);
  expect(b.s).toBeCloseTo(a.s, 5);
  expect(b.y - a.y).toBeCloseTo(-120, 0);
  expect(b.x - a.x).toBeCloseTo(-30, 0);
  // ctrl+wheel: the world point under the cursor stays put within 2 px.
  const px = p.x + 200 - (await page.getByTestId('bp-canvas').boundingBox())!.x;
  const py = p.y - (await page.getByTestId('bp-canvas').boundingBox())!.y;
  const wx = (px - b.x) / b.s;
  const wy = (py - b.y) / b.s;
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -60);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await cam(page)).s).not.toBeCloseTo(b.s, 5);
  const c = await cam(page);
  expect(Math.abs(c.x + wx * c.s - px)).toBeLessThanOrEqual(2);
  expect(Math.abs(c.y + wy * c.s - py)).toBeLessThanOrEqual(2);
  await expect(page.getByTestId('bp-zoom-pct')).toHaveText(`${Math.round(c.s * 100)}%`);
  // The stack's buttons are 260 ms tweens; the readout follows them.
  await page.getByTestId('bp-zoom-in').click();
  await settle(page);
  const d = await cam(page);
  expect(d.s / c.s).toBeCloseTo(1.25, 2);
  await expect(page.getByTestId('bp-zoom-pct')).toHaveText(`${Math.round(d.s * 100)}%`);
  await page.getByTestId('bp-zoom-out').click();
  await settle(page);
  expect((await cam(page)).s / d.s).toBeCloseTo(0.8, 2);
});

test('W08-16: breadcrumb steps fly to and refocus their item', async ({ page }) => {
  await open(page, '?level=2');
  const rep = id('Rep');
  await page.locator(`[data-node="${rep}"]`).first().dispatchEvent('click');
  await expect(page.getByTestId('bp-path')).toBeVisible();
  await settle(page);
  const before = await cam(page);
  const sales = f.meta.groups.find((g) => g.label === 'Sales')!.id;
  await page.locator(`[data-path-step="${sales}"]`).click();
  await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(sales)}`));
  await expect.poll(async () => JSON.stringify(await cam(page))).not.toBe(JSON.stringify(before));
});

for (const ground of ['white', 'grey', 'black', 'dots'] as const) {
  test(`W08-06: level 1 on the ${ground} ground`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'fos-appearance', value: encodeURIComponent(JSON.stringify({ ground })), url: baseURL! }]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, '?level=1');
    await settle(page);
    await expect(page.getByTestId('bp-canvas')).toHaveScreenshot(`blueprint-level1-${ground}.png`, { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.02, mask: [page.getByTestId('bp-subline')] });
  });
}
