import { expect, test } from './fixtures';
import { buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * L-W06-2 (kit v1.1.0): W06-27's department tints, W07-05's domain tints and
 * W08-06's kind tints. --kg-dept-1 to -8 are eight different colours, and
 * Blueprint's stores and daemons have tints of their own (--chart-7 and
 * --chart-8, no longer --kg-synapse and --kg-tool), on every ground and
 * accent.
 */
const GROUNDS = ['grey', 'white', 'black', 'dots'] as const;
const ACCENTS = [null, 'lime', 'ember', 'mint'] as const;
const KINDS = ['core', 'group', 'department', 'agent', 'skill', 'person', 'connector', 'model', 'computer', 'store', 'daemon'];

test.use({ apiOptions: withBlueprint({ graph: buildBlueprint() }) });

test('department and kind tints 7 and 8 are their own colours', async ({ page }) => {
  // The Blueprint screen, so its stylesheet (the kind tints) is loaded.
  await page.goto('/blueprint');
  await expect(page.getByTestId('bp-canvas')).toBeVisible({ timeout: 20_000 });
  for (const ground of GROUNDS) {
    for (const accent of ACCENTS) {
      const r = await page.evaluate(
        ({ ground, accent, kinds }) => {
          const h = document.documentElement;
          h.setAttribute('data-ground', ground);
          if (accent) h.setAttribute('data-accent', accent);
          else h.removeAttribute('data-accent');
          const bp = document.querySelector('.bp-screen')!;
          const resolve = (host: Element, v: string) => {
            const s = document.createElement('span');
            s.style.color = `var(${v})`;
            host.appendChild(s);
            const c = getComputedStyle(s).color;
            s.remove();
            return c;
          };
          const dept = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => resolve(bp, `--kg-dept-${n}`));
          const kind = Object.fromEntries(kinds.map((k) => [k, resolve(bp, `--bp-k-${k}`)]));
          const chart = [7, 8].map((n) => resolve(bp, `--chart-${n}`));
          return { dept, kind, chart };
        },
        { ground, accent, kinds: KINDS },
      );
      const at = `${ground}/${accent ?? 'default'}`;
      expect(new Set(r.dept).size, `${at}: eight department tints ${r.dept.join(' | ')}`).toBe(8);
      expect(r.dept.slice(6), `${at}: slots 7 and 8 are --chart-7 and --chart-8`).toEqual(r.chart);
      expect([r.kind.store, r.kind.daemon], `${at}: stores and daemons`).toEqual(r.chart);
      for (const k of KINDS.filter((x) => x !== 'store' && x !== 'daemon' && x !== 'group')) {
        expect(r.kind[k], `${at}: ${k} differs from store`).not.toBe(r.kind.store);
        expect(r.kind[k], `${at}: ${k} differs from daemon`).not.toBe(r.kind.daemon);
      }
    }
  }
});
