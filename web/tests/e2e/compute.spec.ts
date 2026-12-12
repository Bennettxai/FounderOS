import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockComputer, withCompute } from './mocks/compute';
import { holdGet } from './mocks/hold';

/** The registry's rows (the library data table: a row per machine). */
const rows = (page: Page) => page.getByTestId('compute-table').locator('tbody tr').filter({ has: page.getByTestId('compute-name') });

/**
 * M06 thin screens (spec/modules/M06-compute.md §3.1 to §3.4, §8 U02 to U05)
 * against the stateful compute mock: fakes never read Live, unknown rates
 * never show a number, and every money action states its cost first.
 */

const sandbox = mockComputer({ id: 'sb1', name: 'Render box', kind: 'miosa_sandbox', status: 'running', rate: { cents_per_hour: 8, paused_cents_per_hour: 1, text: '8 credits/h (about $0.08/h)', source: 'sandbox_usage', at: '2026-11-22T10:00:00Z' }, role: 'studio_worker' });
const stopped = mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped', rate: { cents_per_hour: 16, paused_cents_per_hour: null, text: '16 credits/h (about $0.16/h)', source: 'sessions', at: '2026-11-22T10:00:00Z' } });
const running = mockComputer({ id: 'cmp2', name: 'Live desk', status: 'running' });
const mac = mockComputer({ id: 'mac1', name: 'Studio Mac', kind: 'own_machine', status: 'running', last_seen_at: new Date().toISOString(), worker_online: true });

test.describe('list states', () => {
  test.describe('empty, not configured', () => {
    test.use({ apiOptions: withCompute({}) });
    test('a fresh install shows the empty state and Not set up with a Set up link', async ({ page }) => {
      await page.goto('/compute');
      await expect(page.getByTestId('compute-empty')).toContainText("No computers yet");
      await expect(page.getByTestId('compute-source')).toContainText('Not set up');
      await expect(page.locator('[data-testid="compute-source"] a[href$="/connections#miosa"]')).toBeVisible();
      // No cloud number renders without its source.
      for (const el of await page.locator('[data-testid="compute-summary"] [data-depends="miosa"]').all()) {
        expect(await el.innerText()).not.toMatch(/\d/);
      }
    });
  });

  test.describe('ready with fakes', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox, stopped, mac] }) });
    test('rows, honest rates and the Fake badge, never Live', async ({ page }) => {
      await page.goto('/compute');
      await expect(rows(page)).toHaveCount(3);
      await expect(page.getByTestId('compute-source')).toContainText('Fake');
      await expect(page.getByTestId('compute-source')).not.toContainText('Live');
      await expect(page.getByTestId('compute-table')).toContainText('8 credits/h (about $0.08/h)');
      await expect(page.getByTestId('compute-table')).toContainText('Your Mac, no FounderOS charge');
      await expect(page.getByTestId('compute-table')).toContainText('Studio worker');
      await page.getByRole('radio', { name: 'Macs' }).or(page.getByRole('button', { name: 'Macs' })).first().click();
      await expect(page).toHaveURL(/kind=own_machine/);
    });
  });

  test.describe('loading', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped] }) });
    test('skeleton rows while the registry loads', async ({ page }) => {
      const release = await holdGet(page, '/api/v1/fos/compute/computers');
      await page.goto('/compute');
      await expect(page.getByTestId('compute-loading')).toBeVisible();
      await expect(rows(page)).toHaveCount(0);
      release();
      await expect(rows(page)).toHaveCount(1);
      await expect(page.getByTestId('compute-loading')).toHaveCount(0);
    });
  });

  test.describe('error', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', listError: true }), expectedHttpErrors: ['/api/v1/fos/compute/computers'] });
    test('the provider error with Retry', async ({ page }) => {
      await page.goto('/compute');
      await expect(page.getByText("FounderOS Compute didn't answer")).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
    });
  });

  test.describe('partial', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped, mac], sandboxError: true }) });
    test('a failed sandbox list puts the error over the rows only', async ({ page }) => {
      await page.goto('/compute');
      await expect(page.getByTestId('compute-partial')).toContainText("didn't list sandboxes");
      await expect(rows(page)).toHaveCount(2);
    });
  });
});

// A 412 is the confirm step, and the browser logs every non-2xx response.
const confirmCalls = ['/api/v1/fos/compute/computers/cmp1/actions/start', '/api/v1/fos/compute/computers/sb1/actions/stop'];

