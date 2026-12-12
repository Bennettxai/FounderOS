/**
 * M04-U07: the Funnel tabs in the honesty runner. With every connection Not
 * set up, Overview, Journeys and Archive show Not set up with Set up links to
 * /connections#attio and #gohighlevel, Attribution to #trakyo, and no stage
 * number renders in any region that depends on them. The lead magnets
 * register never needs a key (an empty register shows no number).
 */
const CRM = ['attio' as const, 'gohighlevel' as const];
export const FUNNEL_HONESTY_CASES = [
  { path: '/funnel', sources: CRM, numberFree: '[data-depends]' },
  { path: '/funnel/journeys', sources: CRM, numberFree: '[data-depends]' },
  { path: '/funnel/archive', sources: CRM, numberFree: '[data-depends]' },
  { path: '/funnel/attribution', sources: ['trakyo' as const], numberFree: '[data-depends]' },
  { path: '/funnel/lead-magnets', sources: [], numberFree: 'main' },
];

export const FUNNEL_HONESTY_PATHS: readonly string[] = FUNNEL_HONESTY_CASES.map((c) => c.path);
