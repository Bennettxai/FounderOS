import { expect, type Locator, type Page } from '@playwright/test';
import type { MockApiOptions } from './mock-api';
import { LAB_KEPT_REGIONS } from './lab-honesty';
import { layoutStates as labStates } from './mocks/lab';
import { layoutStates as skillsStates } from './mocks/skills';
import { layoutStates as brainStates } from './mocks/brain';
import { layoutStates as blueprintStates } from './mocks/blueprint';
import { layoutStates as funnelStates } from './mocks/funnel';
import { layoutStates as homeStates } from './mocks/home';
import { layoutStates as usageStates, withUsage } from './mocks/usage';

/**
 * W11-20: the region registry for master §3.3 ("keep the layout"). Every
 * route lists its top-level regions in DOM order, taken from its ready
 * layout. A region is found by `[data-region="<id>"]`, or by the W16
 * harness's `[data-layout="<id>"]` where a parity screen already names it
 * (Brain, Skills, Blueprint, the Lab and the Funnel), so one id serves both
 * runs. The honesty runner (W11-21, `honesty.spec.ts` "layout kept") renders
 * every enforced route with every connection not set up and with
 * `data: 'empty'`, and checks the regions are all there, in this order, at
 * least 48 × 48 px (a `thin` bar: visible and at least 16 px tall), that no
 * empty block covers more than half of `main`, and that each region whose
 * sources are all missing holds its own Set up link.
 *
 * Each owner keeps its own entries (W11 §9 risk 3): a layout change updates
 * the list in the same commit. A `pending` entry belongs to a workstream in a
 * later phase; it runs only the "no single block" rule until its owner tags
 * the route and flips it to `enforced`.
 */
export type KeptRegion = string | { id: string; thin: true };

export type KeptRoute = {
  /** The workstream that owns the route's screens and keeps this entry. */
  owner: string;
  status: 'enforced' | 'pending';
  /** Why a pending entry isn't enforced yet, and when it will be. */
  pending?: string;
  /** The regions, in DOM order. */
  regions: readonly KeptRegion[];
  /** The ready run's mock (sources live). Default `{ connections: 'live' }`. */
  ready?: MockApiOptions;
  /** Where the ready run navigates, when the route needs a query to show its ready layout. */
  readyPath?: string;
};

const thin = (id: string) => ({ id, thin: true }) as const;
/** The Lab's bars under 48 px tall (a filter row). */
const LAB_THIN = new Set(['lab-radar.filters']);
const lab = (route: string): KeptRoute => ({
  owner: 'W10',
  status: 'enforced',
  regions: [thin('lab-frame.header'), ...(LAB_KEPT_REGIONS[route] ?? []).map((id) => (LAB_THIN.has(id) ? thin(id) : id))],
  ready: labStates.ready.api,
});
const studioReady = { studio: { fixture: 'library' as const, deps: { glassjaw: 'key_saved' } }, fakes: ['llm', 'miosa', 'zernio', 'apify', 'oe', 'drive', 'worker'] } as MockApiOptions;
const brain = (): KeptRoute => ({ owner: 'W06', status: 'enforced', regions: ['brain.graph', 'brain.sections'], ready: brainStates.ready.api });
/** W04: Usage's tabs, each in its own regions under the frame's header. */
const usageReady = { ...(usageStates.ready!.api as MockApiOptions), ...withUsage({ ...((usageStates.ready!.api as { usage: object }).usage), billing: 'ok' }) } as MockApiOptions;
const usage = (regions: readonly KeptRegion[]): KeptRoute => ({ owner: 'W04', status: 'enforced', regions: [thin('usage.header'), ...regions], ready: usageReady });

