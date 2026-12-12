import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

const expect = base.configure({ timeout: 15_000 });

/** W09-10, W09-13: the idea sheet's storage upgrades on the Calendar, and find naming its index. */
test.describe('the idea sheet', () => {
  // The duplicate capture answers 409 idea_exists by design.
  test.use({ apiOptions: studioLibrary(), expectedHttpErrors: ['/api/v1/fos/studio/ideas'] });

  test('tags, 8,000 counter, looks like, duplicate choices, links, make again', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/calendar');
    // Capture: only a title is needed; near titles come back as Looks like.
    await page.getByTestId('new-idea').click();
    const d = page.getByTestId('new-idea-dialog');
    await d.getByRole('textbox', { name: 'Title' }).fill('Night routine in Austin, part two');
    await d.getByTestId('save-idea').click();
    const sheet = page.getByTestId('idea-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('looks-like')).toContainText('Night routine in Austin');
    // The body counter reads against 8,000.
    await expect(sheet.getByTestId('body-counter')).toHaveText('0 / 8,000');
    await sheet.getByRole('textbox', { name: 'Body' }).fill('x'.repeat(120));
    await expect(sheet.getByTestId('body-counter')).toHaveText('120 / 8,000');
    // Tags: creatable, more than one.
    const tags = sheet.getByRole('combobox', { name: 'Tags' });
    await tags.fill('Routines');
    await page.getByRole('option', { name: 'Add routines' }).click();
    await expect.poll(() => calls.filter((c) => c.method === 'PATCH' && /\/ideas\//.test(c.path)).map((c) => (c.body as { tags?: string[] }).tags).find(Boolean)).toEqual(['routines']);
    // Make again links back to the original.
    await sheet.getByTestId('make-again').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'A new idea from this one' })).toBeVisible();
    await expect(page.getByTestId('idea-sheet').getByTestId('idea-link')).toContainText('Made again from');
    // The same idea again: You already have this one, with Open, Merge and Keep both.
    await page.keyboard.press('Escape');
    await page.getByTestId('new-idea').click();
    const d2 = page.getByTestId('new-idea-dialog');
    await d2.getByRole('textbox', { name: 'Title' }).fill('why I left the AGENCY!');
    await d2.getByTestId('save-idea').click();
    const dup = d2.getByTestId('idea-duplicate');
    await expect(dup).toContainText('You already have this one');
    await expect(dup.getByRole('button')).toHaveText(['Open', 'Merge', 'Keep both']);
    await dup.getByRole('button', { name: 'Keep both' }).click();
    await expect(page.getByTestId('idea-sheet').getByTestId('idea-link').filter({ hasText: 'Same as' })).toBeVisible();
  });
});

test.describe('find', () => {
  test.use({ apiOptions: studioLibrary({ deps: { optimal_engine: 'not_set_up' } }) });

  test('keyword badge and Set up when OE is off', async ({ page }) => {
    await page.goto('/studio/calendar');
    await expect(page.getByTestId('new-idea')).toBeVisible();
    const res = await page.evaluate(async () => {
      const ws = localStorage.getItem('fos-workspace-id') ?? '';
      const r = await fetch(`${(window as unknown as { __FOS_API__?: string }).__FOS_API__ ?? 'http://127.0.0.1:8801'}/api/v1/fos/studio/ideas?q=night&mode=semantic`, { headers: { 'X-Workspace-ID': ws }, credentials: 'include' });
      return r.json();
    });
    expect(res.index).toBe('postgres');
    expect(res.oe).toMatchObject({ state: 'not_configured', setup: '/connections#optimal_engine' });
  });
});
