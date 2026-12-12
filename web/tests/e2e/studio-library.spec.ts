import { expect as base, test } from './fixtures';
import { asMember, recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * W09-27 to W09-32, W09-44, W09-50: the Library as a page (Styles · Skills
 * · Assets · Rules) with every 2.0 action, the GladOS import's fields and
 * its run for admins.
 */
test.describe('as the owner', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

  test('routes, sheet redirects, every 2.0 action', async ({ page }) => {
    const calls = recordStudio(page);
    // The 2.0 sheet links land on the page.
    await page.goto('/studio?sheet=library&tab=rules');
    await expect(page).toHaveURL(/\/studio\/library\?tab=rules/);
    await expect(page.getByTestId('rules-tab')).toBeVisible();
    await page.goto('/studio?sheet=style:st-new');
    await expect(page).toHaveURL(/\/studio\/library\/styles\/st-new/);
    await page.goto('/studio/library?tab=styles');
    await page.getByTestId('train-style').click();
    const d = page.getByTestId('train-dialog');
    await d.getByRole('textbox', { name: 'What it is for' }).fill('Night vlogs with fast cuts');
    await d.getByRole('textbox', { name: 'Sources' }).fill('https://www.instagram.com/reel/abc123');
    await d.getByRole('button', { name: 'Add' }).click();
    await d.getByTestId('train-go').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Training queued' })).toBeVisible();
    expect(calls.find((c) => c.path === '/api/v1/fos/studio/styles/train')?.body).toMatchObject({ purpose: 'Night vlogs with fast cuts' });
    await expect(page.getByTestId('styles-tab').locator('[data-slot="media-tile"]', { hasText: 'New style' })).toContainText('Review');
    // Approve, archive and restore on the style page; promote a suggested rule on the Rules tab.
    await page.goto('/studio/library/styles/st-new');
    await page.getByTestId('approve-style').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Style approved' })).toBeVisible();
    await expect.poll(() => calls.some((c) => c.path === '/api/v1/fos/studio/styles/st-new/approve')).toBe(true);
    await page.getByRole('button', { name: 'Archive' }).click();
    await expect.poll(() => calls.some((c) => c.path === '/api/v1/fos/studio/styles/st-new/archive')).toBe(true);
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => calls.some((c) => c.path === '/api/v1/fos/studio/styles/st-new/restore')).toBe(true);
    await page.goto('/studio/library?tab=rules');
    await page.getByTestId('suggested-rules').getByRole('button', { name: 'Promote' }).first().click();
    await expect.poll(() => calls.some((c) => /\/rules\/[^/]+\/promote$/.test(c.path))).toBe(true);
  });

  test('reject a version with lines: each becomes a style rule', async ({ page }) => {
    await page.goto('/studio/library/styles/st-new');
    const sp = page.getByTestId('style-page');
    await expect(sp).toHaveAttribute('data-status', 'review');
    await sp.getByRole('textbox', { name: /Reject with lines/ }).fill('Captions too big\nCut faster');
    await sp.getByTestId('reject-version').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Rejected' })).toBeVisible();
    await page.goto('/studio/library?tab=rules');
    await expect(page.getByTestId('rules-tab')).toContainText('Cut faster');
  });

  test('families group variants, From GladOS chip', async ({ page }) => {
    await page.goto('/studio/library');
    // The kit MediaLibrary's family group: one header, the variants' cards under it.
    const fam = page.getByTestId('styles-tab').locator('[data-slot="media-group"]').filter({ has: page.locator('[data-slot="media-group-header"]', { hasText: 'talking-head' }) });
    await expect(fam.locator('[data-slot="media-tile"]')).toHaveCount(2);
    await expect(fam).toContainText('Variant A');
    await expect(fam).toContainText('From GladOS');
  });

  test('per-version media and lineage, linked final shows Not configured', async ({ page }) => {
    await page.goto('/studio/library/styles/st-punchy');
    await expect(page.getByTestId('style-lineage')).toHaveText(/Forked from\s+Talking head\s+v2/);
    await page.goto('/studio/library/styles/st-talk');
    const sp = page.getByTestId('style-page');
    await expect(sp.getByTestId('style-version-label')).toHaveText('Version 2');
    await expect(sp.getByTestId('style-imported')).toBeVisible();
    const v2 = sp.locator('[data-testid="style-version"][data-version="2"]');
    await expect(v2.getByTestId('version-loop')).toBeVisible();
    await expect(v2.getByTestId('version-picker')).toBeVisible();
    await expect(v2.getByTestId('version-skill')).toHaveText('skill a1b2c3d4e5f6');
    await expect(sp.locator('[data-testid="style-version"][data-version="1"]')).toContainText('rejected');
    const player = await sp.getByTestId('style-player').boundingBox();
    const notes = await sp.getByTestId('style-notes').boundingBox();
    expect(Math.abs(player!.width - 360)).toBeLessThanOrEqual(4);
    expect(player!.x).toBeLessThan(notes!.x);
    await expect(sp.locator('[data-testid="style-source"][data-linked]')).toContainText('A Final on Google Drive');
  });

  test('license and source shown, used in; a ban hides the asset', async ({ page }) => {
    await page.goto('/studio/library?tab=assets');
    const assets = page.getByTestId('assets-tab');
    await expect(assets.getByTestId('asset-filters').getByRole('button')).toHaveText(['All', 'Music', 'SFX', 'Overlays', 'Logos', 'Fonts', 'Images', 'B-roll', 'Banned']);
    await assets.getByRole('button', { name: 'Open Lo-fi bed' }).click();
    const d = page.getByTestId('asset-dialog');
    await expect(d.getByTestId('asset-license')).toHaveText('Brody: licensed (paid)');
    await expect(d.getByTestId('asset-source')).toContainText('https://artlist.io/song/lofi-bed');
    await expect(d.getByTestId('asset-used')).toHaveText('1 edit');
    await page.keyboard.press('Escape');
    await assets.getByRole('button', { name: 'Open Whoosh 3' }).click();
    await page.getByTestId('asset-dialog').getByRole('button', { name: 'Ban' }).click();
    await page.getByTestId('ban-dialog').getByRole('button', { name: 'Ban' }).click();
    await expect(assets.locator('[data-slot="media-tile"]', { hasText: 'Whoosh 3' })).toContainText('Banned');
  });

  test('the dashed drop zone adds assets', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/library?tab=assets');
    const zone = page.getByTestId('assets-tab').locator('[data-slot="media-drop-zone"]');
    await expect(zone).toContainText('Drop music, sound effects');
    await zone.locator('input[type="file"]').setInputFiles([{ name: 'Sting 2.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(2048) }]);
    await expect.poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/assets' && c.method === 'POST')?.body).toMatchObject({ name: 'Sting 2.wav', kind: 'other' });
    await expect(page.getByTestId('assets-tab').locator('[data-slot="media-tile"]', { hasText: 'Sting 2.wav' })).toBeVisible();
  });

  test('rule sections, checks, origin, history', async ({ page }) => {
    await page.goto('/studio/library?tab=rules');
    const rules = page.getByTestId('rules-tab');
    await expect(page.getByTestId('suggested-rules')).toContainText('No whoosh sounds');
    const check = rules.locator('[data-testid="rule-row"][data-rule="rl-6"]');
    await expect(check.getByTestId('rule-fired')).toHaveText('fired 3');
    await expect(check.getByTestId('rule-check')).toContainText('caption_lines');
    await check.getByRole('button', { name: /History/ }).click();
    await expect(check.getByTestId('rule-change').first()).toContainText('Captions under 3 lines');
    await expect(page.getByTestId('rules-style').getByTestId('rule-origin')).toHaveText('From Talking head v1');
  });

  test('refetch on import event, admin sees the run', async ({ page }) => {
    await page.goto('/studio/library');
    await expect(page.getByTestId('library-imported')).toContainText('From GladOS');
    await page.getByTestId('library-imported').click();
    await expect(page.getByTestId('library-import-report')).toContainText('2 styles');
  });
});

test.describe('with Google Drive not set up', () => {
  test.use({ apiOptions: studioLibrary({ deps: { google_drive: 'not_set_up' } }) });
  test('linked final shows Not configured', async ({ page }) => {
    await page.goto('/studio/library/styles/st-talk');
    const sp = page.getByTestId('style-page');
    await expect(sp.locator('[data-testid="style-source"][data-linked]').getByTestId('source-not-configured')).toContainText('Not configured');
    await expect(sp.locator('[data-testid="style-source"][data-linked]').locator('a[href$="/connections#googledrive"]')).toBeVisible();
  });
});

test.describe('with an imported skills mirror', () => {
  test.use({ apiOptions: studioLibrary() });
  test('imported mirror chip', async ({ page }) => {
    await page.goto('/studio/library?tab=skills');
    await expect(page.getByTestId('skills-imported')).toHaveText('Imported from GladOS. The first worker sync replaces it.');
  });
});

test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });
  test('skills are read only and the train and recipe actions are hidden', async ({ page }) => {
    await page.goto('/studio/library?tab=skills');
    await page.getByTestId('skill-row').first().click();
    await expect(page.getByTestId('skill-body')).toContainText('SKILL.md');
    await page.getByTestId('library-tab-styles').click();
    await expect(page.getByTestId('styles-tab')).toBeVisible();
    await expect(page.getByTestId('train-style')).toHaveCount(0);
    await expect(page.getByTestId('library-imported')).toHaveCount(0);
  });
});
