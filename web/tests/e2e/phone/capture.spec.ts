import { expect, test } from '../fixtures';
import { buildManifest } from '../../../src/pwa/manifest';
import { withW14, w14States } from '../mocks/w14';
import { barItem, forModes, openPhone } from './modes';

// W14-13: capture from the bottom bar's sheet and from /capture (the
// manifest's New idea shortcut); each save posts once with an
// Idempotency-Key made at capture time, and W09's 409 idea_exists says
// "You already have this one" with Open.

forModes(() => {
  // 409 idea_exists is an answer, not a failure (the browser logs the status anyway).
  test.use({ apiOptions: withW14({ ideas: { existing: ['Why I left the agency'] } }), expectedHttpErrors: ['/api/v1/fos/studio/ideas'] });

  test('online capture creates one idea', async ({ page }) => {
    await openPhone(page, '/');
    await barItem(page, 'Capture').click();
    const sheet = page.getByTestId('capture-sheet');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('textbox', { name: 'Title' }).fill('Morning walk vlog');
    await sheet.getByRole('textbox', { name: 'Note' }).fill('Hook: what I do before 7');
    const save = sheet.getByRole('button', { name: 'Save idea' });
    await save.dblclick();
    await expect(sheet.getByTestId('capture-outcome')).toContainText('Saved to your ideas.');
    const st = w14States.get(page)!;
    expect(st.ideas.filter((i) => i.title === 'Morning walk vlog')).toHaveLength(1);
    const posts = st.ideaPosts.filter((p) => p.title === 'Morning walk vlog');
    expect(posts.length).toBeGreaterThanOrEqual(1);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(posts[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
    // The exact duplicate.
    await sheet.getByRole('textbox', { name: 'Title' }).fill('Why I left the agency');
    await save.click();
    await expect(sheet.getByTestId('capture-outcome')).toContainText('You already have this one');
    await expect(sheet.getByRole('button', { name: 'Open' })).toBeVisible();
  });

  test('shortcut opens capture', async ({ page }) => {
    const shortcut = buildManifest({ dark: '#000', light: '#fff' }).shortcuts.find((s) => s.name === 'New idea')!;
    expect(shortcut.url).toBe('/capture');
    await openPhone(page, shortcut.url);
    await expect(page.getByTestId('capture-page').getByRole('textbox', { name: 'Title' })).toBeVisible();
    const fs = await page.getByRole('textbox', { name: 'Title' }).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(fs).toBeGreaterThanOrEqual(16);
  });
});
