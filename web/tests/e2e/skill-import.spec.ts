import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures';
import { withSkills } from './mocks/skills';

/**
 * M08-U06: import the fixture folder (web/tests/fixtures/skills/import, the
 * same folder Go's TestImportDryRunReport reads). The report rows match the
 * folder, and the commit counts match the report.
 */
const FOLDER = fileURLToPath(new URL('../fixtures/skills/import', import.meta.url));

test.use({
  apiOptions: withSkills({
    importRoot: dirname(FOLDER),
    // call-notes is already in the registry exactly as the folder has it; weekly-update is older.
    skills: [
      {
        slug: 'call-notes',
        name: 'call-notes',
        description: 'Summarise a sales call into notes with next steps.',
        group: 'Sales/Calls',
        body: '---\nname: call-notes\ndescription: Summarise a sales call into notes with next steps.\n---\n\nWho, what they need, objections, next step with a date.\n',
      },
      { slug: 'weekly-update', description: 'The old weekly update.', group: 'Fundraising/Updates' },
    ],
  }),
});

test('the dry run report matches the folder and the commit counts match the report', async ({ page }) => {
  await page.goto('/skills/import');
  await page.getByTestId('import-input').setInputFiles(FOLDER);
  await expect(page.getByTestId('import-picked')).toContainText('15 files, 9 SKILL.md');
  await page.getByTestId('import-check').click();
  const report = page.getByTestId('import-report');
  await expect(report.locator('tbody tr')).toHaveCount(9);
  const result = (slug: string) => report.locator('tbody tr').filter({ hasText: slug }).first().getByTestId('import-result');
  for (const [slug, res] of [
    ['brand-voice', 'new'],
    ['tone-guide', 'new'],
    ['playbook', 'new'],
    ['objections', 'new'],
    ['loop-a', 'new'],
    ['loop-b', 'new'],
    ['weekly-update', 'update'],
    ['call-notes', 'unchanged'],
    ['broken', 'invalid'],
  ] as const) {
    await expect(result(slug), slug).toHaveAttribute('data-result', res);
  }
  await expect(report.locator('tbody tr').filter({ hasText: 'loop-b' })).toContainText('it would close the cycle loop-b → loop-a → loop-b');
  await expect(report.locator('tbody tr').filter({ hasText: 'broken' })).toContainText('description is required');
  await expect(page.getByTestId('import-counts')).toContainText('New 6');
  // Update the changed one, skip loop-a.
  await page.getByTestId('import-update-changed').click();
  await report.getByRole('checkbox', { name: 'Import loop-a' }).click();
  await page.getByTestId('import-commit').click();
  const counts = page.getByTestId('import-commit-counts');
  await expect(page.getByTestId('import-created')).toContainText('5');
  await expect(page.getByTestId('import-updated')).toContainText('1');
  await expect(page.getByTestId('import-unchanged')).toContainText('1');
  await expect(page.getByTestId('import-skipped')).toContainText('1');
  await expect(page.getByTestId('import-failed')).toContainText('1');
  await expect(counts).toBeVisible();
  await page.goto('/skills/brand-voice');
  await expect(page.getByTestId('skill-builds-on')).toContainText('tone-guide');
});

test.describe('nothing to import', () => {
  test.use({ expectedHttpErrors: ['/api/v1/fos/skills/import'] });
  test('a folder with no SKILL.md says so', async ({ page }) => {
    const dir = mkdtempSync(join(tmpdir(), 'm08-empty-'));
    mkdirSync(join(dir, 'notes'));
    writeFileSync(join(dir, 'notes', 'readme.md'), 'no skills here');
    await page.goto('/skills/import');
    await page.getByTestId('import-input').setInputFiles(join(dir, 'notes'));
    await page.getByTestId('import-check').click();
    await expect(page.getByTestId('import-error')).toContainText('No SKILL.md was found in that folder.');
  });
});

test('W07-13: the form carries each file\'s last_modified, in order, one per file', async ({ page }) => {
  await page.goto('/skills/import');
  await page.getByTestId('import-input').setInputFiles(FOLDER);
  await expect(page.getByTestId('import-picked')).toContainText('15 files, 9 SKILL.md');
  const req = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/v1/fos/skills/import'));
  await page.getByTestId('import-check').click();
  const body = (await req).postDataBuffer()?.toString('latin1') ?? '';
  const files = body.match(/name="files"/g)?.length ?? 0;
  const times = [...body.matchAll(/name="last_modified"\r\n\r\n(\d+)\r\n/g)].map((m) => Number(m[1]));
  expect(files).toBe(15);
  expect(times).toHaveLength(15);
  for (const t of times) expect(t).toBeGreaterThan(Date.parse('2020-01-01'));
});
