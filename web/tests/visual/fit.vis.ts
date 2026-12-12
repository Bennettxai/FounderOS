/**
 * The fit sweep (W03-17): every route, both modes, at the minimum sizes
 * (W02's 1024 x 700 window at zoom 1, 1.1, 1.25 and 1.5, as CSS px).
 * Research 05 §3's failures (the dock below 1184, Settings 950, Lab 940,
 * Funnel 855, the breadcrumb at 810 and 800, the badge at 800, Brain at 780,
 * the sidebar's height at 780) must all pass once W02-10 to W02-15 land.
 */
import { expect, test } from '@playwright/test';
import { MODES, load, prepare, closePopupWindows } from './harness';
import { MIN_SIZES, fitFindings, sizeName } from './probes/fit';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES } from './routes';

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · fit at the minimum sizes`, async ({ page }, info) => {
      const t0 = Date.now();
      await prepare(page, route, { ground: mode });
      closePopupWindows(page.context());
      const findings: Finding[] = [];
      const measures: Record<string, number> = {};
      for (const size of MIN_SIZES) {
        await page.setViewportSize({ width: size.width, height: size.height });
        await load(page, route);
        const found = await fitFindings(page);
        measures[sizeName(size)] = found.length;
        if (found.length) {
          findings.push({
            probe: 'fit',
            route: route.pattern,
            mode,
            trigger: sizeName(size),
            detail: found
              .slice(0, 4)
              .map((f) => `${f.check}: ${f.detail}`)
              .join('; '),
            data: found.slice(0, 30),
          });
        }
      }
      const res = ratchet(findings, { probes: ['fit'], route: route.pattern, mode });
      writePart(info, { route: route.pattern, mode, probes: ['fit'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((x) => x.trigger), flaky: flakyOf(res), measures }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
