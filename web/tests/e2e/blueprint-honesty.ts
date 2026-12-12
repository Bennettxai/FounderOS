/**
 * M09-U05: the Blueprint in the honesty runner. With every connection Not
 * set up, the Ask bar is disabled and says Not set up with a Set up link to
 * /connections#llm, and no number renders in it. The canvas's counts come
 * from the registries, not a connection, so they may show.
 */
export const BLUEPRINT_HONESTY_CASES = [{ path: '/blueprint', sources: ['llm' as const], numberFree: '[data-depends="llm"]' }];

export const BLUEPRINT_HONESTY_PATHS: readonly string[] = BLUEPRINT_HONESTY_CASES.map((c) => c.path);
