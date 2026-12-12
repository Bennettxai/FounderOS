/**
 * Every route the harness visits (W03-09), with the mock data it loads.
 * `pattern` is the route tree's full path (trailing slash dropped);
 * `tests/visual/routes.test.ts` fails when this list and the route tree
 * differ, so a new route can't be skipped. A fresh install unless `api`
 * says otherwise: parameterised routes get the e2e fixture that makes the
 * id exist.
 */
import { VISUAL_ONLY } from './env';
import type { MockApiOptions } from '../e2e/mock-api';
import { API_URL } from '../e2e/mock-api';
import { E2E_SPACE, withCanvas } from '../e2e/mocks/canvas';
import { mockComputer, withCompute } from '../e2e/mocks/compute';
import { settingsState } from '../e2e/mocks/settings';
import { withSkills } from '../e2e/mocks/skills';
import { withUsage } from '../e2e/mocks/usage';
import { withStudio } from '../e2e/mocks/studio';
import { withLab } from '../e2e/mocks/lab';
import { TREE } from '../e2e/skills-tree-seed';

export type VisRoute = {
  /** The route tree's full path. */
  pattern: string;
  /** The URL loaded. */
  path: string;
  /** Mock options beyond the fresh install. */
  api?: MockApiOptions;
  /** Signed-out routes (login, register, an invite link). */
  signedOut?: boolean;
  /** The route only redirects; its probes run on the target. */
  redirectsTo?: string;
  /** Why the fixture is what it is, when it isn't a fresh install. */
  note?: string;
};

const INVITE_TOKEN = 'ws-e2e.visual-secret';

/**
 * The Studio fixture library, as tests/e2e/studio-helpers.ts builds it
 * (studioLibrary): copied here because that file imports Playwright's
 * `expect` at run time, and the packaged run (desktop's Playwright) must not
 * load web's copy of @playwright/test a second time.
 */
export function studioLibrary(): MockApiOptions {
  return withStudio(
    { fixture: 'library', deps: { glassjaw: 'key_saved' } },
    {
      fakes: ['llm', 'miosa', 'zernio', 'apify', 'oe', 'drive', 'worker'],
      compute: {
        source: 'live',
        computers: [
          mockComputer({ id: 'cmp-mac', name: 'the mini', kind: 'own_machine', status: 'running' }),
          mockComputer({ id: 'cmp-cloud', name: 'Studio worker 2', kind: 'miosa_sandbox', status: 'asleep' }),
        ],
      },
    } as MockApiOptions,
  );
}

function withInvite(): MockApiOptions {
  const state = settingsState();
  state.invites.push({
    id: 'inv-visual',
    token: INVITE_TOKEN,
    role: 'member',
    email: null,
    note: null,
    created_by_name: 'Ada Founder',
    created_at: '2026-11-22T10:00:00Z',
    expires_at: '2026-11-29T10:00:00Z',
    state: 'open',
  });
  return { signedIn: false, settings: { state } };
}

const writer = { id: 'a1', name: 'Writer' };
const reader = { id: 'a2', name: 'Reader' };
const SPEND = withUsage({
  events: [
    { id: 'e1', kind: 'llm', cents: 1200, agent: writer, model: 'claude-sonnet-5-5', tokensIn: 1000, tokensOut: 200, provider: 'anthropic' },
    { id: 'e3', kind: 'llm', cents: 800, agent: reader, model: 'claude-haiku-5-5', tokensIn: 500, tokensOut: 100, provider: 'anthropic' },
  ],
});

/** C-88: /work's canvas fixture (the e2e canvas mock's window rows). The iframe's page is the MIOSA fake's, on the API origin the CSP frames. */
const canvasWin = (id: number, kind: string, title: string, rect: { x: number; y: number; w: number; h: number }, props: Record<string, unknown> = {}) => ({
  id: `01900000-0000-7000-8000-0000000f${String(id).padStart(4, '0')}`,
  space_id: E2E_SPACE,
  kind,
  ref: null,
  title,
  props,
  state: 'normal',
  z: `a${id}`,
  rect,
});
const WORK_CANVAS = withCanvas({
  windows: [
    canvasWin(1, 'notes', 'Plan', { x: 40, y: 40, w: 320, h: 260 }),
    canvasWin(2, 'browser_embed', 'Fixture page', { x: 380, y: 40, w: 480, h: 360 }, { url: `${API_URL}/api/v1/fos-fake/miosa/desktop/visual` }),
    canvasWin(3, 'canvas_board', 'Board', { x: 40, y: 320, w: 320, h: 240 }),
  ],
});

const LAB = withLab({}, { connections: 'not_set_up', connectionsOptions: { states: { contentlab: 'live', apify: 'live' } } } as MockApiOptions);

