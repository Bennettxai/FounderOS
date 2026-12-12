/**
 * M11-U08: every /usage route in the honesty runner. With every connection
 * Not set up, the views that read FounderOS Compute (credits), a model
 * provider (Models) or Stripe (Billing) show Not set up plus a Set up link,
 * and no number renders in a region that depends on them. The ledger's own
 * totals come from FounderOS's records, so they aren't connection numbers.
 */
export const USAGE_HONESTY_CASES = [
  { path: '/usage', sources: ['miosa' as const], numberFree: '[data-depends]', ready: '[data-testid="usage-overview"], [data-testid="usage-empty"]' },
  { path: '/usage/spend', sources: [], numberFree: '[data-depends]', ready: '[data-testid="usage-spend"]' },
  { path: '/usage/budgets', sources: [], numberFree: '[data-depends]', ready: '[data-testid="usage-budgets"]' },
  { path: '/usage/credits', sources: ['miosa' as const], numberFree: '[data-depends]', ready: '[data-testid="usage-credits"]' },
  { path: '/usage/models', sources: ['llm' as const], numberFree: '[data-depends]', ready: '[data-testid="usage-models"]' },
  { path: '/usage/billing', sources: ['stripe' as const], numberFree: '[data-depends]', ready: '[data-testid="usage-billing"]' },
];