test.describe('actions', () => {
  test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped, sandbox] }), expectedHttpErrors: confirmCalls });

  test('start states cost then starts', async ({ page, api }) => {
    await page.goto('/compute');
    const row = rows(page).filter({ hasText: 'Edit desk' });
    await row.getByRole('button', { name: 'Actions for Edit desk' }).click();
    await page.getByTestId('compute-action-start').click();
    const dialog = page.getByTestId('compute-confirm');
    await expect(dialog).toContainText('Start Edit desk?');
    await expect(dialog).toContainText('Billed at 16 credits/h (about $0.16/h) while it runs.');
    await dialog.getByRole('button', { name: 'Start' }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByTestId('compute-status')).toHaveText('Running');
    const posts = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/actions/start'));
    expect(posts).toHaveLength(2);
    expect(posts[0].headers['idempotency-key']).toBeTruthy();
    expect(posts[1].headers['idempotency-key']).not.toBe(posts[0].headers['idempotency-key']);
    expect((posts[1].body as { confirm_token?: string }).confirm_token).toBe('tok-start-cmp1');
  });

  test('stop states loss', async ({ page }) => {
    await page.goto('/compute');
    const row = rows(page).filter({ hasText: 'Render box' });
    await row.getByRole('button', { name: 'Actions for Render box' }).click();
    await page.getByTestId('compute-action-stop').click();
    const dialog = page.getByTestId('compute-confirm');
    await expect(dialog).toContainText('Stop Render box?');
    await expect(dialog).toContainText('Running processes and memory are lost.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.getByTestId('compute-status')).toHaveText('Running');
  });

  test.describe('budget', () => {
    test.use({
      apiOptions: withCompute({ source: 'fake', computers: [stopped], budgetRefusal: 'This would pass the Studio budget: $48.20 of $50.00 used this month.' }),
      expectedHttpErrors: ['/api/v1/fos/compute/computers/cmp1/actions/start'],
    });
    test('budget refusal shows sentence', async ({ page }) => {
      await page.goto('/compute');
      await page.getByRole('button', { name: 'Actions for Edit desk' }).click();
      await page.getByTestId('compute-action-start').click();
      await expect(page.getByTestId('compute-action-error')).toHaveText('This would pass the Studio budget: $48.20 of $50.00 used this month.');
      await expect(page.getByTestId('compute-confirm')).toBeHidden();
    });
  });
});

test.describe('computer page', () => {
  test.describe('viewer', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [running], renewInMs: 1500 }) });
    test('viewer renews before expiry', async ({ page, api }) => {
      await page.goto('/compute/cmp2');
      const frame = page.getByTestId('viewer-frame');
      await expect(frame).toHaveAttribute('src', /link=\d+$/);
      await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups');
      await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
      const first = Number((await frame.getAttribute('src'))!.split('link=')[1]);
      // The page keeps the frame and swaps in a fresh link at renew_at, without a reload.
      await expect.poll(async () => Number((await frame.getAttribute('src'))!.split('link=')[1]), { timeout: 8000 }).toBeGreaterThan(first);
      expect(api.calls.filter((c) => c.url.pathname.endsWith('/viewer')).length).toBeGreaterThanOrEqual(2);
    });
  });

  test.describe('not live', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped] }), expectedHttpErrors: confirmCalls });
    test('not live offers start', async ({ page }) => {
      await page.goto('/compute/cmp1');
      await expect(page.getByTestId('viewer-not-live')).toContainText('This computer is stopped. Start it to see its desktop here.');
      await page.getByTestId('viewer-not-live').getByRole('button', { name: 'Start' }).click();
      await expect(page.getByTestId('compute-confirm')).toContainText('Start Edit desk?');
    });
  });

  test.describe('bad host', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [running], badHost: true }), expectedHttpErrors: ['/api/v1/fos/compute/computers/cmp2/viewer'] });
    test('bad host shows error', async ({ page }) => {
      await page.goto('/compute/cmp2');
      await expect(page.getByTestId('viewer-error')).toContainText("doesn't allow");
      await expect(page.getByTestId('viewer-error').getByRole('button', { name: 'Reconnect' })).toBeVisible();
    });
  });

  test.describe('missing', () => {
    test.use({ apiOptions: withCompute({ source: 'fake' }), expectedHttpErrors: ['/api/v1/fos/compute/computers/nope'] });
    test('an unknown id says No computer here', async ({ page }) => {
      await page.goto('/compute/nope');
      await expect(page.getByTestId('computer-not-found')).toContainText('No computer here');
    });
  });

  test.describe('details', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox] }) });
    test('a sandbox shows details, time to live and no desktop tab', async ({ page }) => {
      await page.goto('/compute/sb1');
      await expect(page.getByTestId('compute-details')).toContainText('8 credits/h (about $0.08/h)');
      await expect(page.getByRole('tab', { name: 'Desktop' })).toHaveCount(0);
      await expect(page.getByRole('tab', { name: 'Worker' })).toBeVisible();
    });
  });
});

