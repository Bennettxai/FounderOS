import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { labOptions } from './lab-helpers';
import { labWorld } from './mocks/lab';

/**
 * W10-04 and W10-06: the two parity widgets on Today, each a 302 x 420 kit
 * `NarrativeCard` with its title top left and its caption at the bottom. The
 * creator network is the kit's `Network3D`, the breakouts chart the kit's
 * `Scatter` with the L-W10-2 additions; each drawing is one tab stop, its keys
 * walk the view model's order, and the summary is its accessible text.
 */
const SRC1 = '00000000-0000-4000-8001-000000000010';
const NET_SUMMARY = /12 tracked creators, \d+ with breakouts in the last 30 days\. Linked when they covered the same launch or share a topic; the \d+ strongest links are drawn\. Most breakouts: @creator1 \(3\)\./;
const CHART_SUMMARY = "42 posts from the last 14 days by age and ratio to their creator's normal. 8 broke out this week, 6 the week before. Highest: @creator1 at 6.2x.";

/** The breakouts plot: the kit Scatter's svg, the card's one tab stop. */
const plotOf = (page: Page) => page.getByTestId('chart-card').getByTestId('chart-slot').locator('svg[role="img"]');
/** The title line of the kit chart's tooltip (the point under the pointer or the keys). */
const tipOf = (page: Page) => page.getByTestId('chart-slot').locator('[data-slot="chart-tooltip"] > div').first();

async function card(page: Page, id: string) {
  const c = page.getByTestId(id);
  await expect(c).toBeVisible();
  const b = (await c.boundingBox())!;
  return { c, b };
}

