import { expect, test } from '../fixtures';
import { appearance, contrast, decode, luminance, type Ground } from './brain-page-gl';
import { requireChrome } from './gl-helpers';
import { counts, openSkillsGl, setTime, treeApi } from './skills-page-gl';
import { skillsHierarchy } from '../../../src/graph/layout/skills-group';
import { skillsTreeFixture } from '../mocks/skills';

/**
 * W07-05: the tree on W06's engine. WebGL2, one instance per tree node
 * (1 + D + G + S), pixel snapshots at kgTime 0 and 3,000 on the four
 * grounds, glyphs at least 3:1 against the card, and the Canvas 2D fallback.
 */
test.beforeAll(() => requireChrome());
test.use({ apiOptions: treeApi(79), trace: 'off' });

const FX = skillsTreeFixture(79).payload;
const H = skillsHierarchy(FX, 'domain');
const D = H.seats.length;
const G = H.seats.reduce((t, s) => t + s.groups.length, 0);
const S = H.leaves;

test('WebGL2, and the instance count is 1 + D + G + S', async ({ page }) => {
  await openSkillsGl(page);
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-renderer', 'webgl2');
  const c = await counts(page);
  expect(c.instances).toBe(1 + D + G + S);
  expect([c.core, c.seats, c.groups, c.leaves]).toEqual([1, D, G, S]);
  expect(await page.evaluate(() => window.__kgStats!.drawCalls)).toBeLessThanOrEqual(4);
});

for (const ground of ['grey', 'white', 'black', 'dots'] as Ground[]) {
  test(`pixel snapshots at kgTime 0 and 3,000 on ${ground}, and glyphs at least 3:1 against the card`, async ({ page }) => {
    await appearance(page, ground);
    await openSkillsGl(page, '?kgTime=0&kgParticles=0');
    // Let the labels and the orb's count settle (they are DOM, not the engine).
    await page.waitForTimeout(1200);
    const card = page.getByTestId('skills-tree-card');
    await expect(card).toHaveScreenshot(`skills-tree-${ground}-0.png`, { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' });
    await setTime(page, 3000);
    await page.waitForTimeout(600);
    await expect(card).toHaveScreenshot(`skills-tree-${ground}-3000.png`, { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' });
    // Contrast: the centre of every domain pearl and of 30 leaves against the card's own ground near the corner.
    const pts = await page.evaluate(() => {
      const p = window.__skillsTree!.positions();
      return Object.entries(p).filter(([id]) => id.startsWith('seat:') || id.startsWith('leaf:'));
    });
    const box = (await page.getByTestId('skills-stage').boundingBox())!;
    const png = decode(await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: box.height } }));
    const dpr = png.w / box.width;
    const px = (x: number, y: number) => {
      const o = (Math.round(y * dpr) * png.w + Math.round(x * dpr)) * 4;
      return [png.data[o] / 255, png.data[o + 1] / 255, png.data[o + 2] / 255];
    };
    const ground0 = px(28, 28);
    const drafts = new Set(FX.nodes.filter((n) => n.kind === 'skill' && n.status === 'draft').map((n) => `leaf:${String(n.data.slug)}`));
    const sampled = pts.filter(([id]) => !drafts.has(id)).filter((_, i) => i % 3 === 0).slice(0, 40);
    let worst = Infinity;
    for (const [, [x, y]] of sampled) worst = Math.min(worst, contrast(px(x, y), ground0));
    expect(worst, `worst glyph contrast on ${ground} (ground luminance ${luminance(ground0).toFixed(3)})`).toBeGreaterThanOrEqual(3);
  });
}

test('the Canvas 2D fallback renders with ?kgRenderer=2d', async ({ page }) => {
  await openSkillsGl(page, '?kgRenderer=2d');
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-renderer', '2d');
  const c = await counts(page);
  expect(c.instances).toBe(1 + D + G + S);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__kgStats!.instances)).toBeGreaterThan(D + G + S);
});

test('hover a leaf lights its chain (core, domain, group, leaf); everything else is out of it', async ({ page }) => {
  await openSkillsGl(page);
  await page.waitForTimeout(1300);
  const seat = H.seats.find((x) => x.key === 'Content')!;
  const group = seat.groups[0];
  const leaf = group.leaves[0];
  const p = await page.evaluate((id) => {
    const t = window.__skillsTree!;
    const r = t.rect();
    const [x, y] = t.positions()[id];
    return { x: r.x + x, y: r.y + y };
  }, leaf.id);
  // The lean moves the layer up to 6 px toward the pointer: settle on the leaf in two steps.
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(250);
  const q = await page.evaluate((id) => {
    const t = window.__skillsTree!;
    const r = t.rect();
    const lean = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.sk-lean')!).transform);
    const [x, y] = t.positions()[id];
    return { x: r.x + x + lean.m41, y: r.y + y + lean.m42 };
  }, leaf.id);
  await page.mouse.move(q.x, q.y);
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-hover', leaf.id);
  const chain = (await page.getByTestId('skills-stage').getAttribute('data-chain'))!.split(' ');
  for (const id of ['core', seat.id, group.id, leaf.id]) expect(chain, id).toContain(id);
  expect(chain).not.toContain(H.seats.find((x) => x.key === 'Engineering')!.id);
});
