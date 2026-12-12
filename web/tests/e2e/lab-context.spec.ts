import { expect, test } from './fixtures';
import { LAB_KEYED, LAB_IDS, labOptions } from './lab-helpers';
import { withAgents } from './mocks/agents';

/**
 * M03-U10, screen context (§7.5): each Lab route hands the dock the fork's
 * context (route, selected ids, a summary), and a message from the dock
 * carries it, the summary capped at 4,000 characters.
 */
test.use({ apiOptions: labOptions({}, withAgents({}, { ...LAB_KEYED, fakes: ['llm'] })) });

type Ctx = { route: string; selected_ids: string[]; summary: string };

for (const [path, route, id] of [
  ['/lab', '/lab', '00000000-0000-4000-8002-000000000022'],
  ['/lab/breakouts', '/lab/breakouts', null],
  [`/lab/ideas?idea=${LAB_IDS.idea1}`, '/lab/ideas', LAB_IDS.idea1],
] as const) {
  test(`${path}: a dock message carries the route, its ids and a capped summary`, async ({ page, api }) => {
    await page.goto(path);
    await expect(page.getByTestId('lab-frame')).toBeVisible();
    // The page's own regions have landed (each data region is marked data-depends).
    await expect(page.locator('[data-layout-content] [data-depends]').first()).toBeVisible();
    // CR21 on /lab: the dock's bar stands down while the turning network is on screen; scroll past it first.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const bar = page.getByTestId('chat-dock-bar');
    await bar.getByRole('textbox', { name: 'Message the team' }).fill('what is on this screen?');
    await bar.getByRole('textbox', { name: 'Message the team' }).press('Enter');
    await expect.poll(() => api.calls.some((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages'))).toBe(true);
    const post = api.calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages'))!;
    const ctx = (post.body as { screen_context: Ctx }).screen_context;
    expect(ctx.route).toBe(route);
    expect(ctx.selected_ids.length).toBeGreaterThan(0);
    if (id) expect(ctx.selected_ids).toContain(id);
    expect(ctx.summary.length).toBeGreaterThan(0);
    expect(ctx.summary.length).toBeLessThanOrEqual(4000);
  });
}