for (const scheme of ['dark', 'light'] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ apiOptions: labOptions(), colorScheme: scheme, viewport: { width: 1440, height: 900 } });

    test(`network: the card, its summary and caption, arrow keys, Enter opens breakouts by creator (${scheme})`, async ({ page }) => {
      await page.goto('/lab');
      const { c, b } = await card(page, 'network-card');
      expect([Math.round(b.width), Math.round(b.height)]).toEqual([302, 420]);
      await expect(c.getByText('Creator network', { exact: true })).toBeVisible();
      const slot = c.getByTestId('network-slot');
      await expect(slot).toHaveAttribute('data-slot', 'network-3d');
      await expect(slot).toHaveAttribute('aria-label', new RegExp(`^Creator network\\. ${NET_SUMMARY.source} Arrow keys move through 12 nodes, Enter opens one\\.$`));
      await expect(slot.locator('p.sr-only')).toHaveText(new RegExp(`^${NET_SUMMARY.source}$`));
      await expect(slot.locator('canvas')).toHaveCount(1);
      // One tab stop in the drawing.
      await expect(c.getByTestId('network-stage').locator('[tabindex]:not([tabindex="-1"])')).toHaveCount(1);
      await expect(c.getByTestId('network-brief')).toHaveText('Gemini 4 opened a window 30 hours ago; 2 tracked creators covered it, first looks broke out.');
      // Arrows move through creators by breakouts (the kit names the current one), Enter opens Breakouts by that creator.
      await slot.focus();
      await page.keyboard.press('ArrowDown');
      await expect(slot).toHaveAttribute('aria-label', '@creator1: 3 breakouts in 30 days. Enter opens it.');
      await page.keyboard.press('ArrowDown');
      await expect(slot).toHaveAttribute('aria-label', /^@creator\d+: 3 breakouts in 30 days\. Enter opens it\.$/);
      await expect(slot).not.toHaveAttribute('aria-label', /^@creator1:/);
      await page.keyboard.press('ArrowUp');
      await expect(slot).toHaveAttribute('aria-label', '@creator1: 3 breakouts in 30 days. Enter opens it.');
      await page.keyboard.press('Enter');
      await expect.poll(() => new URL(page.url()).pathname).toBe('/lab/breakouts');
      expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ creator: SRC1, days: '30' });
    });

    test(`breakouts: the card, its summary, Left and Right through breakouts by age, Enter opens the post (${scheme})`, async ({ page }) => {
      await page.goto('/lab');
      const { c, b } = await card(page, 'chart-card');
      expect([Math.round(b.width), Math.round(b.height)]).toEqual([302, 420]);
      await expect(c.getByText('Breakouts', { exact: true })).toBeVisible();
      const plot = plotOf(page);
      await expect(plot).toHaveAttribute('aria-label', CHART_SUMMARY);
      // One tab stop in the drawing.
      await expect(c.getByTestId('chart-slot').locator('[tabindex]:not([tabindex="-1"])')).toHaveCount(1);
      await plot.focus();
      await page.keyboard.press('ArrowRight');
      const tip = tipOf(page);
      await expect(tip).toHaveText(/^@creator\d+: \d+\.\dx at 13d$/);
      const first = (await tip.innerText()).trim();
      await page.keyboard.press('ArrowRight');
      await expect(tip).not.toHaveText(first);
      await page.keyboard.press('ArrowLeft');
      await expect(tip).toHaveText(first);
      await page.keyboard.press('End');
      await expect(tip).toHaveText(/ at 1d$/);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/lab\?post=[0-9a-f-]{36}$/);
      await expect(page.getByTestId('sheet-post')).toBeVisible();
    });

    test(`breakouts: log guides, 7-day band, glow on this week's breakouts, hover reads handle, ratio and age (${scheme})`, async ({ page }) => {
      await page.goto('/lab');
      const plot = plotOf(page);
      await expect(plot).toBeVisible();
      const g = await plot.evaluate((svg) => {
        const num = (el: Element | null | undefined, a: string) => Number(el?.getAttribute(a));
        const tick = (label: string) => [...svg.querySelectorAll('text')].find((t) => t.textContent === label)?.parentElement?.querySelector('line');
        const guides = [...svg.querySelectorAll('[data-slot="scatter-guide"]')].map((el) => {
          const line = el.querySelector('line')!;
          return { label: el.querySelector('text')?.textContent, y: num(line, 'y1'), stroke: line.getAttribute('stroke'), dashed: line.hasAttribute('stroke-dasharray') };
        });
        const band = svg.querySelector('[data-slot="scatter-band"] rect');
        const levels: Record<string, number> = {};
        for (const p of svg.querySelectorAll('g[data-level]')) levels[p.getAttribute('data-level')!] = (levels[p.getAttribute('data-level')!] ?? 0) + 1;
        const cx = (level: string) => [...svg.querySelectorAll(`g[data-level="${level}"]`)].map((p) => num(p.lastElementChild, 'cx'));
        return {
          guides,
          ticks: { ago14: num(tick('14d ago'), 'x1'), d7: num(tick('7d'), 'x1'), now: num(tick('now'), 'x1') },
          band: { x: num(band, 'x'), w: num(band, 'width'), label: svg.querySelector('[data-slot="scatter-band"] text')?.textContent },
          levels,
          glowX: cx('glow'),
          glowHalos: svg.querySelectorAll('g[data-level="glow"] circle').length,
        };
      });
      // Guides at 0.1, 0.3, 1, 3 and 10 (the view's domain); 1x and 3x in ink, 3x (the breakout bar) dashed.
      expect(g.guides.map((x) => [x.label, x.stroke, x.dashed])).toEqual([
        ['0.1x', 'var(--g-muted)', false],
        ['0.3x', 'var(--g-muted)', false],
        ['1x', 'var(--g-ink)', false],
        ['3x', 'var(--g-ink)', true],
        ['10x', 'var(--g-muted)', false],
      ]);
      // A log scale: each decade the same height, 0.3 at log10(3) of the way from 0.1 to 1.
      const [y01, y03, y1, , y10] = g.guides.map((x) => x.y);
      expect(Math.abs(y01 - y1 - (y1 - y10))).toBeLessThan(1);
      expect((y01 - y03) / (y01 - y1)).toBeCloseTo(Math.log10(3), 2);
      // x runs from 14d ago on the left to now on the right; the last 7 days are shaded as the open window.
      expect(g.ticks.ago14).toBeLessThan(g.ticks.d7);
      expect(g.ticks.d7).toBeLessThan(g.ticks.now);
      expect(Math.abs(g.band.x - g.ticks.d7)).toBeLessThan(1);
      expect(Math.abs(g.band.x + g.band.w - g.ticks.now)).toBeLessThan(1);
      expect(g.band.label).toBe('Last 7 days');
      // Three passes: the field, the breakouts, this week's breakouts glowing, all of them inside the window.
      expect(g.levels).toEqual({ field: 28, emphasized: 6, glow: 8 });
      expect(g.glowHalos).toBe(16);
      for (const x of g.glowX) expect(x).toBeGreaterThanOrEqual(g.band.x - 0.5);
      // Hover reads "{handle}: {ratio} at {age}".
      const dot = plot.locator('g[data-level="glow"] > circle:last-child').first();
      const b = (await dot.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await expect(tipOf(page)).toHaveText(/^@creator\d+: \d+(\.\d)?x at [0-7]d$/);
    });
  });
}

