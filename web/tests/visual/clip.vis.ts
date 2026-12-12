/**
 * The clip census (W03-16) at rest and at every viewport-height scroll step,
 * every route, on all four grounds. A widget fails when (a) its border box is
 * inside a clipping ancestor but its shadow box is cut by more than 1 px, or
 * (b) its border box is cut by more than 1 px by an ancestor that isn't a
 * scroll container, with no transformed element between them. Scrolled-off
 * content passes (a scroll container is measured on its scroll extent), and
 * so do pan and zoom stages (a transformed layer). Connections' category
 * panels (`glass-collapse`, overflow hidden for good) cut 58 shadows today:
 * L-W03-4, with W03-06's interim.
 */
import { expect, test } from '@playwright/test';
import { ALL_GROUNDS, open } from './harness';
import { clipFinding, clipKey, clipWhileScrolling } from './probes/clip';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES } from './routes';

for (const route of PROBED_ROUTES) {
  for (const mode of ALL_GROUNDS) {
    test(`${route.pattern} · ${mode} · clip`, async ({ page }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const rest = await page.evaluate(() => window.__vis.clip());
      const scrolled = await clipWhileScrolling(page, new Set(rest.map(clipKey)));
      const findings: Finding[] = [];
      if (rest.length) findings.push(clipFinding(route.pattern, mode, '(rest)', rest));
      if (scrolled.length) findings.push(clipFinding(route.pattern, mode, '(scroll)', scrolled));
      const res = ratchet(findings, { probes: ['clip'], route: route.pattern, mode, triggers: (t) => t === '(rest)' || t === '(scroll)' });
      writePart(info, { route: route.pattern, mode, probes: ['clip'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((x) => x.trigger), flaky: flakyOf(res), measures: { rest: rest.length, scrolled: scrolled.length } }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
