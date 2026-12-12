/**
 * M01-U11: Home in the honesty runner (SPEC §6.7, M01 §9). With every
 * connection Not set up, `/` reads three: cloud computers and credits need
 * FounderOS Compute (miosa), the next invoice needs Stripe, and adding an
 * agent or starting an edit needs a model key (llm). Each region that
 * depends on one carries data-depends, shows Not configured or Not set up
 * with its Set up link, and holds no number. The spend total and the
 * checklist count come from the ledger and Settings, not a connection.
 * W04 adds the business: revenue, inbound and revenue by source need a CRM
 * (attio), brain freshness OptimalEngine, and the audience Content Lab.
 */
export const HOME_HONESTY_CASES = [
  { path: '/', sources: ['miosa' as const, 'stripe' as const, 'llm' as const, 'attio' as const, 'optimalengine' as const, 'contentlab' as const], numberFree: '[data-depends]', ready: '[data-section="computers"][data-state="not_configured"]' },
];
export const HOME_HONESTY_PATHS = HOME_HONESTY_CASES.map((c) => c.path);
