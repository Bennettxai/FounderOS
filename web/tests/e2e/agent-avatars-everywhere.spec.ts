import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { team } from './agents-fixtures';
import type { MockApiOptions } from './mock-api';
import { withAgents } from './mocks/agents';
import { layoutStates as blueprintStates } from './mocks/blueprint';
import { layoutStates as brainStates } from './mocks/brain';
import { layoutStates as homeStates } from './mocks/home';
import { layoutStates as usageStates } from './mocks/usage';
import { studioLibrary } from './studio-helpers';

/**
 * W05-12 and W05-15: wherever an agent appears it is its character, never a
 * letter. Every element marked with an agent (data-agent-id) holds an
 * avatar (data-agent-avatar), and no agent's avatar-fallback holds text.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function audit(page: Page, where: string, min = 1) {
  const r = await page.evaluate(() => {
    const marked = [...document.querySelectorAll('[data-agent-id]')];
    const missing = marked.filter((el) => !el.matches('[data-agent-avatar]') && !el.querySelector('[data-agent-avatar]')).map((el) => el.outerHTML.slice(0, 120));
    const letters = [...document.querySelectorAll('[data-agent-id] [data-slot="avatar-fallback"], [data-agent-avatar] [data-slot="avatar-fallback"]')]
      .filter((el) => /\S/.test(el.textContent ?? ''))
      .map((el) => el.outerHTML.slice(0, 120));
    return { avatars: document.querySelectorAll('[data-agent-avatar]').length, missing, letters };
  });
  expect(r.missing, `${where}: marked agents without an avatar`).toEqual([]);
  expect(r.letters, `${where}: letters instead of a character`).toEqual([]);
  expect(r.avatars, `${where}: avatars drawn`).toBeGreaterThanOrEqual(min);
}

test.describe('agents module', () => {
  test.use({ apiOptions: team({ deliverables: [{ agent_id: 'agent-ada', title: 'Launch post', summary: 'A draft for Friday' }] }) });

  test('agents module', async ({ page }) => {
    // Roster cards.
    await page.goto('/agents');
    await expect(page.getByTestId('agent-card').first()).toBeVisible();
    await audit(page, 'roster', 6);
    // Review and Activity.
    await page.getByRole('tab', { name: 'Review' }).click();
    await expect(page.getByTestId('deliverable').first()).toBeVisible();
    await audit(page, 'review', 1);
    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(page.getByTestId('activity-item').first()).toBeVisible();
    await audit(page, 'activity', 1);
    // The sheet: header, Works with, Run feed.
    await page.goto('/agents?agent=agent-bo&sheet_tab=works_with');
    await expect(page.getByTestId('works-with-item').first()).toBeVisible();
    await expect(page.getByTestId('sheet-header').locator('[data-agent-avatar]')).toHaveAttribute('data-agent-id', 'agent-bo');
    await audit(page, 'sheet works with', 2);
    await page.goto('/agents?agent=agent-ada&sheet_tab=runs');
    await expect(page.getByTestId('run-row').first()).toBeVisible();
    await audit(page, 'sheet run feed', 2);
    // The Add and Edit dialogs.
    await page.getByTestId('agent-actions').click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await expect(page.getByTestId('agent-form-avatar').locator('[data-agent-avatar]')).toHaveAttribute('data-agent-id', 'agent-ada');

    // /chat: the rail, the thread author, New chat, approval cards.
    await page.goto('/chat');
    await page.getByTestId('new-chat').click();
    await expect(page.getByTestId('new-chat-agent').first()).toBeVisible();
    await audit(page, 'new chat', 4);
    await page.getByTestId('new-chat-agent').filter({ hasText: 'Ada' }).click();
    await expect(page.getByTestId('agent-thread')).toHaveAttribute('aria-label', 'Chat: Ada');
    const box = page.getByTestId('agent-thread').getByRole('textbox').first();
    await box.fill('write it [[tool:agents_demo_write]]');
    await box.press('Enter');
    await expect(page.getByTestId('approval-card')).toBeVisible();
    await expect(page.locator('[data-testid="message"][data-role="assistant"][data-status="done"]')).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator('[data-testid="message"][data-role="assistant"] [data-agent-avatar]').first()).toHaveAttribute('data-agent-id', 'agent-ada');
    await audit(page, 'chat thread', 3);

    // The dock's thread picker.
    await page.goto('/agents');
    await expect(page.getByTestId('agent-card').first()).toBeVisible();
    await page.keyboard.press(`${MOD}+j`);
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock).toBeVisible();
    await dock.getByTestId('thread-picker').click();
    await expect(page.getByRole('option', { name: 'Ada' })).toBeVisible();
    await audit(page, 'dock picker', 1);
  });

  test('subagent parts', async ({ page }) => {
    // An agents_delegate row is the kit's Subagent, whose avatar slot (L-W05-2, kit v1.1.0) holds the
    // delegated agent's character inside the kit's frame, never its initials.
    await page.goto('/chat');
    await page.getByTestId('new-chat').click();
    await page.getByTestId('new-chat-agent').filter({ hasText: 'Conductor' }).click();
    // The thread swaps in once the direct chat opens; typing before that lands in the team thread's box.
    await expect(page.getByTestId('agent-thread')).toHaveAttribute('aria-label', 'Chat: Conductor');
    const box = page.getByTestId('agent-thread').getByRole('textbox').first();
    await box.fill('[[delegate:ada]] draft the launch post');
    await box.press('Enter');
    const row = page.getByTestId('subagent');
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row).toContainText('Delegated to Ada');
    const face = row.locator('[data-slot="avatar-node"] [data-agent-avatar]');
    await expect(face).toHaveAttribute('data-agent-id', 'agent-ada');
    await expect(row.locator('[data-slot="avatar-fallback"]')).toHaveCount(0);
    await audit(page, 'subagent', 1);
  });
});

/**
 * W05-15: the other workstreams' screens. Each swaps in <AgentAvatar> or the
 * atlas itself (W04 Home and Usage, W06 Brain, W08 Blueprint, W09 Studio, W02
 * notifications); this checks the result. Canvases are checked through their
 * screen-reader tables, whose agent rows carry data-agent-avatar. Each route
 * runs on its own module's ready mock, so it has agents to draw.
 *
 * The Studio team is the Team sheet (`/studio?sheet=team`): W05 §7 names
 * `/studio/team`, a route Studio never had (W09 §3.16 makes Team a sheet).
 */
