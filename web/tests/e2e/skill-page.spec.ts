import { expect, test } from './fixtures';
import { API_URL, E2E_WORKSPACE_ID } from './mock-api';
import { withAgents } from './mocks/agents';
import { withSkills } from './mocks/skills';
import { TREE } from './skills-data';

/**
 * M08-U04: the skill page. Editing saves a new version, and its Changes show the diff; a stale save shows
 * the 409 message; link and unlink an agent; a dependency cycle shows the
 * refusal.
 */
test.use({
  apiOptions: withSkills(TREE, withAgents({ agents: [{ id: 'agent-rep', slug: 'rep', name: 'Rep', department_id: 'd-sales' }, { id: 'agent-closer', slug: 'closer', name: 'Closer', department_id: 'd-sales' }] })),
  expectedHttpErrors: ['/api/v1/fos/skills/pitch/body', '/api/v1/fos/skills/research/deps'],
});

test('edit saves a new version', async ({ page }) => {
  await page.goto('/skills/pitch');
  const before = await page.getByTestId('skill-version').innerText();
  await expect(page.getByTestId('skill-versions').getByTestId('skill-version-row')).toHaveCount(1);
  await page.getByTestId('skill-actions').click();
  await page.getByTestId('skill-action-edit').click();
  const text = page.getByTestId('skill-editor-text');
  await text.fill('---\nname: pitch\ndescription: Pitch the offer on a call, then ask for the meeting.\n---\n\nOpen with the result.\n');
  await page.getByTestId('skill-save').click();
  await expect(page.getByTestId('skill-editor')).toHaveCount(0);
  await expect(page.getByTestId('skill-version')).not.toHaveText(before);
  await expect(page.getByTestId('skill-description')).toContainText('then ask for the meeting');
  await expect(page.getByTestId('skill-versions').getByTestId('skill-version-row')).toHaveCount(2);
  // The version diff (the library's diff): the newest row's Changes against the one before it; the first version has none.
  const rows = page.getByTestId('skill-versions').getByTestId('skill-version-row');
  await expect(rows.last().getByTestId('skill-version-changes')).toHaveCount(0);
  await rows.first().getByTestId('skill-version-changes').click();
  const diff = page.getByTestId('skill-version-diff').locator('[data-slot="diff"]');
  await expect(diff.locator('[data-kind="add"]').filter({ hasText: 'Open with the result.' })).toHaveCount(1);
  await expect(diff.locator('[data-kind="add"]').filter({ hasText: 'then ask for the meeting' })).toHaveCount(1);
  expect(await diff.locator('[data-kind="del"]').count()).toBeGreaterThan(0);
});

test('a stale save shows the 409 message', async ({ page }) => {
  await page.goto('/skills/pitch');
  await page.getByTestId('skill-actions').click();
  await page.getByTestId('skill-action-edit').click();
  // Someone else saves first.
  await page.evaluate(
    async ([url, ws]) => {
      const s = await (await fetch(`${url}/api/v1/fos/skills/pitch`, { credentials: 'include', headers: { 'X-Workspace-ID': ws } })).json();
      await fetch(`${url}/api/v1/fos/skills/pitch/body`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'X-Workspace-ID': ws, 'If-Match': s.current_sha, 'content-type': 'application/json' },
        body: JSON.stringify({ body: '---\nname: pitch\ndescription: Their newer version.\n---\n\nTheirs.\n' }),
      });
    },
    [API_URL, E2E_WORKSPACE_ID],
  );
  await page.getByTestId('skill-editor-text').fill('---\nname: pitch\ndescription: My edit.\n---\n\nMine.\n');
  await page.getByTestId('skill-save').click();
  await expect(page.getByTestId('skill-stale')).toContainText('Someone saved a newer version; reload to see it');
  await page.getByTestId('skill-reload').click();
  await expect(page.getByTestId('skill-description')).toContainText('Their newer version.');
});

test('link and unlink an agent', async ({ page }) => {
  await page.goto('/skills/research');
  const used = page.getByTestId('skill-used-by');
  await expect(used.getByTestId('skill-used-by-empty')).toBeVisible();
  await used.getByRole('combobox', { name: 'Link an agent' }).click();
  await page.getByTestId('skill-link-option').filter({ hasText: 'Closer' }).click();
  await expect(used.getByTestId('skill-used-by-row')).toHaveCount(1);
  await expect(used.getByTestId('skill-used-by-row')).toContainText('Follows the latest version');
  await used.getByTestId('skill-unlink').click();
  await expect(used.getByTestId('skill-used-by-empty')).toBeVisible();
});

test('a dependency cycle shows the refusal', async ({ page }) => {
  await page.goto('/skills/research');
  const deps = page.getByTestId('skill-deps');
  await expect(deps.getByTestId('skill-used-in')).toContainText('pitch');
  await deps.getByRole('combobox', { name: 'Add a skill it builds on' }).click();
  await page.getByTestId('skill-dep-option').filter({ hasText: 'pitch' }).click();
  await expect(deps.getByTestId('skill-dep-error')).toContainText('That would make a cycle: research → pitch → research.');
  // A dependency that closes nothing is added.
  await deps.getByRole('combobox', { name: 'Add a skill it builds on' }).fill('');
  await deps.getByRole('combobox', { name: 'Add a skill it builds on' }).click();
  await page.getByTestId('skill-dep-option').filter({ hasText: 'invoice' }).click();
  await expect(deps.getByTestId('skill-builds-on')).toContainText('invoice');
});

test('a draft shows its banner; the brain state is on the page', async ({ page }) => {
  await page.goto('/skills/lonely');
  await expect(page.getByTestId('skill-draft-banner')).toContainText('Draft: flesh it out before agents rely on it');
  await expect(page.getByTestId('skill-brain').getByTestId('skill-index')).toHaveAttribute('data-state', 'not_configured');
  await page.getByTestId('skill-raw').click();
  await expect(page.getByTestId('skill-what')).toContainText('name: lonely');
});
