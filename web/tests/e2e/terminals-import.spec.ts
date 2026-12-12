import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { terminalsMock } from './mocks/terminals';
import { withW13 } from './mocks/w13';

/**
 * T-41 (web half): "Import from other tools" on the Terminals page against
 * the fake window.fos.term (mocks/terminals.ts), which answers
 * fos:import:preview and fos:import:commit as Electron main does. The sheet
 * lists the sources with counts, the rows grouped by source with CR76's
 * starting ticks, scripts shown and never run, skipped findings by reason,
 * and saves exactly the ticked row ids. The Electron half, through the real
 * IPC and a real Go server, is desktop/tests/electron/terminals-import.spec.ts.
 */

const OPERATOR = withW13({ electron: true, operator: { operator: true, reason: 'ok' } });

const P_LAUNCH = '0193a1b2-0000-7000-8000-0000000000a1';
const P_OLD = '0193a1b2-0000-7000-8000-0000000000a2';
const P_DOCS = '0193a1b2-0000-7000-8000-0000000000a3';
const W_HERO = '0193a1b2-0000-7000-8000-0000000000b1';
const W_ARCH = '0193a1b2-0000-7000-8000-0000000000b2';
const W_DISK = '0193a1b2-0000-7000-8000-0000000000b3';
const W_ORCA = '0193a1b2-0000-7000-8000-0000000000b4';
const PRESET = '0193a1b2-0000-7000-8000-0000000000c1';

const ANSWER = {
  preview: {
    sources: [
      { source: 'paradev-v2', found: { projects: 2, workspaces: 2, presets: 2 }, skipped: [{ reason: 'deleted' }, { reason: 'archived' }, { reason: 'bypass_flag' }] },
      { source: 'orca', found: { projects: 1, workspaces: 2, presets: 0 }, skipped: [{ reason: 'outside_home' }] },
      { source: 'disk', found: { projects: 0, workspaces: 2, presets: 0 }, skipped: [{ reason: 'detached' }] },
    ],
  },
  rows: [
    {
      id: P_LAUNCH,
      kind: 'project',
      source: 'paradev-v2',
      label: 'Launch site',
      detail: '/Users/e2e/code/launch',
      checked: true,
      commands: [
        { phase: 'setup', command: 'npm ci', file: '.paradev/config.json' },
        { phase: 'run', command: 'npm run dev -- --port 4100', file: 'orca.yaml' },
      ],
    },
    { id: P_OLD, kind: 'project', source: 'paradev-v2', label: 'Old thing', detail: '/Users/e2e/code/old', checked: false, reason: 'deleted' },
    { id: W_HERO, kind: 'workspace', source: 'paradev-v2', label: 'hero-copy', detail: '/Users/e2e/wt/hero-copy', checked: true, project: P_LAUNCH },
    { id: W_ARCH, kind: 'workspace', source: 'paradev-v2', label: 'old-pricing', detail: '/Users/e2e/wt/old-pricing', checked: false, reason: 'archived', project: P_LAUNCH },
    { id: PRESET, kind: 'preset', source: 'paradev-v2', label: 'Claude Code', detail: 'claude --model opus', checked: true },
    { id: P_DOCS, kind: 'project', source: 'orca', label: 'Docs', detail: '/Users/e2e/code/docs', checked: true },
    { id: W_ORCA, kind: 'workspace', source: 'orca', label: 'api-ref', detail: '/Users/e2e/wt/api-ref', checked: true, project: P_DOCS },
    { id: W_DISK, kind: 'workspace', source: 'disk', label: 'stray', detail: '/Users/e2e/wt/stray', checked: false, untracked: true, project: P_LAUNCH },
  ],
};

type Call = { fn: string; args: unknown[] };
const bridgeCalls = (page: Page) => page.evaluate(() => (window as unknown as { __term: { calls: Call[] } }).__term.calls);
const setImport = (page: Page, answer: unknown, result?: unknown) =>
  page.evaluate(([a, r]) => (window as unknown as { __term: { setImport(a: unknown, r?: unknown): void } }).__term.setImport(a, r), [answer, result] as const);
const sheet = (page: Page) => page.locator('[data-slot="import-sheet"]');
const row = (page: Page, id: string) => sheet(page).locator(`[data-slot="import-row"][data-row="${id}"]`);
const save = (page: Page) => sheet(page).locator('[data-slot="import-save"]');

async function open(page: Page) {
  await terminalsMock(page);
  await page.goto('/terminals');
  await expect(page.locator('[data-slot="terminals-page"]')).toBeVisible();
}