const EVERY_ROUTE: { path: string; api: () => MockApiOptions }[] = [
  // Home is /home in 2.2 (P-16; / lands on Work, which has no chat dock, CR80).
  { path: '/home', api: () => team({}, homeStates.ready!.api) },
  { path: '/brain', api: () => brainStates.ready.api as MockApiOptions },
  { path: '/usage/spend', api: () => usageStates.ready!.api as MockApiOptions },
  { path: '/studio?sheet=team', api: () => studioLibrary({}, withAgents({ studioAgent: true })) },
  { path: '/blueprint', api: () => blueprintStates.ready.api as MockApiOptions },
];

test.describe('every route', () => {
  for (const r of EVERY_ROUTE) {
    test.describe(r.path, () => {
      test.use({ apiOptions: r.api() });
      test(`every route: ${r.path}`, async ({ page }) => {
        await page.goto(r.path);
        await expect(page.locator('[data-agent-avatar]').first()).toBeAttached({ timeout: 20_000 });
        await audit(page, r.path, 1);
      });
    });
  }

  test.describe('notifications', () => {
    // A chat reply's notice names its agent in metadata.agent_id (W14, 86c01e20); a system notice names none.
    test.use({
      apiOptions: team({}, {
        unread: 2,
        notifications: [
          { id: 'n-reply', title: 'Ada replied', body: 'The launch post is ready', created_at: '2026-11-25T09:00:00Z', is_read: false, metadata: { href: '/chat?thread=t-1', source: 'founderos', agent_id: 'agent-ada' } },
          { id: 'n-system', title: 'Backup finished', created_at: '2026-11-25T08:00:00Z', is_read: false, metadata: { source: 'founderos' } },
        ],
      }),
    });
    test('the notification sheet', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: /Notifications/ }).first().click();
      const inbox = page.getByTestId('notifications-inbox');
      await expect(inbox.getByText('Ada replied')).toBeVisible();
      // The kit's avatar slot (L-W05-3) holds Ada's character; the system notice has no avatar.
      await expect(inbox.locator('[data-slot="avatar-node"] [data-agent-avatar]')).toHaveCount(1);
      await expect(inbox.locator('[data-slot="avatar-node"] [data-agent-avatar]')).toHaveAttribute('data-agent-id', 'agent-ada');
      await audit(page, 'notifications', 1);
    });
  });
});