export const VIS_ROUTES: VisRoute[] = [
  // 2.2 (P-apps.md §7, P-16): / redirects to the landing (FOS_LANDING) and Home is /home. The redirect names
  // /home, the landing a route on this list has today; C points it at /work when /work joins the list.
  { pattern: '/', path: '/', redirectsTo: '/work', note: '/ is a redirect to the landing (FOS_LANDING, default work) since 2.2' },
  // 2.2 C (C-88): Work, the canvas. Its named stage is [data-canvas-stage] (2.1 CR12, budgets.json). The canvas fixture:
  // a notes window whose title bar the drag probe drags 120 px right, over an embedded page's iframe beside it.
  { pattern: '/work', path: '/work', api: WORK_CANVAS, note: 'Work with the canvas fixture: notes, an embedded page (an iframe), a board' },
  { pattern: '/work/$spaceId', path: `/work/${E2E_SPACE}`, note: "The e2e canvas mock's default space by id, empty on first visit" },
  { pattern: '/home', path: '/home' },
  { pattern: '/apps', path: '/apps', note: 'The Apps list as a page (P-08)' },
  { pattern: '/chat', path: '/chat' },
  { pattern: '/studio', path: '/studio' },
  { pattern: '/studio/calendar', path: '/studio/calendar' },
  { pattern: '/studio/footage', path: '/studio/footage' },
  { pattern: '/studio/library', path: '/studio/library', api: studioLibrary(), note: 'The fixture library: styles in families, the import chip' },
  { pattern: '/studio/library/styles/$id', path: '/studio/library/styles/st-talk', api: studioLibrary(), note: 'An imported style with versions and a linked Final' },
  { pattern: '/studio/queue', path: '/studio/queue' },
  {
    pattern: '/studio/t/$threadId',
    path: '/studio/t/00000000-0000-4000-8000-000000000999',
    api: studioLibrary(),
    note: "The Studio mock has no way to seed a thread, so this is the route's unknown-thread state",
  },
  { pattern: '/studio/videos/$id', path: '/studio/videos/e-austin', api: studioLibrary(), note: 'The fixture library, so the edit exists' },
  // W10-28: the Lab with its service and Apify key set up (the fixture's full world), so the creator network turns (the route's stage, CR12).
  { pattern: '/lab', path: '/lab', api: LAB, note: 'The fork fixture world, so the creator network is drawn and turning' },
  { pattern: '/lab/breakouts', path: '/lab/breakouts', api: LAB },
  { pattern: '/lab/ideas', path: '/lab/ideas', api: LAB },
  { pattern: '/lab/ledger', path: '/lab/ledger', api: LAB },
  { pattern: '/lab/playbook', path: '/lab/playbook', api: LAB },
  { pattern: '/lab/radar', path: '/lab/radar', api: LAB },
  { pattern: '/funnel', path: '/funnel' },
  { pattern: '/funnel/archive', path: '/funnel/archive' },
  { pattern: '/funnel/attribution', path: '/funnel/attribution' },
  { pattern: '/funnel/journeys', path: '/funnel/journeys' },
  { pattern: '/funnel/lead-magnets', path: '/funnel/lead-magnets' },
  { pattern: '/agents', path: '/agents' },
  { pattern: '/skills', path: '/skills' },
  { pattern: '/skills/$slug', path: '/skills/pitch', api: withSkills(TREE), note: 'The skills tree fixture, so the skill exists' },
  { pattern: '/skills/import', path: '/skills/import' },
  { pattern: '/skills/new', path: '/skills/new' },
  // W14: the phone's screens (approvals, notifications, capture); desktop width shows approvals as list plus detail.
  { pattern: '/approvals', path: '/approvals' },
  { pattern: '/approvals/$approvalId', path: '/approvals/ap-post', note: 'The W14 mock lists ap-post (pending, with its cost line)' },
  { pattern: '/notifications', path: '/notifications' },
  { pattern: '/capture', path: '/capture' },
  { pattern: '/n/$notificationId', path: '/n/n-visual', redirectsTo: '/notifications', note: 'The hop asks for the target; an unknown id says so with a link to the list' },
  { pattern: '/compute', path: '/compute' },
  // W13-18: in a browser the page says where This Mac opens; its Terminal and Editor run only in the app.
  { pattern: '/compute/this-mac', path: '/compute/this-mac', note: "Outside the FounderOS app: the page says This Mac's terminal opens in the app" },
  {
    pattern: '/compute/$computerId',
    path: '/compute/cmp1',
    api: withCompute({ source: 'not_set_up', computers: [mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped' })] }),
    note: 'One stopped computer, so the id exists',
  },
  // 2.2 T: Terminals. In a browser tab there is no bridge to the PTY daemon, so the page says the terminals open in
  // the FounderOS app; the e2e mock's default terminals routes answer empty lists (a fresh install).
  { pattern: '/terminals', path: '/terminals', note: 'A fresh install in a browser tab: no projects, and local terminals open in the app' },
  {
    pattern: '/terminals/$workspaceId',
    path: '/terminals/01900000-0000-7000-8000-00000000a001',
    note: 'A workspace id the fresh install does not have: the page says so',
  },
  { pattern: '/brain', path: '/brain' },
  { pattern: '/brain/tree', path: '/brain/tree', redirectsTo: '/brain' },
  { pattern: '/brain/files', path: '/brain/files' },
  { pattern: '/brain/ask', path: '/brain/ask' },
  { pattern: '/connections', path: '/connections' },
  { pattern: '/usage', path: '/usage' },
  { pattern: '/usage/billing', path: '/usage/billing' },
  { pattern: '/usage/budgets', path: '/usage/budgets' },
  { pattern: '/usage/credits', path: '/usage/credits' },
  { pattern: '/usage/models', path: '/usage/models' },
  { pattern: '/usage/spend', path: '/usage/spend' },
  { pattern: '/usage/spend/$by/$key', path: '/usage/spend/agent/a2', api: SPEND, note: 'Two ledger events, so the agent has spend' },
  { pattern: '/blueprint', path: '/blueprint' },
  { pattern: '/settings', path: '/settings' },
  { pattern: '/settings/appearance', path: '/settings/appearance' },
  { pattern: '/settings/danger', path: '/settings/danger' },
  { pattern: '/settings/models', path: '/settings/models' },
  { pattern: '/settings/notifications', path: '/settings/notifications' },
  { pattern: '/settings/people', path: '/settings/people' },
  { pattern: '/settings/security', path: '/settings/security' },
  { pattern: '/settings/setup', path: '/settings/setup' },
  { pattern: '/welcome', path: '/welcome' },
  { pattern: '/mfa', path: '/mfa', note: 'Two-step sign-in set-up (W01-SEC-06b), before Set up' },
  { pattern: '/join', path: '/join' },
  { pattern: '/join/$token', path: `/join/${INVITE_TOKEN}`, api: withInvite(), signedOut: true, note: 'Signed out with an open invite' },
  {
    pattern: '/connect',
    path: '/connect?reason=unreachable&server=http%3A%2F%2F127.0.0.1%3A8801',
    signedOut: true,
    note: "The packaged app's can't-reach-your-server page (W02-19); it calls no API",
  },
  { pattern: '/login', path: '/login', signedOut: true },
  { pattern: '/register', path: '/register', signedOut: true },
];

/** Routes the probes visit (a redirect is probed at its target). */
export const PROBED_ROUTES = VIS_ROUTES.filter((r) => !r.redirectsTo && (!VISUAL_ONLY || VISUAL_ONLY.includes(r.pattern)));

/** A file-name-safe id for a route. */
export function routeId(r: Pick<VisRoute, 'pattern'>): string {
  return r.pattern === '/' ? 'home' : r.pattern.slice(1).replace(/[/$]+/g, '-');
}

/** Routes whose pages are settings tabs (the bounce probe's Settings cases, W03-05). */
export const SETTINGS_TABS = VIS_ROUTES.filter((r) => r.pattern.startsWith('/settings'));

/**
 * CR30: the shared frame (the top bar, the sidebar and the dock) is the same
 * components on every route of a module, so its triggers are probed once per
 * module, on the module's representative route: its shortest probed pattern
 * (the module's own root where it has one), first in this list on a tie. A
 * module is a path's first segment (Home is ''). Route-specific triggers (in
 * `main`) run on every route. FOS_VISUAL_FRAME_EVERYWHERE=1 probes the frame
 * on every route again (a partial run, or a check against the old way).
 */
export const FRAME_LANDMARKS = ['topbar', 'sidebar', 'dock'] as const;
export const FRAME_EVERYWHERE = process.env.FOS_VISUAL_FRAME_EVERYWHERE === '1';

const moduleKey = (pattern: string) => pattern.split('/')[1] ?? '';
const depth = (pattern: string) => pattern.split('/').filter(Boolean).length;

/** Each module's representative route for the shared frame (from every probed route, whatever FOS_VISUAL_ONLY says). */
export const FRAME_REPRESENTATIVES: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const r of VIS_ROUTES.filter((x) => !x.redirectsTo)) {
    const m = moduleKey(r.pattern);
    const cur = out[m];
    if (cur === undefined || depth(r.pattern) < depth(cur)) out[m] = r.pattern;
  }
  return out;
})();

/** The route whose run probes `pattern`'s shared-frame triggers. */
export const frameRepresentative = (pattern: string): string => FRAME_REPRESENTATIVES[moduleKey(pattern)] ?? pattern;

/** Whether a trigger in `landmark` is probed on this route (always in `main`; the frame only on the representative). */
export function probesFrameHere(pattern: string, landmark: string): boolean {
  if (!(FRAME_LANDMARKS as readonly string[]).includes(landmark)) return true;
  return FRAME_EVERYWHERE || frameRepresentative(pattern) === pattern;
}

/** The skip reason a shared-frame trigger gets on a route that isn't its module's representative. */
export const frameSkipReason = (pattern: string) => `shared frame: probed once for the module on ${frameRepresentative(pattern)} (CR30)`;
