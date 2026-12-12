/**
 * Frost scope (W03-01), every route, on all four grounds, at rest: every
 * element whose computed backdrop-filter isn't `none` must be the top bar, the
 * dock, a sticky or fixed chrome bar, the scrim, inside a popup, or carry the
 * kit's frost opt-in; and there are at most 3 of them (or the route's
 * budgets.json entry). On Connections and Home the layers composited for
 * BackdropFilter are counted too (CDP LayerTree). On the Dots ground the
 * luminance spread inside each card's empty area must stay at or below what
 * today's frosted cards measure (baselines.json), so the dots stay hidden once
 * L-W03-1 takes the frost off.
 *
 * Every route fails today (75 frosted on Connections): the failures wait on
 * L-W03-1 and sit in known-failures.json.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { budget, frostAllowedOn } from './budgets';
import { ALL_GROUNDS, open } from './harness';
import { cardSpread, readBaselines, writeBaselines } from './probes/dots';
import { RESULTS_DIR, flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES } from './routes';

/** Routes whose composited layers are counted (research 05 §1.1's census). */
const LAYER_ROUTES = new Set(['/connections', '/']);

async function backdropLayers(page: Page): Promise<{ layers: number; backdrop: number }> {
  const cdp = await page.context().newCDPSession(page);
  let layers: { layerId: string }[] = [];
  cdp.on('LayerTree.layerTreeDidChange', (e) => {
    if (e.layers) layers = e.layers;
  });
  await cdp.send('LayerTree.enable');
  // the tree is sent on the next commit: nudge one
  await page.evaluate(() => {
    window.scrollBy(0, 1);
    requestAnimationFrame(() => window.scrollBy(0, -1));
  });
  await page.waitForTimeout(800);
  let backdrop = 0;
  for (const l of layers) {
    try {
      const r = await cdp.send('LayerTree.compositingReasons', { layerId: l.layerId });
      if ((r.compositingReasonIds ?? r.compositingReasons ?? []).some((x: string) => /backdrop/i.test(x))) backdrop++;
    } catch {
      /* the layer went away */
    }
  }
  await cdp.send('LayerTree.disable').catch(() => undefined);
  await cdp.detach().catch(() => undefined);
  return { layers: layers.length, backdrop };
}

for (const route of PROBED_ROUTES) {
  for (const mode of ALL_GROUNDS) {
    test(`${route.pattern} · ${mode} · frost scope`, async ({ page }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const scope = await page.evaluate((extra) => window.__vis.frostScope(extra), frostAllowedOn(route.pattern));
      const max = budget(route.pattern, 'frostedAtRest');
      const findings: Finding[] = [];
      const measures: Record<string, unknown> = { frosted: scope.count, outsideAllowed: scope.outside.length, budget: max };
      if (scope.outside.length || scope.count > max) {
        findings.push({
          probe: 'frost-scope',
          route: route.pattern,
          mode,
          trigger: '(rest)',
          detail: `${scope.count} frosted at rest (budget ${max}), ${scope.outside.length} outside the allowed surfaces`,
          data: { count: scope.count, outside: scope.outside.slice(0, 12) },
        });
      }
      if (LAYER_ROUTES.has(route.pattern) && (mode === 'grey' || mode === 'white')) {
        const l = await backdropLayers(page);
        measures.layers = l;
        if (l.backdrop > max) findings.push({ probe: 'frost-scope', route: route.pattern, mode, trigger: '(layers)', detail: `${l.backdrop} layers composited for BackdropFilter (budget ${max})`, data: l });
      }
      if (mode === 'dots' && LAYER_ROUTES.has(route.pattern)) {
        const spread = await cardSpread(page);
        measures.dots = spread;
        const base = readBaselines().dots?.[route.pattern];
        if (process.env.FOS_VISUAL_WRITE_BASELINE === '1') {
          const perCard = Object.fromEntries(spread.cards.map((c) => [c.card, c.std]));
          writeBaselines({ dots: { [route.pattern]: { maxStd: spread.maxStd, meanStd: spread.meanStd, cards: spread.cards.length, perCard, at: new Date().toISOString().slice(0, 10) } } });
        } else if (base) {
          // each card against its own frosted baseline (a card not seen then, against the route's largest)
          const over = spread.cards.filter((c) => c.std > (base.perCard?.[c.card] ?? base.maxStd) + 0.5);
          if (over.length) findings.push({ probe: 'frost-scope', route: route.pattern, mode, trigger: '(dots)', detail: `${over.length} card(s) show the dots: spread up to ${Math.max(...over.map((c) => c.std))} (baseline ${base.maxStd})`, data: over.slice(0, 8) });
        }
        if (route.pattern === '/connections') {
          const dir = path.join(RESULTS_DIR, 'dots');
          mkdirSync(dir, { recursive: true });
          writeFileSync(path.join(dir, 'connections-dots.png'), await page.screenshot());
        }
      }
      const res = ratchet(findings, { probes: ['frost-scope'], route: route.pattern, mode });
      writePart(info, { route: route.pattern, mode, probes: ['frost-scope'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
