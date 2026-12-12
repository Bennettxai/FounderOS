/**
 * M05 in the honesty runner (SPEC §6.7, M05 §9). With every connection Not
 * set up there is no model provider: /agents and /chat show Not set up plus a
 * Set up link to /connections#llm, the composer is off, no assistant message
 * renders, and nothing that depends on the model shows a number. The agent
 * sheet's case (?agent=) opens over /agents with the built-in Conductor.
 */
export const AGENTS_HONESTY_CASES = [
  { path: '/agents', sources: ['llm' as const], numberFree: '[data-depends="llm"], [data-testid="chat-dock-bar"]' },
  { path: '/chat', sources: ['llm' as const], numberFree: '[data-role="assistant"], [data-testid="chat-dock-bar"]' },
];