test.describe('add a mac', () => {
  test.use({ apiOptions: withCompute({ source: 'fake', beatAfterReads: 2 }) });
  const machinePosts = (api: { calls: { method: string; url: URL; body: unknown }[] }) => api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/compute/machines');

  test('role: General by default, the person can pick Studio worker', async ({ page, api }) => {
    await page.goto('/compute');
    await page.getByTestId('compute-add-mac').first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a Mac' });
    const roles = dialog.getByTestId('add-mac-role');
    await expect(roles.getByRole('radio', { name: /^General/ })).toBeChecked();
    await expect(roles.getByRole('radio', { name: /^Studio worker/ })).not.toBeChecked();
    await roles.getByRole('radio', { name: /^Studio worker/ }).click();
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Edit bay');
    await dialog.getByTestId('add-mac-make').click();
    // The token shows only once the POST has answered.
    await expect(dialog).toContainText('secret-shown-once-1');
    expect(machinePosts(api).map((c) => c.body)).toEqual([{ name: 'Edit bay', platform: 'macos', role: 'studio_worker' }]);
  });

  test("role: Studio worker from Studio's Register a Mac, and This Mac installs with the token", async ({ page, api }) => {
    // The desktop app's preload bridge (M06 §6.4), stubbed: it records what it was given.
    await page.addInitScript(() => {
      const w = window as unknown as { fos: unknown; fosInstalled: unknown[] };
      w.fosInstalled = [];
      w.fos = { worker: { installLocal: async (a: unknown) => void w.fosInstalled.push(a) } };
    });
    await page.goto('/compute?add=mac&role=studio_worker');
    const dialog = page.getByRole('dialog', { name: 'Add a Mac' });
    await expect(dialog.getByTestId('add-mac-role').getByRole('radio', { name: /^Studio worker/ })).toBeChecked();
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Grade Mac');
    await dialog.getByTestId('add-mac-make').click();
    await expect(dialog.getByRole('tab', { name: 'This Mac' })).toHaveAttribute('aria-selected', 'true');
    // The mock's first token in this test.
    const token = `fosw_e2e${'0'.repeat(24)}_secret-shown-once-1`;
    await expect(dialog).toContainText(token);
    expect(machinePosts(api).map((c) => (c.body as { role?: string }).role)).toEqual(['studio_worker']);
    await dialog.getByRole('button', { name: 'Install on this Mac' }).click();
    await expect(dialog.getByText('Installed')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { fosInstalled: unknown[] }).fosInstalled)).toEqual([{ token, apiUrl: 'http://127.0.0.1:8801' }]);
    // Closing drops the role from the address with the dialog.
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page).not.toHaveURL(/role=/);
  });

  test('token shown once then running', async ({ page }) => {
    await page.goto('/compute');
    await page.getByTestId('compute-add-mac').first().click();
    const dialog = page.getByRole('dialog', { name: 'Add a Mac' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Edit bay');
    await dialog.getByTestId('add-mac-make').click();
    await expect(dialog).toContainText("You won't see this again");
    await expect(dialog).toContainText('secret-shown-once-1');
    // A plain browser has no preload bridge: only Another Mac shows.
    await expect(dialog.getByRole('tab', { name: 'This Mac' })).toHaveCount(0);
    await expect(dialog.getByTestId('add-mac-loopback')).toContainText('FounderOS only listens on this Mac');
    await expect(dialog).toContainText('/api/v1/fos-worker/install.sh | sh');
    await expect(dialog.getByTestId('add-mac-wait')).toContainText('Waiting for its first heartbeat');
    await expect(dialog.getByTestId('add-mac-wait')).toContainText('Running', { timeout: 15_000 });
    // Closing and re-opening never shows the token again.
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.getByTestId('compute-add-mac').first().click();
    await expect(page.getByRole('dialog', { name: 'Add a Mac' })).not.toContainText('secret-shown-once-1');
  });
});

test.describe('honesty on the computer page', () => {
  test.use({ apiOptions: withCompute({ source: 'not_set_up', computers: [stopped, mac] }) });
  test('a cloud row without FounderOS Compute: Not set up, a Set up link, no rate number', async ({ page }) => {
    await page.goto('/compute/cmp1');
    const region = page.getByTestId('computer-not-configured');
    await expect(region).toContainText('Not set up');
    await expect(region.locator('a[href$="/connections#miosa"]')).toBeVisible();
    for (const el of await page.locator('main [data-depends="miosa"]').all()) expect(await el.innerText()).not.toMatch(/\d/);
    await page.goto('/compute');
    await expect(rows(page).filter({ hasText: 'Studio Mac' })).toContainText('Your Mac, no FounderOS charge');
  });
});

