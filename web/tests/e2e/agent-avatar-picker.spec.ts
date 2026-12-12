import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/** W05-13: the avatar picker in the agent sheet header (§3.4). */
async function openSheet(page: Page, name = 'Bo') {
  await page.goto('/agents');
  await page.getByRole('button', { name: `Open ${name}` }).click();
  await expect(page.getByTestId('sheet-header')).toBeVisible();
  return page.getByTestId('sheet-header').locator('[data-agent-avatar]');
}

async function choose(page: Page, character: string, palette: string, accessory: string) {
  const picker = page.getByTestId('avatar-picker');
  await picker.getByTestId('avatar-characters').getByRole('radio', { name: character }).click();
  await picker.getByTestId('avatar-palettes').getByRole('radio', { name: palette }).click();
  await picker.getByTestId('avatar-accessories').getByRole('button', { name: accessory }).click();
  return picker;
}

test.describe('a manager', () => {
  test.use({ apiOptions: team() });

  test('choose and persist after reload', async ({ page, api }) => {
    const avatar = await openSheet(page);
    await expect(avatar).not.toHaveAttribute('data-chosen', '');
    await page.getByRole('button', { name: "Change Bo's avatar" }).click();
    const picker = await choose(page, 'Ember', 'Rose', 'Cap');
    // The preview shows the pick live and cycles states.
    const preview = picker.getByTestId('avatar-preview').locator('[data-agent-avatar]');
    await expect(preview).toHaveAttribute('data-agent-avatar', 'ember');
    // The kit's 2xl frame, 128 px (L-W05-1).
    await expect(preview).toHaveAttribute('data-size', '2xl');
    expect(Math.round((await preview.boundingBox())!.width)).toBe(128);
    await expect(preview).toHaveAttribute('data-palette', 'cat-9');
    await expect(preview).toHaveAttribute('data-accessory', 'cap');
    await expect(picker.getByTestId('avatar-preview')).toHaveAttribute('data-preview-state', 'talking', { timeout: 6000 });
    // Every character in the grid previews in the chosen palette.
    await expect(picker.getByTestId('avatar-characters').locator('[data-agent-avatar][data-palette="cat-9"]')).toHaveCount(12);
    await picker.getByTestId('avatar-save').click();
    await expect(avatar).toHaveAttribute('data-agent-avatar', 'ember');
    await expect(avatar).toHaveAttribute('data-palette', 'cat-9');
    expect(api.calls.find((c) => c.method === 'PUT' && c.url.pathname.endsWith('/agents/agent-bo/avatar'))?.body).toEqual({ character: 'ember', palette: 'cat-9', accessory: 'cap' });
    await page.reload();
    const again = page.getByTestId('sheet-header').locator('[data-agent-avatar]');
    await expect(again).toHaveAttribute('data-agent-avatar', 'ember');
    await expect(again).toHaveAttribute('data-chosen', '');
    // The roster card shows it too.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="agent-card"][data-agent="agent-bo"] [data-agent-avatar]')).toHaveAttribute('data-agent-avatar', 'ember');
  });

  test('accessories follow the character', async ({ page }) => {
    await openSheet(page);
    await page.getByRole('button', { name: "Change Bo's avatar" }).click();
    const picker = await choose(page, 'Pip', 'Teal', 'Glasses');
    await picker.getByTestId('avatar-characters').getByRole('radio', { name: 'Nova' }).click();
    // Nova can't wear glasses: the pick drops to None and the chip is gone.
    await expect(picker.getByTestId('avatar-accessories').getByRole('button', { name: 'Glasses' })).toHaveCount(0);
    await expect(picker.getByTestId('avatar-preview').locator('[data-agent-avatar]')).not.toHaveAttribute('data-accessory', /./);
  });

  test('reset to default', async ({ page, api }) => {
    const avatar = await openSheet(page);
    const original = await avatar.getAttribute('data-agent-avatar');
    await page.getByRole('button', { name: "Change Bo's avatar" }).click();
    await expect(page.getByTestId('avatar-reset')).toBeDisabled();
    const next = original === 'tock' ? 'Kit' : 'Tock';
    const picker = await choose(page, next, 'Clay', 'None');
    await picker.getByTestId('avatar-save').click();
    await expect(avatar).toHaveAttribute('data-agent-avatar', next.toLowerCase());
    await page.getByRole('button', { name: "Change Bo's avatar" }).click();
    await page.getByTestId('avatar-reset').click();
    await expect(avatar).toHaveAttribute('data-agent-avatar', original!);
    await expect(avatar).not.toHaveAttribute('data-chosen', '');
    expect(api.calls.some((c) => c.method === 'DELETE' && c.url.pathname.endsWith('/agents/agent-bo/avatar'))).toBe(true);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test('390 drawer', async ({ page }) => {
      await openSheet(page);
      await page.getByRole('button', { name: "Change Bo's avatar" }).click();
      const picker = page.getByTestId('avatar-picker');
      await expect(picker).toHaveAttribute('data-variant', 'drawer');
      await expect(picker.getByTestId('avatar-characters').getByRole('radio')).toHaveCount(12);
      await expect(picker.getByTestId('avatar-palettes').getByRole('radio')).toHaveCount(5);
      await expect(picker.getByTestId('avatar-save')).toBeVisible();
      const box = await picker.boundingBox();
      expect(box!.y + box!.height).toBeGreaterThan(800);
      expect(box!.width).toBeLessThanOrEqual(390);
    });
  });
});

test.describe('a failing save', () => {
  test.use({ apiOptions: team({ avatarSaveFails: true }), expectedHttpErrors: ['/api/v1/fos/agents/agent-bo/avatar'] });
  test('save failure rolls back', async ({ page }) => {
    const avatar = await openSheet(page);
    const original = await avatar.getAttribute('data-agent-avatar');
    await page.getByRole('button', { name: "Change Bo's avatar" }).click();
    const next = original === 'drift' ? 'Moss' : 'Drift';
    const picker = await choose(page, next, 'Amber', 'Scarf');
    await picker.getByTestId('avatar-save').click();
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText("Bo's avatar wasn't saved")).toBeVisible();
    await expect(avatar).toHaveAttribute('data-agent-avatar', original!);
  });
});

test.describe('a member', () => {
  test.use({
    apiOptions: (() => {
      const o = team({ viewerRole: 'member' }) as ReturnType<typeof team> & { settings: { state: { members: { role: string }[] } } };
      o.settings.state.members[0]!.role = 'member';
      return o;
    })(),
  });
  test('member sees no edit', async ({ page }) => {
    const avatar = await openSheet(page);
    await expect(avatar).toBeVisible();
    await expect(page.getByRole('button', { name: "Change Bo's avatar" })).toHaveCount(0);
    await expect(page.getByTestId('avatar-edit')).toHaveCount(0);
    // Not hidden: with no button around it, it names itself.
    await expect(avatar).toHaveAttribute('role', 'img');
  });
});
