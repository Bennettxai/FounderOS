/**
 * Nested menus (W03-27): on every route, in both modes, every menu trigger
 * the crawler finds (`aria-haspopup=menu`) is opened, and every submenu
 * trigger inside the open menu (`[role=menuitem][aria-haspopup]`) is opened
 * in turn, to depth 3, under the same probes as a click: frost change, bounce
 * and layout shift (W03-11 to W03-13). The top-level menu opens are the
 * crawl's own triggers (triggers.vis.ts), so here they only discover: one
 * page opens each menu, lists its submenu triggers and closes it with Esc.
 * Each probed submenu open starts from a fresh page with only its parent
 * menus open. Coverage in report.json: opened = enumerated, per route.
 */
import { expect, test, type Page } from '@playwright/test';
import { enumerateTriggers, findTrigger } from './crawl';
import { MODES, atRest, freshPage, load, open } from './harness';
import { discoverSubs, pathKey, walkSubmenus, type SubPath } from './probes/menus';
import { probed, scoreRead } from './probes/score';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, frameRepresentative, frameSkipReason, probesFrameHere, type VisRoute } from './routes';

const PROBES = ['frost-change', 'bounce', 'layout-shift'] as const;
const MENU_PREFIX = '(menu) ';

/** Open the top menu `key` on a loaded page; true when a menu is open. */
async function openTop(page: Page, key: string): Promise<boolean> {
  if (!(await findTrigger(page, key))) return false;
  await page.locator('[data-vis-target]').click({ timeout: 2500 });
  await atRest(page, 1500);
  return (await page.locator('[role=menu]').count()) > 0;
}

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · nested menus: frost change, bounce, layout shift`, async ({ page, browser }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const found = (await enumerateTriggers(page)).filter((t) => !t.skip && t.popup === 'menu');
      // CR30: the shared frame's menus are walked once per module, on its representative route
      const menus = found.filter((t) => probesFrameHere(route.pattern, t.landmark));
      const frameSkipped = found.filter((t) => !menus.includes(t)).map((t) => ({ key: t.key, reason: frameSkipReason(route.pattern) }));

      // discovery on one page: open, list, Esc
      const first = new Map<string, SubPath[]>();
      const notOpened: string[] = [];
      for (const m of menus) {
        if (await openTop(page, m.key)) first.set(m.key, await discoverSubs(page, m.key));
        else notOpened.push(m.key);
        await page.keyboard.press('Escape');
        await atRest(page, 1500);
        if ((await page.locator('[role=menu]').count()) > 0) await load(page, route as VisRoute);
      }
      await page.close();

      const findings: Finding[] = [];
      const enumerated: string[] = [];
      const opened: string[] = [];
      const skipped: { key: string; reason: string }[] = [];
      for (const [top, subs] of first) {
        if (!subs.length) continue;
        let ctx: Awaited<ReturnType<typeof freshPage>> | null = null;
        const current = () => ctx!.page;
        const settle = async () => void (await atRest(current(), 1500));
        const fresh = async () => {
          await ctx?.close();
          ctx = await freshPage(browser, route, { ground: mode });
          await load(ctx.page, route);
          return openTop(ctx.page, top);
        };
        const probe = async (path: SubPath, openIt: () => Promise<void>) => {
          const read = await probed(current(), openIt);
          findings.push(...scoreRead(read, { route: route.pattern, mode, trigger: `${MENU_PREFIX}${pathKey(path)}` }, { when: 'overlay' }));
        };
        try {
          const walk = await walkSubmenus(current, subs, fresh, probe, settle);
          enumerated.push(...walk.enumerated);
          opened.push(...walk.opened);
          skipped.push(...walk.skipped);
        } finally {
          await (ctx as { close: () => Promise<void> } | null)?.close();
        }
      }

      const res = ratchet(findings, { probes: [...PROBES], route: route.pattern, mode, triggers: (k) => k.startsWith(MENU_PREFIX) });
      writePart(
        info,
        {
          route: route.pattern,
          mode,
          probes: [...PROBES],
          findings,
          known: res.known.map((f) => `${f.probe}|${f.trigger}`),
          stale: res.stale.map((k) => `${k.probe}|${k.trigger}`), flaky: flakyOf(res),
          coverage: { enumerated: enumerated.length, exercised: opened.length, skipped },
          measures: { kind: 'menus', menus: menus.map((m) => m.key), menusOpened: [...first.keys()], notOpened, enumerated, opened, frameSkipped, frame: { representative: frameRepresentative(route.pattern), probedHere: probesFrameHere(route.pattern, 'topbar') } },
        },
        t0,
      );
      // W03-27: opened = enumerated; every top menu the crawler found opened, so its submenus were looked for
      expect(notOpened, 'menu triggers that opened no menu').toEqual([]);
      expect(skipped, 'submenus found but not opened').toEqual([]);
      expect(opened.length, 'opened = enumerated').toBe(enumerated.length);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
