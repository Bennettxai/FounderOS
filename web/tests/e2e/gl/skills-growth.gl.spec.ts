import { expect, test } from '../fixtures';
import { instrument, longTasks, requireChrome, resetLong } from './gl-helpers';
import { easeRef, liveFor, openSkillsGl, sample, setTime, treeApi } from './skills-page-gl';
import { withExtraSkill } from '../mocks/skills';
import type { GraphPayload } from '../../../src/graph/types';

/**
 * W07-09 and W07-10: growth, live (§5.6). The mock sends `skills.created`
 * and serves one more skill; the stage diffs the payload (no event payload
 * is trusted for geometry). Sampled on the frozen clock (kgTime) against the
 * browser's own evaluation of the motion tokens, within 0.02.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off' });

const T0 = 5000;

test.describe('a new leaf', () => {
  const live = liveFor(79);
  test.use({ apiOptions: treeApi(79, { live }) });

  test('the twig draws over 600 ms, the leaf pops at +360 (spring, 420 ms) with a ring burst r to 5r and 0.6 to 0 (700 ms, --ease-enter)', async ({ page }) => {
    await openSkillsGl(page, '?kgTime=0');
    await setTime(page, T0);
    const before = live.payload;
    live.push([{ type: 'skills.created', data: { slug: 'grow-one', domain: 'Design', group: 'Brand' } }], withExtraSkill(before, 'grow-one', 'Design', 'Brand'));
    await page.waitForFunction(() => window.__skillsTree!.ids().includes('leaf:grow-one'), null, { timeout: 10_000 });
    const id = 'leaf:grow-one';
    for (const t of [0, 60, 150, 300, 359, 361, 420, 500, 600, 700, 780, 900, 1060, 1200]) {
      await setTime(page, T0 + t);
      const s = (await sample(page, id))!;
      const twig = await easeRef(page, '--ease', t / 600);
      expect(s.twig, `twig at ${t}`).toBeCloseTo(twig, 1);
      expect(Math.abs(s.twig - twig), `twig at ${t}`).toBeLessThanOrEqual(0.02);
      const pop = t < 360 ? 0 : await easeRef(page, '--ease-spring', (t - 360) / 420);
      expect(Math.abs(s.scale - pop), `scale at ${t}`).toBeLessThanOrEqual(0.02);
      expect(Math.abs(s.alpha - pop), `alpha at ${t}`).toBeLessThanOrEqual(0.02);
      const b = (t - 360) / 700;
      if (b >= 0 && b <= 1) {
        const e = await easeRef(page, '--ease-enter', b);
        expect(Math.abs(s.burstR / s.r - (1 + 4 * e)) / 4, `burst radius at ${t}`).toBeLessThanOrEqual(0.02);
        expect(Math.abs(s.burstA - 0.6 * (1 - e)), `burst alpha at ${t}`).toBeLessThanOrEqual(0.02);
      } else {
        expect(s.burstA, `no burst at ${t}`).toBe(0);
      }
    }
    // The core's count ticks and the newest line updates.
    await expect(page.getByTestId('skills-orb-count')).toHaveAttribute('data-value', '80');
    await expect(page.getByTestId('skills-orb-newest')).toContainText('grow-one');
  });
});

test.describe('fifteen at once', () => {
  const live = liveFor(79);
  test.use({ apiOptions: treeApi(79, { live }) });

  test('15 additions in 1 s run at most 3 at once and settle within 4 s; 0 long tasks', async ({ page }) => {
    await instrument(page);
    await openSkillsGl(page);
    await page.waitForTimeout(1600);
    await resetLong(page);
    let next: GraphPayload = live.payload;
    const slugs = Array.from({ length: 15 }, (_, k) => `grow-${k}`);
    for (const s of slugs) next = withExtraSkill(next, s, ['Content', 'Engineering', 'Revenue'][slugs.indexOf(s) % 3], 'Scripts');
    const t0 = Date.now();
    live.push(slugs.map((s) => ({ type: 'skills.created', data: { slug: s } })), next);
    await page.waitForFunction(() => window.__skillsTree!.ids().includes('leaf:grow-14'), null, { timeout: 10_000 });
    let maxRunning = 0;
    for (;;) {
      const g = await page.evaluate(() => window.__skillsTree!.growing());
      maxRunning = Math.max(maxRunning, g.running);
      if (g.running === 0 && g.pending === 0) break;
      if (Date.now() - t0 > 8000) break;
      await page.waitForTimeout(40);
    }
    const settledMs = Date.now() - t0;
    expect(maxRunning).toBeLessThanOrEqual(3);
    expect(settledMs).toBeLessThanOrEqual(4000);
    for (const s of slugs) expect((await sample(page, `leaf:${s}`))!.alpha, s).toBeCloseTo(1, 1);
    await expect(page.getByTestId('skills-orb-count')).toHaveAttribute('data-value', '94');
    expect(await longTasks(page)).toEqual([]);
  });
});

test.describe('archive, restore and move (W07-10)', () => {
  const live = liveFor(79);
  test.use({ apiOptions: treeApi(79, { live }) });

  test('archive shrinks out (320 ms), restore pops back without a burst, move travels (720 ms)', async ({ page }) => {
    await openSkillsGl(page, '?kgTime=0');
    await setTime(page, T0);
    const base = live.payload;
    const victim = base.nodes.find((n) => n.kind === 'skill' && n.data.domain === 'Finance')!;
    const slug = String(victim.data.slug);
    const id = `leaf:${slug}`;
    // Archive.
    live.push([{ type: 'skills.archived', data: { slug, domain: 'Finance', group: String(victim.data.group_name) } }], { ...base, nodes: base.nodes.filter((n) => !(n.kind === 'skill' && n.data.slug === slug)), meta: { ...base.meta, content_key: 'archived' } });
    await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-leaves', '78', { timeout: 10_000 });
    // The leaf shrinks out over 320 ms on --ease (alpha and scale 1 to 0).
    for (const t of [40, 80, 160, 240]) {
      await setTime(page, T0 + t);
      const mid = (await sample(page, id))!;
      const e = await easeRef(page, '--ease', t / 320);
      expect(Math.abs(mid.alpha - (1 - e)), `alpha at ${t}`).toBeLessThanOrEqual(0.02);
      expect(Math.abs(mid.scale - (1 - e)), `scale at ${t}`).toBeLessThanOrEqual(0.02);
    }
    await setTime(page, T0 + 330);
    expect((await sample(page, id))?.alpha ?? 0).toBeLessThanOrEqual(0.02);
    // Past the shrink, the ghost leaves the scene.
    await page.waitForFunction((i) => !window.__skillsTree!.ids().includes(i), id, { timeout: 5_000 });
    // Restore: the same as a new leaf, without the ring burst.
    await setTime(page, T0 + 2000);
    await page.waitForTimeout(500);
    live.push([{ type: 'skills.restored', data: { slug } }], { ...base, meta: { ...base.meta, content_key: 'restored' } });
    await page.waitForFunction((s) => window.__skillsTree!.ids().includes(`leaf:${s}`) && document.querySelector('[data-testid="skills-stage"]')?.getAttribute('data-leaves') === '79', slug, { timeout: 10_000 });
    for (const t of [400, 600, 900]) {
      await setTime(page, T0 + 2000 + t);
      expect((await sample(page, id))!.burstA, `no burst at ${t}`).toBe(0);
    }
    await setTime(page, T0 + 2000 + 800);
    expect((await sample(page, id))!.scale).toBeCloseTo(1, 1);
    // Move: Finance to Revenue's group; the leaf travels for 720 ms.
    await setTime(page, T0 + 5000);
    await page.waitForTimeout(400);
    const from = await page.evaluate((i) => window.__skillsTree!.positions()[i], id);
    const moved = structuredClone(base);
    for (const n of moved.nodes) if (n.kind === 'skill' && n.data.slug === slug) Object.assign(n.data, { domain: 'Revenue', group_name: 'Offers', group: 'Revenue/Offers' });
    moved.meta = { ...moved.meta, content_key: 'moved' };
    live.push([{ type: 'skills.moved', data: { slug, from: { domain: 'Finance', group: String(victim.data.group_name) }, to: { domain: 'Revenue', group: 'Offers' } } }], moved);
    await page.waitForFunction(([i, x]) => window.__skillsTree!.positions()[i]?.[0] !== x, [id, from[0]] as const, { timeout: 10_000 });
    const to = await page.evaluate((i) => window.__skillsTree!.positions()[i], id);
    expect(Math.hypot(to[0] - from[0], to[1] - from[1])).toBeGreaterThan(20);
    // Halfway (360 ms) it is between the two places; at 720 ms it has arrived.
    await setTime(page, T0 + 5000 + 360);
    const half = (await sample(page, id))!;
    const along = ((half.x - from[0]) * (to[0] - from[0]) + (half.y - from[1]) * (to[1] - from[1])) / ((to[0] - from[0]) ** 2 + (to[1] - from[1]) ** 2);
    expect(along).toBeGreaterThan(0.2);
    expect(along).toBeLessThan(0.98);
    await setTime(page, T0 + 5000 + 720);
    const end = (await sample(page, id))!;
    expect(Math.hypot(end.x - to[0], end.y - to[1])).toBeLessThanOrEqual(1);
  });
});
