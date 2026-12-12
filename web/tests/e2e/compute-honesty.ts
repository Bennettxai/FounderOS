/**
 * M06-U11: /compute in the honesty runner. With every connection Not set up
 * the cloud views show Not set up plus a Set up link to /connections#miosa,
 * Macs still render, and no cloud number (count, rate, burn) renders. The
 * computer page's case needs a registry row, so compute.spec.ts covers it.
 */
export const COMPUTE_HONESTY_CASES = [
  { path: '/compute', sources: ['miosa' as const], numberFree: '[data-depends="miosa"]' },
  // W13-18: This Mac needs no connection; outside the app it shows only where it opens, and no number.
  { path: '/compute/this-mac', sources: [] as 'miosa'[], numberFree: 'main' },
];