// ---- P6 (M06-U07 to U10) ----

const p6Calls = [
  '/api/v1/fos/compute/computers',
  '/api/v1/fos/compute/computers/sb1/actions/resize',
  '/api/v1/fos/compute/computers/cmp1',
];

test.describe('P6 list', () => {
  test.describe('resize', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox], resizeRestart: true }), expectedHttpErrors: p6Calls });
    test('resize recreate shows left-behind copy', async ({ page }) => {
      await page.goto('/compute');
      await rows(page).filter({ hasText: 'Render box' }).getByRole('button', { name: 'Actions for Render box' }).click();
      await page.getByTestId('compute-action-resize').click();
      const dialog = page.getByTestId('resize-dialog');
      await expect(dialog).toContainText('Resize Render box');
      await dialog.getByTestId('resize-recreate').click();
      await dialog.getByTestId('resize-submit').click();
      const confirm = page.getByTestId('compute-confirm');
      await expect(confirm).toContainText('Resize Render box to medium?');
      await expect(confirm).toContainText('makes a new copy from its disk with a new id');
      await confirm.getByRole('button', { name: 'Resize' }).click();
      await expect(confirm).toBeHidden();
      const left = rows(page).filter({ hasText: 'Render box (old copy)' });
      await expect(left).toHaveCount(1);
      await expect(left.getByTestId('compute-left-behind')).toHaveText('Old copy');
      await expect(left.getByTestId('compute-status')).toHaveText('Asleep');
      await expect(rows(page).filter({ hasText: 'Render box' }).filter({ hasNotText: 'old copy' })).toContainText('medium');
    });
  });

  test.describe('delete and assign', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped] }), expectedHttpErrors: p6Calls });
    test('delete states the loss, then the row leaves the list', async ({ page }) => {
      await page.goto('/compute');
      await page.getByRole('button', { name: 'Actions for Edit desk' }).click();
      await page.getByTestId('compute-action-delete').click();
      const confirm = page.getByTestId('compute-confirm');
      await expect(confirm).toContainText('Delete Edit desk?');
      await expect(confirm).toContainText("It's deleted with its disk. This can't be undone.");
      await confirm.getByRole('button', { name: 'Delete' }).click();
      await expect(rows(page).filter({ hasText: 'Edit desk' }).getByTestId('compute-status')).toHaveText('Gone');
    });
    test('assign to Studio', async ({ page }) => {
      await page.goto('/compute');
      await page.getByRole('button', { name: 'Actions for Edit desk' }).click();
      await page.getByTestId('compute-action-assign').click();
      const dialog = page.getByTestId('assign-dialog');
      await dialog.getByRole('combobox', { name: 'Assign to' }).click();
      await page.getByRole('option', { name: 'Studio' }).click();
      await dialog.getByTestId('assign-save').click();
      await expect(dialog).toBeHidden();
      await expect(rows(page).filter({ hasText: 'Edit desk' })).toContainText('Studio');
    });
  });

  test.describe('make', () => {
    test.use({ apiOptions: withCompute({ source: 'fake' }), expectedHttpErrors: p6Calls });
    test('make sandbox confirm then making then running', async ({ page }) => {
      await page.goto('/compute');
      await page.getByTestId('compute-make').first().click();
      const dialog = page.getByTestId('make-computer');
      await dialog.getByRole('textbox', { name: 'Name' }).fill('Render farm');
      await dialog.getByTestId('make-submit').click();
      const confirm = page.getByTestId('compute-confirm');
      await expect(confirm).toContainText('Make Render farm?');
      await expect(confirm).toContainText('miosa-sandbox, small, live for 4 hours unless extended.');
      await expect(confirm).toContainText('A small sandbox on this account bills 8 credits/h (about $0.08/h).');
      await confirm.getByRole('button', { name: 'Make it' }).click();
      await expect(page.getByTestId('make-progress')).toContainText('Making it, about 30 to 50 s');
      await expect(page).toHaveURL(/\/compute\/new-\d+/, { timeout: 15_000 });
      await expect(page.getByTestId('computer-status')).toHaveText('Running');
    });
  });

  test.describe('import', () => {
    test.use({
      apiOptions: withCompute({ source: 'fake', importable: [{ provider_id: 'cmp_legacy', kind: 'miosa_computer', name: 'legacy-desk', status: 'stopped', status_text: 'Stopped', size: 'small' }] }),
    });
    test('owner imports untagged', async ({ page, api }) => {
      await page.goto('/compute');
      await page.getByTestId('compute-import').click();
      const sheet = page.getByTestId('import-sheet');
      await expect(sheet.getByTestId('import-row')).toHaveCount(1);
      await sheet.getByRole('checkbox', { name: 'Import legacy-desk' }).click();
      await sheet.getByTestId('import-submit').click();
      await expect(sheet).toBeHidden();
      await expect(rows(page).filter({ hasText: 'legacy-desk' })).toHaveCount(1);
      const post = api.calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/compute/import'));
      expect((post?.body as { provider_ids?: string[] }).provider_ids).toEqual(['cmp_legacy']);
    });
  });

  // W01-SEC-12c: only the install operator imports, so another owner sees no Import and no dead control.
  test.describe('import, an owner who is not the install operator', () => {
    test.use({
      apiOptions: {
        ...withCompute({ source: 'fake', importable: [{ provider_id: 'cmp_legacy', kind: 'miosa_computer', name: 'legacy-desk', status: 'stopped', status_text: 'Stopped', size: 'small' }] }),
        installOperator: false,
      },
    });
    test('no Import, and ?import=1 opens nothing and lists nothing', async ({ page, api }) => {
      await page.goto('/compute?import=1');
      await expect(page.getByTestId('compute-make').first()).toBeVisible();
      await expect.poll(() => api.calls.some((c) => c.url.pathname === '/api/v1/fos/system')).toBe(true);
      await expect(page.getByTestId('compute-import')).toHaveCount(0);
      await expect(page.getByTestId('import-sheet')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0);
      expect(api.calls.some((c) => c.url.pathname.endsWith('/compute/import')), 'the import list is never read').toBe(false);
    });
  });

  test.describe('import, the install operator', () => {
    test.use({ apiOptions: { ...withCompute({ source: 'fake' }), installOperator: true } });
    test('Import shows to the operator', async ({ page }) => {
      await page.goto('/compute');
      await expect(page.getByTestId('compute-import')).toBeVisible();
    });
  });
});

