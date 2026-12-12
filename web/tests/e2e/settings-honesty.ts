/**
 * M12's honesty cases (M12-U12): every Settings route, /welcome and /join,
 * rendered with every connection forced to not_set_up. A Settings view that
 * depends on a connection marks its region with data-depends="<slug>"; those
 * regions must hold no number, and must show Not set up plus a Set up link.
 */
export const SETTINGS_HONESTY_CASES = [
  { path: '/settings', sources: [], numberFree: '[data-depends]', ready: '[data-testid="modules-list"]' },
  { path: '/settings/people', sources: [], numberFree: '[data-depends]', ready: '[data-testid="members-table"]' },
  { path: '/settings/models', sources: ['llm'], numberFree: '[data-depends="llm"]', ready: '[data-testid="model-roles"]' },
  { path: '/settings/appearance', sources: [], numberFree: '[data-depends]', ready: '[data-slot="appearance-picker"]' },
  { path: '/settings/notifications', sources: [], numberFree: '[data-depends]', ready: '[data-testid="push-row"]' },
  { path: '/settings/security', sources: [], numberFree: '[data-depends]', ready: '[data-testid="sessions-table"]' },
  { path: '/settings/setup', sources: [], numberFree: '[data-depends]', ready: '[data-step="keys.llm"]' },
  { path: '/settings/danger', sources: [], numberFree: '[data-depends]', ready: 'text=Delete this workspace' },
  { path: '/welcome', sources: [], numberFree: '[data-depends]', ready: '[data-testid="step-rail"]' },
  { path: '/join', sources: [], numberFree: 'main', ready: '[data-testid="invite-dead"]' },
] as const;
