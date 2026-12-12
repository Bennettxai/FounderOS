/**
 * Collapsibles (W03-06). On every route, in both modes, every closed
 * collapsible and accordion panel is opened, then the clip census runs: a
 * card's shadow cut by a settled, open panel fails. While a panel opens, its
 * computed overflow is sampled at the transition's midpoint: it must still be
 * `hidden` (the clip belongs to the animation, L-W03-4).
 *
 * The 19 users of `glass-collapse` (W03 §5.6) are listed in
 * collapsibles.expected.json with their route, selector and the setup that
 * shows them; each must be found, so coverage can't drop silently, and none
 * may cut a card in either mode. Until L-W03-4 lands their cuts sit in the
 * ratchet (Connections has W03-06's interim className).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { MODES, atRest, open, type Ground } from './harness';
import { clipFinding } from './probes/clip';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, VIS_ROUTES, studioLibrary, type VisRoute } from './routes';
import type { MockApiOptions } from '../e2e/mock-api';
import { team } from '../e2e/agents-fixtures';
import { buildBlueprint } from '../e2e/blueprint-data';
import { labOptions } from '../e2e/lab-helpers';
import { withBlueprint } from '../e2e/mocks/blueprint';
import { withBrain } from '../e2e/mocks/brain';

const here = path.dirname(fileURLToPath(import.meta.url));

type Step = { click?: string; fill?: string; text?: string; enter?: boolean; wait?: string };

export type ExpectedUser = {
  user: string;
  route: string;
  /** The URL to load, when not the route's own (a placeholder in braces is resolved below). */
  path?: string;
  /** A panel of this user, once the steps have run. */
  selector: string;
  /** The e2e fixture that shows it (a name from FIXTURES), when the route's own data doesn't. */
  fixture?: string;
  /** What brings it on screen, in order (Playwright selectors). */
  steps?: Step[];
  /** No screen renders it yet: the component name whose first FounderOS use must add a route here. */
  absent?: string;
  /** It renders (this selector) but has no panel the mocks can open yet; fails once a panel appears. */
  noPanelYet?: string;
  note?: string;
};

const blueprint = buildBlueprint();
const FIXTURES: Record<string, MockApiOptions> = {
  team: team(),
  lab: labOptions(),
  brain: withBrain({}, { connections: 'live' }),
  studioLibrary: studioLibrary(),
  blueprint: withBlueprint({ graph: blueprint }),
};
const PATHS: Record<string, () => string> = {
  '{blueprint-focus:Rep}': () => `/blueprint?level=3&focus=${encodeURIComponent(blueprint.nodes.find((n) => n.label === 'Rep')!.id)}`,
};

/** .tsx files under web/src/modules and web/src/app that render `<Name` (for the absent users). */
function rendersComponent(name: string): string[] {
  const src = path.resolve(here, '../../src');
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.tsx') && new RegExp(`<${name}[\\s>/]`).test(readFileSync(p, 'utf8'))) out.push(path.relative(src, p));
    }
  };
  walk(path.join(src, 'modules'));
  walk(path.join(src, 'app'));
  return out;
}

const EXPECTED = (JSON.parse(readFileSync(path.join(here, 'collapsibles.expected.json'), 'utf8')) as { users: ExpectedUser[] }).users;

/** Open every closed collapsible and accordion panel in `main` (and open popups), sampling each one's overflow mid-transition. */
async function openAll(page: Page): Promise<{ opened: number; midpoint: { panel: string; overflow: string; moving: boolean }[] }> {
  const midpoint: { panel: string; overflow: string; moving: boolean }[] = [];
  let opened = 0;
  for (let round = 0; round < 60; round++) {
    const id = await page.evaluate(() => {
      // a disclosure: aria-expanded false, not a popup trigger (Base UI drops aria-controls while a panel is unmounted)
      const closed = [...document.querySelectorAll('[aria-expanded=false]')].find((t) => {
        if (!t.closest('main, [role=dialog]') || t.closest('[data-slot=app-topbar], [data-slot=sidebar], [data-slot=dock]')) return false;
        if (t.hasAttribute('aria-haspopup') || t.getAttribute('role') === 'combobox' || t.hasAttribute('data-vis-tried')) return false;
        const r = t.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        if (t.hasAttribute('disabled') || t.getAttribute('aria-disabled') === 'true' || t.hasAttribute('data-disabled')) return false;
        const slot = t.getAttribute('data-slot') ?? '';
        return (
          /collapsible-trigger|accordion-trigger/.test(slot) ||
          t.hasAttribute('aria-controls') ||
          !!t.closest('[data-slot=accordion-item], [data-slot=collapsible], [data-slot=tool], [data-slot=subagent], [data-slot=reasoning], [data-slot=chain-of-thought]')
        );
      });
      if (!closed) return null;
      closed.setAttribute('data-vis-tried', '');
      closed.setAttribute('data-vis-open', '');
      return closed.getAttribute('aria-controls') ?? '';
    });
    if (id === null) break;
    const trigger = page.locator('[data-vis-open]');
    await trigger.scrollIntoViewIfNeeded().catch(() => undefined);
    await trigger.click({ timeout: 2000 }).catch(() => undefined);
    // the transition's midpoint: --dur-overlay / 2 after the click
    const sample = await page.evaluate(async () => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--dur-overlay').trim();
      const ms = raw.endsWith('ms') ? parseFloat(raw) : (parseFloat(raw) || 0.24) * 1000;
      await new Promise((r) => setTimeout(r, ms / 2));
      const t = document.querySelector('[data-vis-open]');
      const pid = t?.getAttribute('aria-controls');
      const p = pid ? document.getElementById(pid) : null;
      if (!p) return null;
      const h = p.getBoundingClientRect().height;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { panel: window.__vis.desc(p), overflow: getComputedStyle(p).overflowY, moving: Math.abs(p.getBoundingClientRect().height - h) > 0.5 };
    });
    await page.evaluate(() => document.querySelector('[data-vis-open]')?.removeAttribute('data-vis-open'));
    if (sample) midpoint.push(sample);
    opened++;
    await atRest(page, 1500);
  }
  return { opened, midpoint };
}