async function openSheet(page: Page) {
  await page.locator('[data-region="header"]').getByRole('button', { name: 'Import from other tools' }).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('in the app, as the operator', () => {
  test.use({ apiOptions: OPERATOR });

  test('preview lists sources, rows by source, scripts and skips', async ({ page }) => {
    await open(page);
    await setImport(page, ANSWER);
    await openSheet(page);
    await expect(sheet(page)).toHaveAttribute('data-step', 'review');
    // Sources found, with counts, as plain-text labels (CR45: no logos).
    const counts = sheet(page).locator('[data-slot="import-source-count"]');
    await expect(counts).toHaveCount(3);
    await expect(counts.nth(0)).toHaveAttribute('data-source', 'paradev-v2');
    await expect(counts.nth(0)).toContainText('Paradev');
    await expect(counts.nth(0)).toContainText('2 projects, 2 workspaces, 2 agent presets, 3 skipped');
    await expect(counts.nth(1)).toContainText('Orca');
    await expect(counts.nth(2)).toContainText('Git worktrees on disk');
    await expect(sheet(page).locator('img, svg[data-logo]')).toHaveCount(0);
    // Rows grouped by source, in K10's order.
    const groups = sheet(page).locator('[data-slot="import-source"]');
    await expect(groups).toHaveCount(3);
    expect(await groups.evaluateAll((els) => els.map((e) => e.getAttribute('data-source')))).toEqual(['paradev-v2', 'orca', 'disk']);
    const v2 = groups.nth(0);
    await expect(v2.locator(`[data-row="${P_LAUNCH}"]`)).toBeVisible();
    await expect(v2.locator(`[data-row="${PRESET}"]`)).toBeVisible();
    // A disk workspace names its project even though another source found it.
    await expect(row(page, W_DISK).locator('[data-slot="import-row-label"]')).toHaveText('Launch site / stray');
    // A preset shows its command and args exactly (never env).
    await expect(row(page, PRESET).locator('[data-slot="import-row-detail"]')).toHaveText('claude --model opus');
    // Scripts from repo configs: shown before first run, not run now.
    const scripts = sheet(page).locator('[data-slot="import-scripts"]');
    await expect(scripts.locator('[data-slot="import-scripts-note"]')).toHaveText('Shown before first run, not run now.');
    await expect(scripts.locator('[data-slot="import-script"] code')).toHaveText(['npm ci', 'npm run dev -- --port 4100']);
    // Skipped, by reason, with each reason's count.
    const skips = sheet(page).locator('[data-slot="import-skip"]');
    expect(await skips.evaluateAll((els) => els.map((e) => e.getAttribute('data-reason')))).toEqual(['deleted', 'archived', 'detached', 'outside_home', 'bypass_flag']);
    await expect(sheet(page).locator('[data-reason="bypass_flag"]')).toContainText('Agent preset that turns off its permission checks');
    // Nothing ran: the preview is the only import call, and no shell opened.
    const fns = (await bridgeCalls(page)).map((c) => c.fn);
    expect(fns.filter((f) => f.startsWith('import.'))).toEqual(['import.preview']);
    expect(fns).not.toContain('open');
    expect(fns).not.toContain('scripts.run');
  });

  test('CR76: disk-only, deleted and archived rows start unticked', async ({ page }) => {
    await open(page);
    await setImport(page, ANSWER);
    await openSheet(page);
    for (const id of [P_LAUNCH, W_HERO, PRESET, P_DOCS, W_ORCA]) await expect(row(page, id), id).toHaveAttribute('data-ticked', 'true');
    for (const id of [P_OLD, W_ARCH, W_DISK]) await expect(row(page, id), id).toHaveAttribute('data-ticked', 'false');
    await expect(row(page, P_OLD)).toContainText('Deleted');
    await expect(row(page, W_ARCH)).toContainText('Archived');
    await expect(row(page, W_DISK)).toContainText('Not tracked by a tool');
    await expect(save(page)).toHaveText('Save setup (5)');
  });

  test('tick and untick change what is saved; save sends exactly the ticked rows', async ({ page }) => {
    await open(page);
    // CR82: main's answer carries a restored count; the result shows it beside Added and Updated.
    await setImport(page, ANSWER, { created: { projects: 1, workspaces: 2, presets: 0 }, updated: { projects: 1 }, restored: { projects: 1, workspaces: 1, presets: 0 }, skipped: 0 });
    await openSheet(page);
    // Tick the disk-only worktree; untick the preset and the Orca project (its workspace goes with it).
    await row(page, W_DISK).getByRole('checkbox').click();
    await expect(row(page, W_DISK)).toHaveAttribute('data-ticked', 'true');
    await row(page, PRESET).getByRole('checkbox').click();
    await row(page, P_DOCS).getByRole('checkbox').click();
    await expect(row(page, P_DOCS)).toHaveAttribute('data-ticked', 'false');
    await expect(row(page, W_ORCA)).toHaveAttribute('data-ticked', 'false');
    await expect(sheet(page).locator('[data-source="orca"] [data-slot="import-source-ticked"]')).toHaveText('0 of 2 ticked');
    // Ticking a workspace brings its project, as main saves it with one.
    await row(page, W_ORCA).getByRole('checkbox').click();
    await expect(row(page, P_DOCS)).toHaveAttribute('data-ticked', 'true');
    await row(page, W_ORCA).getByRole('checkbox').click();
    await row(page, P_DOCS).getByRole('checkbox').click();
    await expect(save(page)).toHaveText('Save setup (3)');
    await save(page).click();
    const result = sheet(page).locator('[data-slot="import-result"]');
    await expect(result).toBeVisible();
    const commits = (await bridgeCalls(page)).filter((c) => c.fn === 'import.commit');
    expect(commits).toHaveLength(1);
    expect(commits[0]!.args[0]).toEqual([P_LAUNCH, W_HERO, W_DISK]);
    // The result: counts, and the undo hint (re-import is idempotent).
    await expect(result.locator('[data-slot="import-created"]')).toHaveText('1 project, 2 workspaces');
    await expect(result.locator('[data-slot="import-updated"]')).toHaveText('1 project');
    await expect(result.locator('[data-slot="import-restored"]')).toHaveText('1 project, 1 workspace');
    await expect(result.locator('[data-slot="import-undo"]')).toContainText('Importing again updates these same rows instead of adding copies');
    await expect(result.locator('[data-slot="import-undo"]')).toContainText('To take a project back out, use Remove from Terminals on it in the Projects list, which changes nothing on disk either.');
    await sheet(page).getByRole('button', { name: 'Done' }).click();
    await expect(sheet(page)).toBeHidden();
  });

  test('nothing ticked saves nothing', async ({ page }) => {
    await open(page);
    await setImport(page, ANSWER);
    await openSheet(page);
    for (const id of [P_LAUNCH, PRESET, P_DOCS]) await row(page, id).getByRole('checkbox').click();
    await expect(save(page)).toHaveText('Save setup (0)');
    await expect(save(page)).toBeDisabled();
    expect((await bridgeCalls(page)).filter((c) => c.fn === 'import.commit')).toEqual([]);
  });

  test('the empty state opens the same sheet', async ({ page }) => {
    await open(page);
    await setImport(page, ANSWER);
    const empty = page.locator('[data-slot="terminals-empty"]');
    await expect(empty).toBeVisible();
    await empty.getByRole('button', { name: 'Import from other tools' }).click();
    await expect(sheet(page)).toHaveAttribute('data-step', 'review');
    await expect(save(page)).toHaveText('Save setup (5)');
  });

  test('honest states: nothing found, the guard missing, the guard refusing, a failed save', async ({ page }) => {
    await open(page);
    // Nothing found.
    await setImport(page, { preview: { sources: [] }, rows: [] });
    await openSheet(page);
    await expect(sheet(page).locator('[data-slot="import-nothing"]')).toHaveText('Nothing to import. No projects, workspaces or agent presets from other tools were found on this Mac.');
    await expect(save(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toBeHidden();
    // S's guard missing: main's own sentence, without Electron's prefix.
    await setImport(page, { error: "Importing needs FounderOS's import read guard, which isn't in this build yet." });
    await openSheet(page);
    await expect(sheet(page).locator('[data-slot="import-failed"]')).toHaveText("Importing needs FounderOS's import read guard, which isn't in this build yet.");
    await expect(save(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    // The guard refusing every file it was asked for.
    await setImport(page, { preview: { sources: [{ source: 'paradev-v2', found: { projects: 0, workspaces: 0, presets: 0 }, skipped: [{ reason: 'never_read' }, { reason: 'locked' }] }] }, rows: [] });
    await openSheet(page);
    await expect(sheet(page).locator('[data-slot="import-refused"]')).toHaveText("FounderOS's read guard refused every file the import asked to open, so nothing was read.");
    await expect(sheet(page).locator('[data-slot="import-skip"]')).toHaveCount(2);
    await page.keyboard.press('Escape');
    // A save main refuses keeps the review, says why, and offers to look again.
    await setImport(page, ANSWER, { error: "The import couldn't be saved." });
    await openSheet(page);
    await save(page).click();
    await expect(sheet(page).locator('[data-slot="import-save-error"]')).toHaveText("The import couldn't be saved.");
    await expect(row(page, P_LAUNCH)).toBeVisible();
    await expect(sheet(page).getByRole('button', { name: 'Look again' })).toBeVisible();
  });
});

test.describe('in the app, not the operator', () => {
  test.use({ apiOptions: withW13({ electron: true, operator: { operator: false, reason: 'not_install_operator' } }) });

  test('operator only: says who imports, and asks main nothing', async ({ page }) => {
    await open(page);
    await setImport(page, ANSWER);
    await openSheet(page);
    await expect(sheet(page).locator('[data-slot="import-blocked"]')).toHaveText("Importing from other tools runs only for this install's operator, in the FounderOS app on this Mac.");
    await expect(save(page)).toHaveCount(0);
    expect((await bridgeCalls(page)).filter((c) => c.fn.startsWith('import.'))).toEqual([]);
  });
});

test.describe('in a browser tab', () => {
  test('the import runs in the desktop app', async ({ page }) => {
    await terminalsMock(page, { bridge: false });
    await page.goto('/terminals');
    await expect(page.locator('[data-slot="terminals-page"]')).toBeVisible();
    await openSheet(page);
    await expect(sheet(page)).toHaveAttribute('data-step', 'blocked');
    await expect(sheet(page).locator('[data-slot="import-blocked"]')).toHaveText('Importing from other tools runs in the FounderOS app on this Mac, not in a browser tab.');
    await expect(sheet(page).getByRole('checkbox')).toHaveCount(0);
    await expect(save(page)).toHaveCount(0);
  });
});
