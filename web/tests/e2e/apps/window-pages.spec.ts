import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { win } from '../canvas/helpers';
import { gotoWork } from './helpers';

// P-12 (P-apps.md §6.2): each of the 15 module window pages mounts in a
// window at its min size, with no element past the window's edge (the
// window scrolls down; nothing pokes out sideways). An element inside its
// own sideways scroller or clip (a wide table) is left to that box, which is
// measured itself, as W03's fit probe does.

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, '../../../../desktop/backend-go/internal/founderos/modules/manifests');
type Page_ = { module: string; page: string; path: string; min: { w: number; h: number } };
const PAGES: Page_[] = readdirSync(DIR).flatMap((f) => {
  const m = JSON.parse(readFileSync(join(DIR, f), 'utf8')) as { id: string; routes: { path: string }[]; windows: { kind: string; page: string; min: { w: number; h: number } }[] };
  const plain = m.routes.map((r) => r.path).filter((p) => !p.includes('$'));
  return m.windows.filter((w) => w.kind === 'module').map((w) => ({ module: m.id, page: w.page, min: w.min, path: plain.find((p) => p.split('/').pop() === w.page) ?? plain[0] }));
});

test('there are 15 module window pages', () => expect(PAGES).toHaveLength(15));

for (const p of PAGES) {
  test.describe(`${p.module}:${p.page}`, () => {
    const W = win('module', { x: 40, y: 40, w: p.min.w, h: p.min.h, ref: { type: 'module_page', id: `${p.module}:${p.page}` }, props: { path: p.path }, title: p.page });
    test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [W] }) });

    test(`mounts at ${p.min.w}x${p.min.h} with nothing past the window's edge`, async ({ page }) => {
      await gotoWork(page);
      const root = page.locator(`[data-module-window="${p.module}:${p.page}"]`);
      await expect(root).toBeVisible();
      await expect(root.locator('[data-module], [data-testid="bp-ask"]').first()).toBeAttached();
      await expect(root.locator('[data-testid="window-skeleton"]')).toHaveCount(0);
      await page.waitForTimeout(500);
      const past = await root.evaluate((el) => {
        const out: string[] = [];
        const box = el.getBoundingClientRect();
        for (const n of el.querySelectorAll<HTMLElement>('*')) {
          const r = n.getBoundingClientRect();
          // Empty boxes and screen-reader-only text (1 px, parked off screen) take no room.
          if (r.width <= 1 || r.height <= 1) continue;
          const cs = getComputedStyle(n);
          if (cs.visibility === 'hidden' || cs.position === 'fixed') continue;
          // Inside its own sideways scroller or clip (a wide table), an element is that box's business:
          // the box itself is measured.
          let clipped = false;
          for (let a = n.parentElement; a && a !== el; a = a.parentElement) {
            const ox = getComputedStyle(a).overflowX;
            if (ox !== 'visible') {
              clipped = true;
              break;
            }
          }
          if (clipped) continue;
          const bound = box;
          if (r.right > bound.right + 1 || r.left < bound.left - 1) out.push(`${n.tagName.toLowerCase()}${n.dataset.testid ? `[${n.dataset.testid}]` : ''} ${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(bound.left)}..${Math.round(bound.right)}`);
        }
        return out;
      });
      expect(past, past.slice(0, 8).join('\n')).toEqual([]);
    });
  });
}