export const LAYOUT_KEPT: Record<string, KeptRoute> = {
  '/': {
    owner: 'W04',
    status: 'enforced',
    regions: [
      thin('home.header'),
      'home.main',
      'home.heroes',
      'home.kpis',
      'home.command',
      'home.needs-done',
      'home.inbound',
      'home.by-category',
      'home.usage',
      'home.left',
      'home.agents',
      'home.brain',
      'home.audience',
      'home.right',
      'home.agents-live',
    ],
    ready: homeStates.ready!.api,
  },
  '/chat': { owner: 'W05', status: 'enforced', regions: [thin('chat.header'), 'chat.rail', 'chat.thread'] },
  '/agents': { owner: 'W05', status: 'enforced', regions: [thin('agents.header'), 'agents.stats', thin('agents.tabs'), 'agents.roster'] },
  '/usage': usage(['usage.activity', 'usage.hero', 'usage.burn', 'usage.volume', 'usage.models', 'usage.limits', 'usage.plans', 'usage.compute', 'usage.spend', thin('usage.footnote')]),
  '/usage/billing': usage(['usage.billing.plan', 'usage.billing.invoices']),
  '/usage/credits': usage(['usage.credits.hero', 'usage.credits.stats', 'usage.credits.period', 'usage.credits.machines']),
  '/usage/models': usage(['usage.models.chart', 'usage.models.table', 'usage.models.agents']),

  '/studio': { owner: 'W09', status: 'enforced', regions: ['studio.tabs', 'studio.chat.main', 'studio.chat.prompt'], ready: studioReady },
  '/studio/queue': {
    owner: 'W09',
    status: 'enforced',
    regions: ['studio.tabs', 'studio.queue.summary', 'studio.queue.spend', 'studio.queue.machines', 'studio.queue.running', thin('studio.queue.next'), thin('studio.queue.review')],
    ready: studioReady,
  },
  '/studio/footage': { owner: 'W09', status: 'enforced', regions: ['studio.tabs', thin('studio.queue-bar'), 'studio.footage.search'], ready: studioReady },
  '/studio/library': { owner: 'W09', status: 'enforced', regions: ['studio.tabs', thin('studio.queue-bar'), 'studio.library.subtabs', 'studio.library.styles'], ready: studioReady },
  '/studio/calendar': { owner: 'W09', status: 'enforced', regions: ['studio.tabs', thin('studio.queue-bar')], ready: studioReady },

  '/lab': lab('/lab'),
  '/lab/radar': lab('/lab/radar'),
  '/lab/breakouts': lab('/lab/breakouts'),
  '/lab/playbook': lab('/lab/playbook'),
  '/lab/ideas': lab('/lab/ideas'),
  '/lab/ledger': lab('/lab/ledger'),

  '/skills': { owner: 'W07', status: 'enforced', regions: ['skills.header', thin('skills.search'), 'skills.tree', 'skills.tabs'], ready: skillsStates.ready.api },
  '/brain': brain(),
  '/brain/files': brain(),
  '/brain/ask': brain(),
  '/blueprint': {
    owner: 'W08',
    status: 'enforced',
    regions: ['blueprint.canvas', 'blueprint.stage', 'blueprint.title', thin('blueprint.views'), thin('blueprint.search'), thin('blueprint.actions'), thin('blueprint.legend'), 'blueprint.ask'],
    ready: blueprintStates.ready.api as MockApiOptions,
  },

  '/compute': { owner: 'W11', status: 'enforced', regions: ['compute.summary', thin('compute.filters'), 'compute.list'] },
  '/connections': { owner: 'W11', status: 'enforced', regions: ['connections.board'] },
  '/settings': { owner: 'W11', status: 'enforced', regions: ['settings.tabs'] },

  '/funnel': {
    owner: 'W11',
    status: 'enforced',
    regions: [
      thin('funnel.tabs'),
      thin('funnel.title'),
      'funnel.touches',
      'funnel.leads',
      'funnel.new-leads',
      'funnel.converted',
      'funnel.revenue',
      'funnel.pipeline',
      'funnel.insight',
      'funnel.links',
      'funnel.channels',
      thin('funnel.sources'),
    ],
    ready: funnelStates.ready.api,
  },
  '/funnel/attribution': {
    owner: 'W11',
    status: 'enforced',
    regions: [
      thin('funnel.tabs'),
      thin('funnel.attribution.controls'),
      'funnel.attribution.stats',
      'funnel.attribution.cash',
      'funnel.attribution.share',
      'funnel.attribution.leaderboard',
      'funnel.attribution.channels',
      'funnel.attribution.timeseries',
      'funnel.attribution.warmth',
      thin('funnel.sources'),
    ],
    ready: funnelStates.ready.api,
  },
  '/funnel/journeys': {
    owner: 'W11',
    status: 'enforced',
    regions: [thin('funnel.tabs'), 'funnel.journeys.decay', thin('funnel.journeys.filters'), 'funnel.journeys.table', thin('funnel.sources')],
    ready: funnelStates.ready.api,
  },
  '/funnel/archive': { owner: 'W11', status: 'enforced', regions: [thin('funnel.tabs'), 'funnel.archive.table', thin('funnel.sources')], ready: funnelStates.ready.api },
  '/funnel/lead-magnets': {
    owner: 'W11',
    status: 'enforced',
    regions: [thin('funnel.tabs'), 'funnel.magnets.charts', thin('funnel.magnets.filters'), 'funnel.magnets.table', thin('funnel.sources')],
    ready: funnelStates.ready.api,
  },
};

