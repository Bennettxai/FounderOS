/**
 * M03-U09 and W10-21: the Content Lab routes in the honesty runner. With every
 * connection Not set up, Go can't reach the service, so each route answers its
 * page shell: the frame names the missing service once with a Set up link to
 * /connections#contentlab and, because Go's status reports the Apify key
 * missing too, one to /connections#apify; every region keeps its place with its
 * own Not configured chip and Set up link, and no number renders in any region
 * that depends on them (`[data-depends]`).
 */
const SOURCES = ['contentlab' as const, 'apify' as const];
export const LAB_HONESTY_CASES = ['/lab', '/lab/radar', '/lab/breakouts', '/lab/playbook', '/lab/ideas', '/lab/ledger'].map((path) => ({ path, sources: SOURCES, numberFree: '[data-depends]' }));

export const LAB_HONESTY_PATHS: readonly string[] = LAB_HONESTY_CASES.map((c) => c.path);

/**
 * The regions each Lab route keeps in every state (W10-21, the layout-kept
 * assertion for W11): the `data-layout` ids the page renders whether it is
 * ready, empty, thin or not configured.
 */
export const LAB_KEPT_REGIONS: Record<string, readonly string[]> = {
  '/lab': ['lab-top.band', 'lab-top.heroes', 'lab-top.widgets', 'lab-top.network', 'lab-top.breakouts', 'lab-today.brief', 'lab-today.posts', 'lab-today.launches', 'lab-today.next', 'lab-today.pipeline', 'lab-today.ledger'],
  '/lab/radar': ['lab-radar.filters', 'lab-radar.open', 'lab-radar.timeline', 'lab-radar.pings', 'lab-radar.watching', 'lab-radar.tide', 'lab-radar.rising', 'lab-radar.lead', 'lab-radar.sources'],
  '/lab/breakouts': ['lab-breakouts.filters', 'lab-breakouts.field', 'lab-breakouts.cards'],
  '/lab/playbook': ['lab-playbook.families', 'lab-playbook.beats', 'lab-playbook.pace', 'lab-playbook.lifts', 'lab-playbook.dna', 'lab-playbook.gaps', 'lab-playbook.rules'],
  '/lab/ideas': ['lab-ideas.list', 'lab-ideas.detail'],
  '/lab/ledger': ['lab-ledger.calibration', 'lab-ledger.reliability', 'lab-ledger.predictors', 'lab-ledger.predictions', 'lab-ledger.tests', 'lab-ledger.forecasts'],
};