test.describe('P6 computer page', () => {
  test.describe('terminal', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox] }) });
    test('terminal runs echo', async ({ page }) => {
      // W13-13 replaced the line-mode tab: keys go to the shell raw and it echoes them.
      await page.goto('/compute/sb1?tab=terminal');
      const term = page.getByTestId('terminal');
      await expect(term).toContainText('Connected');
      await term.getByTestId('ide-terminal-input').first().focus();
      await page.keyboard.type('echo hello from the shell');
      await page.keyboard.press('Enter');
      await expect(term.locator('[data-slot="terminal-screen"]').first()).toContainText(/hello from the shell[\s\S]*hello from the shell/);
    });
  });

  test.describe('files', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox], files: { '/workspace/notes.txt': 'hello notes', '/workspace/out/cut.mp4': 'video' } }) });
    test('files upload and download', async ({ page }) => {
      await page.goto('/compute/sb1?tab=files');
      const files = page.getByTestId('files');
      await expect(files).toContainText('notes.txt');
      await expect(files).toContainText('out');
      await files.getByText('notes.txt').click();
      const [download] = await Promise.all([page.waitForEvent('download'), files.getByTestId('files-download').click()]);
      expect(download.suggestedFilename()).toBe('notes.txt');
      // Wait on the PUT itself: "Uploading brief.md" shows before it is sent.
      const put = page.waitForRequest((r) => r.method() === 'PUT' && new URL(r.url()).pathname.endsWith('/files/content'));
      await files.getByTestId('files-upload-input').setInputFiles({ name: 'brief.md', mimeType: 'text/markdown', buffer: Buffer.from('# Brief') });
      expect(new URL((await put).url()).searchParams.get('path')).toBe('/workspace/brief.md');
      await expect(files.getByRole('treeitem', { name: /brief\.md/ })).toBeVisible();
      await expect(files.getByText('Uploading brief.md')).toHaveCount(0);
    });
  });

  test.describe('activity', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [stopped] }), expectedHttpErrors: confirmCalls });
    test('an action shows in Activity with who did it', async ({ page }) => {
      await page.goto('/compute/cmp1');
      await page.getByTestId('computer-action-start').click();
      await page.getByTestId('compute-confirm').getByRole('button', { name: 'Start' }).click();
      await page.getByRole('tab', { name: 'Activity' }).click();
      await expect(page.getByTestId('activity-row').first()).toContainText('Ada Founder');
    });
  });
});