function midpointFindings(route: string, mode: string, mid: { panel: string; overflow: string; moving: boolean }[]): Finding[] {
  const bad = mid.filter((m) => m.moving && m.overflow !== 'hidden' && m.overflow !== 'clip');
  return bad.length ? [{ probe: 'clip', route, mode, trigger: '(collapse midpoint)', detail: `${bad.length} panel(s) not clipping while they animate: ${bad.map((b) => b.panel).slice(0, 3).join('; ')}`, data: bad }] : [];
}

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · collapsibles opened, then clip`, async ({ page }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const { opened, midpoint } = await openAll(page);
      const clips = (await page.evaluate(() => window.__vis.clip())).filter((c) => c.collapse);
      const findings: Finding[] = [...(clips.length ? [clipFinding(route.pattern, mode, '(collapsibles open)', clips)] : []), ...midpointFindings(route.pattern, mode, midpoint)];
      const res = ratchet(findings, { probes: ['clip'], route: route.pattern, mode, triggers: (t) => t === '(collapsibles open)' || t === '(collapse midpoint)' });
      writePart(info, { route: route.pattern, mode, probes: ['clip'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { opened, panels: midpoint.length, midpoint } }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}

for (const u of EXPECTED) {
  for (const mode of MODES) {
    test(`collapsible user: ${u.user} · ${mode}`, async ({ page }, info) => {
      // W14-04: the users are found through desktop flows (the team thread open on /chat, an ask on /brain/ask).
      // At a phone width /chat opens on the list and the Brain is view-only, so the per-route clip checks above stand in.
      test.skip(!!process.env.FOS_VISUAL_PHONE, 'collapsible users are found on desktop flows');
      const t0 = Date.now();
      const base = VIS_ROUTES.find((r) => r.pattern === u.route);
      expect(base, `route ${u.route} is on the list`).toBeTruthy();
      if (u.absent) {
        // listed, not yet rendered: the day a screen renders it, this fails and the entry gets real steps
        expect(rendersComponent(u.absent), `${u.absent} is rendered by a screen now: give "${u.user}" a route and steps`).toEqual([]);
        return;
      }
      const p = u.path ? (PATHS[u.path]?.() ?? u.path) : base!.path;
      const route: VisRoute = { ...base!, path: p, api: u.fixture ? FIXTURES[u.fixture] : base!.api };
      await open(page, route, { ground: mode as Ground });
      for (const step of u.steps ?? []) {
        if (step.click) await page.locator(step.click).first().click({ timeout: 8000 });
        if (step.fill) {
          const box = page.locator(step.fill).first();
          await box.fill(step.text ?? '');
          if (step.enter) await box.press('Enter');
        }
        if (step.wait) await page.locator(step.wait).first().waitFor({ state: 'visible', timeout: 20_000 });
        await atRest(page, 2000);
      }
      await openAll(page);
      const found = await page.locator(u.selector).count();
      if (u.noPanelYet) {
        expect(await page.locator(u.noPanelYet).count(), `${u.user}: ${u.noPanelYet} renders on ${u.route}`).toBeGreaterThan(0);
        expect(found, `${u.user} has a panel now: drop noPanelYet so the clip check runs`).toBe(0);
        return;
      }
      expect(found, `${u.user}: ${u.selector} on ${u.route}`).toBeGreaterThan(0);
      // only cuts made by this user's panels
      const panelIds = await page.evaluate((sel) => [...document.querySelectorAll(sel)].map((p) => window.__vis.desc(p)), u.selector);
      const clips = (await page.evaluate(() => window.__vis.clip())).filter((c) => c.collapse && panelIds.includes(c.ancestor));
      const trigger = `(collapsible: ${u.user})`;
      const findings: Finding[] = clips.length ? [clipFinding(u.route, mode, trigger, clips)] : [];
      const res = ratchet(findings, { probes: ['clip'], route: u.route, mode, triggers: (t) => t === trigger });
      writePart(info, { route: u.route, mode, probes: ['clip'], findings, known: res.known.map((f) => f.trigger), stale: res.stale.map((k) => k.trigger), flaky: flakyOf(res), measures: { found, cut: clips.length } }, t0);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}
