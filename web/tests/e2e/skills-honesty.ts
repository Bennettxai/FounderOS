/**
 * M08 and W07 in the honesty runner.
 *
 * - `/skills` (W07-15): the registry's own counts are real numbers that
 *   depend on no connection (a fresh install reads "0 skills" in the
 *   subline, a dot-digit 0 in the orb and "All 0" on the tabs). Only the
 *   brain's part must stay number free while the brain isn't set up: the
 *   subline then reads "Not indexed: brain not set up" with a Set up link.
 *   The layout kept in the empty and not-set-up states is the layout record's
 *   `empty` and `not_set_up` states (layout/skills.spec.ts) and
 *   skills-tree.spec.ts.
 * - The builder and the import state their limits as plain numbers that
 *   depend on no connection, so only brain regions must stay number free.
 */
export const SKILLS_HONESTY_PATHS = ['/skills'];

export const SKILLS_HONESTY_CASES = [
  { path: '/skills', sources: ['optimalengine'] as const, numberFree: '[data-depends="optimalengine"]' },
  { path: '/skills/new', sources: [] as const, numberFree: '[data-depends="optimalengine"]' },
  { path: '/skills/import', sources: [] as const, numberFree: '[data-depends="optimalengine"]' },
];