export const regionId = (r: KeptRegion) => (typeof r === 'string' ? r : r.id);
export const isThin = (r: KeptRegion) => typeof r !== 'string' && r.thin;
export const regionSelector = (id: string) => `[data-region="${id}"], [data-layout="${id}"]`;

/**
 * W11-23 (W11 §5.3): views that may replace their area, each with its
 * reason. `file` and `marker` keep each one current: the runner fails when
 * the file is gone or no longer holds the marker, and on an entry with no
 * reason. None of these is a route in LAYOUT_KEPT: they are views inside a
 * route (a stopped computer's tab, a missing object, a role line) or the
 * first-run screen.
 */
export type KeptException = { view: string; file: string; marker: string; reason: string };

export const LAYOUT_KEPT_EXCEPTIONS: readonly KeptException[] = [
  { view: '/welcome', file: 'src/modules/settings/welcome.tsx', marker: 'export function Welcome', reason: "The first-run Set up screen: master §3.3's one exception" },
  {
    view: "Compute: a stopped computer's Files tab",
    file: 'src/modules/compute/tabs.tsx',
    marker: 'Start it to browse /workspace',
    reason: "Nothing can run on a stopped computer; the tab frame stays and Start is the action",
  },
  {
    view: "Compute: a stopped computer's Terminal and Editor tabs (W13)",
    file: 'src/modules/compute/ide/index.tsx',
    marker: 'Start it to open a terminal.',
    reason: "Nothing can run on a stopped computer; the tab frame stays and Start is the action",
  },
  {
    view: "Compute: This Mac outside the FounderOS app (W13-18)",
    file: 'src/modules/compute/this-mac.tsx',
    marker: 'this-mac-elsewhere',
    reason: 'The viewer may not see the screen: This Mac exists only for the install operator in the app on this Mac',
  },
  { view: 'Compute: the stopped detail body', file: 'src/modules/compute/detail.tsx', marker: 'Start it to see its desktop here', reason: "Nothing can run on a stopped computer; the tab frame stays and Start is the action" },
  { view: 'Studio: a thread that does not exist', file: 'src/modules/studio/thread.tsx', marker: 'thread-not-found', reason: "The object doesn't exist; there is no layout to keep" },
  { view: 'Studio: a video that does not exist', file: 'src/modules/studio/watch.tsx', marker: 'data-testid="not-found"', reason: "The object doesn't exist; there is no layout to keep" },
  { view: 'Compute: a computer that does not exist', file: 'src/modules/compute/detail.tsx', marker: 'computer-not-found', reason: "The object doesn't exist; there is no layout to keep" },
  { view: 'Agents: a thread that does not exist', file: 'src/modules/agents/agent-thread.tsx', marker: 'agent-thread-missing', reason: "The object doesn't exist; there is no layout to keep" },
  { view: 'Settings: an invite that does not exist', file: 'src/modules/settings/join.tsx', marker: 'invite-dead', reason: "The object doesn't exist; there is no layout to keep" },
  { view: 'Studio: a role that may not see the screen', file: 'src/modules/studio/states.tsx', marker: 'studio-forbidden', reason: 'The viewer may not see the screen' },
  { view: 'Usage: the billing and credits role lines', file: 'src/modules/usage/billing.tsx', marker: 'billing-role', reason: 'The viewer may not see the screen' },
];

