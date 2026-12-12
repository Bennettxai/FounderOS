/**
 * M02-U11: Studio in the honesty runner (SPEC §6.7, M02 §3.3). With every
 * connection Not set up: the chat needs a model key (llm), the queue's cloud
 * section needs MIOSA, the calendar's posting needs Zernio, and no region
 * that depends on them shows a number. Footage's fresh install has nothing
 * indexed: the empty grid says so and no region depending on a connection
 * shows a number. W09 kept Footage's search layout when empty (W09-55), so
 * the kit's "0 items" line stays: that counts Studio's own index. The Queue's
 * summary numbers (W09-19) count Studio's own jobs; MIOSA's spend stays
 * number-free. Sheets and the other states are covered by studio-states.spec.ts.
 */
export const STUDIO_HONESTY_CASES = [
  { path: '/studio', sources: ['llm' as const], numberFree: '[data-depends="llm"], [data-testid="needs-you"], [data-testid="recent-threads"]' },
  { path: '/studio/queue', sources: ['miosa' as const], numberFree: '[data-depends="miosa"]' },
  { path: '/studio/footage', sources: [], numberFree: '[data-testid="footage-empty"], [data-depends]' },
  { path: '/studio/calendar', sources: ['zernio' as const], numberFree: '[data-depends="zernio"], [data-testid="unplaced"]' },
];
export const STUDIO_HONESTY_PATHS = STUDIO_HONESTY_CASES.map((c) => c.path);
