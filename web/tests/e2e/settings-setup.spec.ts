import type { Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { API_URL } from './mock-api';
import { settingsState } from './mocks/settings';

// M12-U08: the checklist ticks itself: when the fake llm key goes live, its
// step flips to Checked without a reload (a connections event refreshes it).
const state = settingsState();
test.use({ apiOptions: { settings: { state } } });

test('a key going live flips its step to Checked without a reload', async ({ page }) => {
  let release: () => void = () => {};
  const live = new Promise<void>((r) => (release = r));
  // Hold the workspace event stream until the key goes live, then send the event.
  await page.route(`${API_URL}/api/v1/fos/events**`, async (route: Route) => {
    await live;
    const ev = { id: '41', topic: 'connections', type: 'connections.state_changed', subject_id: 'llm', at: '2026-11-22T10:01:00Z', data: { slug: 'llm', from: 'key_saved', to: 'live' } };
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': route.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true' },
      body: `retry: 3600000\n\nid: 41\nevent: connections\ndata: ${JSON.stringify(ev)}\n\n`,
    });
  });
  await page.goto('/settings/setup');
  const step = page.locator('[data-step="keys.llm"]');
  await expect(step).toHaveAttribute('data-status', 'open');
  await expect(step.locator('a[href$="/connections#llm"]')).toBeVisible();
  await expect(page.getByTestId('setup-totals')).toContainText('2 checked by FounderOS, 0 marked by you');

  state.connections.llm = 'live';
  release();
  await expect(step).toHaveAttribute('data-status', 'verified');
  await expect(step).toContainText('Checked');
});

test('manual steps are ticked by hand; auto steps have no checkbox', async ({ page }) => {
  await page.goto('/settings/setup');
  await expect(page.locator('[data-step="foundation.departments"]').getByRole('checkbox')).toHaveCount(0);
  const recovery = page.locator('[data-step="manual.recovery"]');
  await recovery.getByRole('checkbox').click();
  await expect(recovery).toHaveAttribute('data-status', 'marked');
  await expect(recovery).toContainText('Marked');
});