test.describe('the network pauses', () => {
  test.use({ apiOptions: labOptions(), viewport: { width: 1440, height: 900 } });
  test('turns with nothing on it; pauses on hover, on keyboard focus and in a hidden tab', async ({ page }) => {
    await page.goto('/lab');
    const summary = page.getByTestId('network-stage');
    await expect(summary).toHaveAttribute('data-turning', 'true');
    await page.getByTestId('network-slot').hover();
    await expect(summary).toHaveAttribute('data-turning', 'false');
    await page.mouse.move(5, 5);
    await expect(summary).toHaveAttribute('data-turning', 'true');
    await page.getByTestId('network-slot').focus();
    await expect(summary).toHaveAttribute('data-turning', 'false');
    await page.getByTestId('network-slot').blur();
    await expect(summary).toHaveAttribute('data-turning', 'true');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(summary).toHaveAttribute('data-turning', 'false');
  });

  test('pauses offscreen', async ({ page }) => {
    await page.goto('/lab');
    const summary = page.getByTestId('network-stage');
    await expect(summary).toHaveAttribute('data-turning', 'true');
    await page.getByTestId('pipeline').scrollIntoViewIfNeeded();
    await expect(summary).toHaveAttribute('data-turning', 'false');
  });
});

test.describe('states inside the cards', () => {
  test.describe('no tracked creators, no judged posts', () => {
    test.use({ apiOptions: labOptions({ world: 'fresh' }) });
    test('No tracked creators yet with Add creators; No judged posts with Schedule runs', async ({ page }) => {
      await page.goto('/lab');
      const net = page.getByTestId('network-card');
      await expect(net).toHaveAttribute('data-state', 'empty');
      await expect(net).toContainText('No tracked creators yet.');
      await net.getByTestId('network-action').click();
      await expect(page).toHaveURL(/setup=sources/);
      await page.goto('/lab');
      const chart = page.getByTestId('chart-card');
      await expect(chart).toContainText('No judged posts from your creators in the last 14 days.');
      await chart.getByTestId('chart-action').click();
      await expect(page).toHaveURL(/setup=schedule/);
    });
  });
  test.describe('not configured', () => {
    test.use({ apiOptions: { connections: 'not_set_up' } });
    test('each card keeps its size with the Not configured chip and a Set up link', async ({ page }) => {
      await page.goto('/lab');
      for (const id of ['network-card', 'chart-card']) {
        const { c, b } = await card(page, id);
        expect([Math.round(b.width), Math.round(b.height)]).toEqual([302, 420]);
        await expect(c.getByText('Not configured')).toBeVisible();
        await expect(c.locator('a[href*="/connections"]')).toBeVisible();
        expect(await c.innerText()).not.toMatch(/\d/);
      }
    });
  });
});

