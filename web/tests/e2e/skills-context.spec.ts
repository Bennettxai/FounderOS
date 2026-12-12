import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { withAgents } from './mocks/agents';
import { withSkills } from './mocks/skills';
import { firstLeaf, openTree } from './skills-data';

/**
 * W07-20: the screen context the chat dock sends (SPEC §7.5). selected_ids
 * is the open skill, else the focused domain. The summary has the counts,
 * the focused domain's groups, the replay's state and the open reader's fields.
 */
test.use({ apiOptions: withSkills({ fixture: 79 }, withAgents({}, { connections: 'live', fakes: ['llm'] })), viewport: { width: 1440, height: 900 } });

type Ctx = { route: string; selected_ids: string[]; summary: string };

async function send(page: Page, api: { calls: { method: string; url: URL; body: unknown }[] }): Promise<Ctx> {
  const n = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length;
  // The dock's bar stands down over the tree: open the dock from the top bar.
  await page.getByTestId('chat-dock-toggle').click();
  const box = page.getByRole('textbox', { name: /Message the team|Message/ }).last();
  await box.fill('what is on this screen?');
  await box.press('Enter');
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length).toBeGreaterThan(n);
  const post = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).at(-1)!;
  await page.keyboard.press('Escape');
  return (post.body as { screen_context: Ctx }).screen_context;
}

test('counts, then the focused domain and its groups, then the open skill', async ({ page, api }) => {
  await openTree(page);
  let ctx = await send(page, api);
  expect(ctx.route).toBe('/skills');
  expect(ctx.summary).toContain('79 skills in 9 domains, 8 unused');
  expect(ctx.selected_ids).toEqual([]);

  await page.getByTestId('skills-tabs').getByText('Content 26').click();
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-focus', 'Content');
  ctx = await send(page, api);
  expect(ctx.selected_ids).toEqual(['Content']);
  expect(ctx.summary).toMatch(/Focused domain Content; its groups: \w+/);

  // The open reader wins: its skill and fields.
  const f = firstLeaf('Content');
  await page.getByTestId(`skills-grid-card`).filter({ hasText: f.leaf.name }).first().click();
  await expect(page.getByTestId('skills-reader')).toBeVisible();
  const n = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length;
  await page.keyboard.press('ControlOrMeta+j');
  const box = page.getByRole('textbox', { name: /Message the team|Message/ }).last();
  await box.fill('improve this');
  await box.press('Enter');
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length).toBeGreaterThan(n);
  ctx = (api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).at(-1)!.body as { screen_context: Ctx }).screen_context;
  expect(ctx.selected_ids).toHaveLength(1);
  expect(ctx.selected_ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ctx.summary).toContain(`Open skill ${f.leaf.slug} (Content / ${f.groupName})`);
  expect(ctx.summary).toMatch(/Status Live, version [0-9a-f]{12}, runs in 30 days \d+/);
});

test('the replay state is in the summary', async ({ page, api }) => {
  await openTree(page, '/skills?replay=1&t=2026-03-01T00:00:00.000Z');
  await expect(page.getByTestId('skills-replay')).toHaveAttribute('data-state', 'paused');
  const ctx = await send(page, api);
  expect(ctx.summary).toContain('The "Watch it grow" replay is paused at 1 Mar 2026.');
});
