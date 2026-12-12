import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { dept, firstOf, openBrain, restPoint } from './brain-helpers';
import { withBrain } from './mocks/brain';
import { withAgents } from './mocks/agents';

/**
 * W06-37: the Brain's screen context for the chat dock (SPEC §7.5) on the
 * one page: selected_ids is the selected node, else the focused department;
 * the summary covers the OE state, the counts, the focused department's
 * agents, skills and files, the section in view and the open card.
 */
test.use({ apiOptions: withBrain({}, withAgents({}, { connections: 'live', fakes: ['llm'] })) });

type Ctx = { route: string; selected_ids: string[]; summary: string };

async function send(page: Page, api: { calls: { method: string; url: URL; body: unknown }[] }): Promise<Ctx> {
  const n = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length;
  // The dock's bar stands down over the stage: open the dock from the top bar instead.
  await page.getByTestId('chat-dock-toggle').click();
  const box = page.getByRole('textbox', { name: /Message the team|Message/ }).last();
  await box.fill('what is on this screen?');
  await box.press('Enter');
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).length).toBeGreaterThan(n);
  const post = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/messages')).at(-1)!;
  return (post.body as { screen_context: Ctx }).screen_context;
}

test('the focused department, then the open card, in selected_ids and the summary', async ({ page, api }) => {
  await openBrain(page);
  const sales = dept('Sales');
  const agent = await firstOf(page, 'agent', 'Sales');
  const seat = await restPoint(page, sales.id);
  await page.mouse.click(seat.x, seat.y);
  await expect(page.getByTestId('brain-focus-chip')).toContainText('Sales');
  let ctx = await send(page, api);
  expect(ctx.route).toBe('/brain');
  expect(ctx.selected_ids).toEqual([sales.id]);
  expect(ctx.summary).toContain('The brain is live');
  expect(ctx.summary).toMatch(/Drawn: 8 departments, \d+ agents, \d+ skills, \d+ files\./);
  expect(ctx.summary).toContain('Focused department: Sales (brain folder sales, 61 files).');
  expect(ctx.summary).toContain(`Its agents: `);
  expect(ctx.summary).toContain(agent.label);
  expect(ctx.summary).toContain('Its skills: ');
  expect(ctx.summary).toContain('Section in view: the graph.');
  expect(ctx.summary.length).toBeLessThanOrEqual(4000);

  // The open card wins selected_ids.
  await page.getByTestId('chat-dock-toggle').click();
  await page.keyboard.press('Escape');
  await page.locator('[data-kg-canvas]').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('brain-card');
  await expect(card).toBeVisible();
  const title = (await card.getAttribute('aria-label'))!.replace(/^Agent: /, '');
  ctx = await send(page, api);
  expect(ctx.selected_ids).toHaveLength(1);
  expect(ctx.selected_ids[0]).toMatch(/^agent:/);
  expect(ctx.summary).toContain(`Open card: agent ${title.trim()}`);
});

test('the section in view', async ({ page, api }) => {
  await openBrain(page, '/brain/files');
  await expect(page.getByTestId('brain-section-files')).toBeInViewport();
  const ctx = await send(page, api);
  expect(ctx.summary).toContain('Section in view: Files.');
  expect(ctx.selected_ids).toEqual([]);
});