test.describe('the network on the kit (Network3D)', () => {
  test.use({ apiOptions: labOptions(), viewport: { width: 1440, height: 900 } });
  // The kit's canvas itself (the card's mesh drifts under it, so a screenshot of the stage would always change).
  const shot = (page: Page) => frameOf(page);

  test('it turns; hovering pauses it and the frame holds still; a drag turns it by hand', async ({ page }) => {
    await page.goto('/lab');
    const stage = page.getByTestId('network-stage');
    await expect.poll(() => stage.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
    await page.waitForTimeout(800);
    const a = await shot(page);
    await page.waitForTimeout(700);
    const b = await shot(page);
    expect(a === b, 'the network turns').toBe(false);
    // Hover a corner of the stage (no node there): it pauses, and once the hover settles no frame changes.
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + 6, box.y + 6);
    await expect(stage).toHaveAttribute('data-turning', 'false');
    await page.waitForTimeout(800);
    const c = await shot(page);
    await page.waitForTimeout(700);
    const d = await shot(page);
    expect(c === d, 'paused: the same frame').toBe(true);
    // A drag turns it.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height - 10, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const e = await shot(page);
    expect(e === d, 'the drag turned it').toBe(false);
  });
});

/** The network's current frame: the kit canvas's pixels. */
const frameOf = (page: Page) => page.getByTestId('network-slot').locator('canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL());

/** Network3D's still camera (its initialYaw 0.6 and initialPitch -0.32) and projection: where each creator sits under reduced motion. */
function stillPositions(w: number, h: number) {
  const nodes = (labWorld('full') as unknown as { pages: { today: { hero_graphs: { network: { nodes: { id: string; size: number; x: number; y: number; z: number }[] } } } } }).pages.today.hero_graphs.network.nodes;
  const [yaw, pitch, dist] = [0.6, -0.32, 3.2];
  const R = Math.min(w * 0.4, h * 0.36);
  return nodes.map((n) => {
    const x1 = n.x * Math.cos(yaw) + n.z * Math.sin(yaw);
    const z1 = -n.x * Math.sin(yaw) + n.z * Math.cos(yaw);
    const y2 = n.y * Math.cos(pitch) - z1 * Math.sin(pitch);
    const z2 = n.y * Math.sin(pitch) + z1 * Math.cos(pitch);
    const k = dist / Math.max(0.6, dist - z2);
    return { id: n.id, size: n.size, x: w / 2 + x1 * R * k, y: h / 2 + y2 * R * k, d: (z2 + 1) / 2 };
  });
}

test.describe('the network under reduced motion', () => {
  test.use({ apiOptions: labOptions(), reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  test('one still frame', async ({ page }) => {
    await page.goto('/lab');
    const stage = page.getByTestId('network-stage');
    await expect(stage).toHaveAttribute('data-turning', 'false');
    await expect.poll(() => stage.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
    await page.waitForTimeout(800);
    const a = await frameOf(page);
    await page.waitForTimeout(800);
    const b = await frameOf(page);
    expect(a === b).toBe(true);
  });

  test('pointing at a creator names it; clicking it opens Breakouts by that creator', async ({ page, api }) => {
    await page.goto('/lab');
    const slot = page.getByTestId('network-slot');
    await expect.poll(() => slot.locator('canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
    const box = (await slot.boundingBox())!;
    // The creator with the most room round it (so no other node is nearer the pointer), among the front half.
    const P = stillPositions(Math.round(box.width), Math.round(box.height));
    const room = (p: (typeof P)[number]) => Math.min(...P.filter((q) => q !== p).map((q) => Math.hypot(q.x - p.x, q.y - p.y)));
    const target = P.filter((p) => p.d > 0.5 && p.size > 0).sort((a, b) => room(b) - room(a))[0];
    const before = await frameOf(page);
    await page.mouse.move(box.x + target.x, box.y + target.y);
    // Its name is drawn over it (the frame changes; nothing else moves under reduced motion).
    await expect.poll(async () => (await frameOf(page)) === before).toBe(false);
    // A press and release, as a hand does it.
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/lab/breakouts');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ creator: target.id, days: '30' });
    await expect.poll(() => api.calls.some((c) => c.url.pathname.endsWith('/pages/breakouts') && c.url.searchParams.get('creator') === target.id)).toBe(true);
  });
});
