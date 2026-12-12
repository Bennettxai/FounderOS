import { expect, test } from '../fixtures';
import { GLANCE_NOT_SET_UP, withW14 } from '../mocks/w14';
import { openPhone } from './modes';

// W14-04 (with the flicker harness at 390, tests/visual FOS_VISUAL_PHONE):
// master §3.3 at phone width. Every phone-first screen keeps its regions
// whether its sources are not set up (a fresh install), set up with no rows
// (the W11 empty fixtures), or ready: each card shows its own state, and no
// screen is replaced by one empty block.

const REGIONS: Record<string, string[]> = {
  '/': ['glance-revenue', 'glance-needs-you', 'glance-usage', 'glance-compute'],
  '/approvals': ['approvals-list'],
  '/notifications': ['notifications-page'],
  '/capture': ['capture-form'],
  '/chat': ['phone-chats'],
  '/studio': ['to-review', 'phone-studio-chat'],
  '/studio/calendar': ['phone-agenda'],
  '/compute': ['compute-summary'],
};

const MODES = {
  not_set_up: withW14({ glance: GLANCE_NOT_SET_UP, approvals: [] }),
  empty: { data: 'empty' as const },
  ready: withW14({}, { connections: 'live' }),
};

for (const [mode, apiOptions] of Object.entries(MODES)) {
  test.describe(mode, () => {
    test.use({ apiOptions });
    for (const [path, regions] of Object.entries(REGIONS)) {
      test(`layout kept: ${path}`, async ({ page }) => {
        await openPhone(page, path);
        for (const r of regions) await expect(page.getByTestId(r), `${path} ${r}`).toBeVisible();
        if (path === '/studio/calendar') await expect(page.getByTestId('agenda-day')).toHaveCount(14);
        await expect(page.getByTestId('phone-bar')).toBeVisible();
      });
    }
  });
}
