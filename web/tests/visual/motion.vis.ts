/**
 * Compositor budgets (W03-02, §5.3): render passes per frame and dropped
 * frames gate (counts don't depend on the machine), milliseconds are
 * reported. Research 05's "cards off" row is the gate, "all off" the target.
 * Every row fails today with frost on every card: they wait on L-W03-1 and sit
 * in the ratchet. Numbers go to test-results/visual/motion.json.
 */
import { expect, test, type Page } from '@playwright/test';
import { motionBudget } from './budgets';
import { VISUAL_ONLY } from './env';
import { MODES, open } from './harness';
import { rafMedian, scrollPass, traced, type TraceSummary } from './probes/trace';
import { readResult, flakyOf, ratchet, ratchetMessage, writePart, writeResult, type Finding } from './report';
import { VIS_ROUTES } from './routes';
import { resizePassTo } from './probes/resize';

const route = (p: string) => VIS_ROUTES.find((r) => r.pattern === p)!;

type Pass = { name: string; budget: string; route: string; trigger: string; run: (page: Page) => Promise<void> };

const PASSES: Pass[] = [
  { name: 'Connections scroll', budget: 'connectionsScroll', route: '/connections', trigger: '(scroll)', run: async (p) => void (await scrollPass(p)) },
  { name: 'Home scroll', budget: 'homeScroll', route: '/', trigger: '(scroll)', run: async (p) => void (await scrollPass(p)) },
  { name: 'Connections resize', budget: 'connectionsResize', route: '/connections', trigger: '(resize 1400-900-1400)', run: async (p) => void (await resizePassTo(p, 900)) },
  {
    name: 'Connections hover across 12 cards',
    budget: 'connectionsHover',
    route: '/connections',
    trigger: '(hover 12 cards)',
    run: async (p) => {
      const cards = (await p.evaluate(() => window.__vis.rects('[data-slot=card].glass-face'))).filter((r) => r.y > 60 && r.y + r.height < 900).slice(0, 12);
      for (const c of cards) {
        await p.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 4 });
        await p.waitForTimeout(220);
      }
    },
  },
  {
    name: 'Connections Notifications sheet open and close',
    budget: 'connectionsSheet',
    route: '/connections',
    trigger: '(sheet open and close)',
    run: async (p) => {
      await p.locator('[data-slot=app-topbar] button[aria-label="Notifications"]').click();
      await p.waitForTimeout(900);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(900);
    },
  },
];

for (const pass of PASSES) {
  for (const mode of MODES) {
    test(`${pass.route} · ${mode} · motion: ${pass.name}`, async ({ page, browser }, info) => {
      test.skip(!!VISUAL_ONLY && !VISUAL_ONLY.includes(pass.route), 'route not in FOS_VISUAL_ONLY');
      const t0 = Date.now();
      await open(page, route(pass.route), { ground: mode });
      let raf = 0;
      const s: TraceSummary = await traced(browser, page, async () => {
        const [r] = await Promise.all([rafMedian(page, 1500), pass.run(page)]);
        raf = r;
      });
      const b = motionBudget(pass.budget);
      const m = { pass: pass.name, mode, passesPerFrame: s.passesPerFrame, dropped: s.dropped, presented: s.presented, drawMs: s.drawMs, rasterMs: s.rasterMs, rafMedian: raf, budget: b };
      const all = readResult<Record<string, unknown>>('motion.json') ?? {};
      writeResult('motion.json', { ...all, [`${pass.name} · ${mode}`]: m });
      const over = s.passesPerFrame > b.passesPerFrame || s.dropped > b.dropped;
      const findings: Finding[] = over
        ? [{ probe: 'motion', route: pass.route, mode, trigger: pass.trigger, detail: `${s.passesPerFrame} render passes a frame (gate ${b.passesPerFrame}), ${s.dropped} dropped (gate ${b.dropped}), draw ${s.drawMs} ms`, data: m }]
        : [];
      const res = ratchet(findings, { probes: ['motion'], route: pass.route, mode, triggers: (t) => t === pass.trigger });
      writePart(info, { route: pass.route, mode, probes: ['motion'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: m }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
