/**
 * W06 (M07-U10's cases on the one page): the Brain in the honesty runner.
 * With every connection Not set up the brain's state is none: the orb shows
 * Not set up and a Set up link to /connections#optimalengine, Ask also links
 * /connections#llm, the org rings still draw, and no number renders in any
 * region that depends on the brain. The deep links render the same page.
 */
export const BRAIN_HONESTY_CASES = [
  { path: '/brain', sources: ['optimalengine' as const, 'llm' as const], numberFree: '[data-depends="optimalengine"], [data-depends="llm"]' },
  { path: '/brain/files', sources: ['optimalengine' as const], numberFree: '[data-depends="optimalengine"]' },
  { path: '/brain/ask', sources: ['optimalengine' as const, 'llm' as const], numberFree: '[data-depends="optimalengine"], [data-depends="llm"]' },
];

export const BRAIN_HONESTY_PATHS: readonly string[] = BRAIN_HONESTY_CASES.map((c) => c.path);