/**
 * W11-24: the digits a number-free region shows or names. A dot digit is SVG
 * named in `aria-label` (DotNumber), so `innerText` alone can't see a dot-digit
 * 0: the region's own text, every `aria-label` inside it, and the name of every
 * `[role="img"]` (its label or the text it's labelled by) are all read.
 */
export async function digitsIn(region: Locator): Promise<string[]> {
  // One round trip over every match, so a region that re-renders mid-check can't stall it.
  return region.evaluateAll((roots) => {
    const out: string[] = [];
    const label = (e: Element) => {
      const own = e.getAttribute('aria-label');
      if (own) return own;
      const by = e.getAttribute('aria-labelledby');
      return by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : '';
    };
    for (const root of roots) {
      const text = ((root as HTMLElement).innerText ?? '').trim();
      if (/\d/.test(text)) out.push(`text: ${text.slice(0, 120)}`);
      for (const e of [root, ...root.querySelectorAll('[aria-label], [role="img"]')]) {
        const name = e.getAttribute('role') === 'img' || e.hasAttribute('aria-label') ? label(e) : '';
        if (/\d/.test(name)) out.push(`${e.getAttribute('role') === 'img' ? 'img' : 'aria-label'}: ${name}`);
      }
    }
    return out;
  });
}


export type KeptMode = 'not_set_up' | 'empty' | 'ready';

export async function keptProblems(page: Page, entry: KeptRoute, mode: KeptMode): Promise<string[]> {
  const regions = entry.status === 'enforced' ? entry.regions.map((r) => ({ id: regionId(r), thin: isThin(r) })) : [];
  return page.evaluate(
    ({ regions, mode }) => {
      const problems: string[] = [];
      const visible = (e: Element) => {
        const st = getComputedStyle(e);
        return e.getClientRects().length > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      };
      let last: Element | null = null;
      let lastId = '';
      for (const r of regions) {
        const el = [...document.querySelectorAll(`[data-region="${r.id}"], [data-layout="${r.id}"]`)].find(visible);
        if (!el) {
          problems.push(`${r.id}: missing`);
          continue;
        }
        const b = el.getBoundingClientRect();
        if (r.thin ? b.width < 48 || b.height < 16 : b.width < 48 || b.height < 48) problems.push(`${r.id}: ${Math.round(b.width)} x ${Math.round(b.height)} is too small`);
        if (last && last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) problems.push(`${r.id}: comes before ${lastId}`);
        if (mode === 'not_set_up' && el.hasAttribute('data-depends') && !el.querySelector('a[href*="/connections#"]')) problems.push(`${r.id}: depends on ${el.getAttribute('data-depends')} with no Set up link of its own`);
        last = el;
        lastId = r.id;
      }
      if (mode !== 'ready') {
        const main = document.querySelector('main');
        if (main) {
          const m = main.getBoundingClientRect();
          for (const e of document.querySelectorAll('main [data-kind="empty"], main [data-kind="unconfigured"]')) {
            const b = e.getBoundingClientRect();
            if (b.width * b.height > (m.width * m.height) / 2) problems.push(`a ${e.getAttribute('data-kind')} block covers ${Math.round(((b.width * b.height) / (m.width * m.height)) * 100)}% of main`);
          }
        }
      }
      return problems;
    },
    { regions, mode },
  );
}

/** Wait for a route to settle into its layout, then return what still breaks the rule. */
export async function settledKeptProblems(page: Page, entry: KeptRoute, mode: KeptMode): Promise<string[]> {
  let problems: string[] = [];
  await expect
    .poll(async () => (problems = await keptProblems(page, entry, mode)).length, { timeout: 12_000, intervals: [250, 500, 1000] })
    .toBe(0)
    .catch(() => undefined);
  return problems;
}

