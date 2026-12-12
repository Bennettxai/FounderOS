import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { API_URL } from './mock-api';
import { mockComputer, withCompute } from './mocks/compute';
import { settingsState, type Role } from './mocks/settings';
import { canopyState, withW13 } from './mocks/w13';

/**
 * W13 §4.3: the IDE in Compute. The interactive terminal over M06's exec
 * stream (W13-13), the editor on M06's files routes with ETags (W13-16), This
 * Mac (W13-18), the entry points by role (W13-37) and the demo workspace
 * (W13-40), against the compute mock (PTY semantics, ETag and If-Match) and
 * the W13 mock (local operator, Canopy, a fake window.fos for the app).
 */

const sandbox = mockComputer({ id: 'sb1', name: 'Render box', kind: 'miosa_sandbox', status: 'running' });
const stopped = mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped' });

const asRole = (role: Role) => {
  const state = settingsState();
  state.members[0]!.role = role;
  return { settings: { state } };
};

const term = (page: Page) => page.getByTestId('terminal');
/** The active shell's screen: the kit TerminalSession's xterm rows. */
const activeLog = (page: Page) => term(page).locator('[data-testid="ide-terminal-pane"][data-active] [data-slot="terminal-screen"]');

async function typeInTerminal(page: Page, text: string) {
  await term(page).locator('[data-testid="ide-terminal-pane"][data-active] [data-testid="ide-terminal-input"]').focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** The open file's text as the kit CodeEditor (Monaco) shows it: its rendered lines, top to bottom. */
async function editorText(box: Locator): Promise<string> {
  await expect(box.locator('[data-slot="code-editor"]')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  return box.locator('.monaco-editor .view-lines').evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>('.view-line')]
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
      .map((l) => (l.textContent ?? '').replace(/\u00a0/g, ' ').replace(/[\u200b\u200c]/g, ''))
      .join('\n'),
  );
}

/** Replace the open file's text, as a person would: select all, then type. */
async function fillEditor(page: Page, box: Locator, text: string) {
  await expect(box.locator('[data-slot="code-editor"]')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
  await box.locator('.monaco-editor .view-lines').click();
  // The test browser reports a Windows user agent, so Monaco's Cmd A is Ctrl A here.
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(text);
}

test.describe('terminal (W13-13)', () => {
  test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox, stopped] }), expectedHttpErrors: ['/api/v1/fos/compute/computers/cmp1/actions/start'] });

  test('sandbox terminal: echo, resize, tabs', async ({ page, api }) => {
    type Frame = { type: string; cols?: number; rows?: number; data?: string };
    const frames = () => api.calls.filter((c) => c.method === 'WS').map((c) => c.body as Frame);
    await page.goto('/compute/sb1?tab=terminal');
    await expect(term(page)).toContainText('Connected');
    await expect(activeLog(page)).toContainText('$');
    // Raw keys: each character is its own stdin frame, echoed by the shell.
    await typeInTerminal(page, 'echo hello ide');
    await expect(activeLog(page)).toContainText(/echo hello ide[\s\S]*hello ide/);
    expect(frames().filter((f) => f.type === 'stdin').map((f) => f.data).join('')).toBe('echo hello ide\r');
    // Backspace erases on the shell, not in a local field.
    await page.keyboard.type('echo abx');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('c');
    await page.keyboard.press('Enter');
    await expect(activeLog(page)).toContainText(/echo abc[\s\S]*abc/);
    await expect(activeLog(page)).not.toContainText('abx');
    // Resize: the first frame sizes the shell to the box; a narrower window sends a new size.
    const first = frames().find((f) => f.type === 'resize')!;
    expect(first.cols).toBeGreaterThan(20);
    await typeInTerminal(page, 'stty size');
    await expect(activeLog(page)).toContainText(`${first.rows} ${first.cols}`);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect.poll(() => frames().filter((f) => f.type === 'resize').length).toBeGreaterThan(1);
    expect(frames().filter((f) => f.type === 'resize').at(-1)!.cols).toBeLessThan(first.cols!);
    // Tabs: up to five, each its own shell, kept while another shows.
    const add = term(page).getByTestId('ide-terminal-new');
    for (let i = 0; i < 4; i++) await add.click();
    await expect(term(page).getByTestId('ide-terminal-tab')).toHaveCount(5);
    await expect(add).toBeDisabled();
    await term(page).getByRole('tab', { name: 'Shell 1' }).click();
    await expect(activeLog(page)).toContainText('hello ide');
    await term(page).getByTestId('ide-terminal-close').click();
    await expect(term(page).getByTestId('ide-terminal-tab')).toHaveCount(4);
    await expect(add).toBeEnabled();
  });

  test('not running offers start', async ({ page, api }) => {
    await page.goto('/compute/cmp1?tab=terminal');
    const empty = page.getByTestId('terminal-not-live');
    await expect(empty).toContainText('Start it to open a terminal.');
    await empty.getByTestId('terminal-not-live-start').click();
    // M06's 412 confirm states the cost first; Start goes through it.
    const confirm = page.getByTestId('compute-confirm');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/computers/cmp1/actions/start')).length).toBe(2);
    await expect(term(page)).toContainText('Connected');
  });
});

test.describe('editor (W13-16)', () => {
  const big = 'x'.repeat(2 * 1024 * 1024 + 10);
  test.use({
    apiOptions: withCompute({ source: 'fake', computers: [sandbox], files: { '/workspace/notes.md': '# Notes\nfirst line\n', '/workspace/render.mov': big, '/workspace/logo.png': '\u0000PNG' } }),
    // The conflict case's first save answers 409 file_changed, which the browser logs.
    expectedHttpErrors: ['/api/v1/fos/compute/computers/sb1/files/content'],
  });

  const editor = (page: Page) => page.getByTestId('editor');

  test('open edit save', async ({ page, api }) => {
    await page.goto('/compute/sb1?tab=editor');
    await editor(page).getByRole('treeitem', { name: /notes\.md/ }).click();
    const text = editor(page).getByTestId('ide-editor-text');
    await expect.poll(() => editorText(text)).toBe('# Notes\nfirst line\n');
    await fillEditor(page, text, '# Notes\nsecond line\n');
    await expect(editor(page).getByTestId('ide-editor-state')).toHaveText('Unsaved changes');
    await editor(page).getByTestId('ide-editor-save').click();
    await expect(editor(page).getByTestId('ide-editor-state')).toHaveText('Saved');
    const put = api.calls.find((c) => c.method === 'PUT' && c.url.pathname.endsWith('/files/content'))!;
    expect(put.url.searchParams.get('path')).toBe('/workspace/notes.md');
    expect(put.headers['if-match']).toMatch(/^"/);
    // Reopening shows the saved text.
    await page.reload();
    await editor(page).getByRole('treeitem', { name: /notes\.md/ }).click();
    await expect.poll(() => editorText(editor(page).getByTestId('ide-editor-text'))).toBe('# Notes\nsecond line\n');
    // Cmd S (Ctrl S under the test browser's Windows user agent) saves from inside the editor.
    await fillEditor(page, editor(page).getByTestId('ide-editor-text'), '# Notes\nthird line\n');
    await expect(editor(page).getByTestId('ide-editor-state')).toHaveText('Unsaved changes');
    await page.keyboard.press('Control+s');
    await expect(editor(page).getByTestId('ide-editor-state')).toHaveText('Saved');
    const puts = api.calls.filter((c) => c.method === 'PUT' && c.url.pathname.endsWith('/files/content'));
    expect(puts).toHaveLength(2);
  });

  test('conflict offers reload or overwrite', async ({ page }) => {
    await page.goto('/compute/sb1?tab=editor');
    await editor(page).getByRole('treeitem', { name: /notes\.md/ }).click();
    const text = editor(page).getByTestId('ide-editor-text');
    await expect.poll(() => editorText(text)).toMatch(/first line/);
    // Someone else changes the file underneath (a plain upload, no If-Match).
    await page.evaluate(
      async (url) => void (await fetch(url, { method: 'PUT', credentials: 'include', headers: { 'X-Workspace-ID': 'ws-e2e' }, body: 'changed elsewhere\n' })),
      `${API_URL}/api/v1/fos/compute/computers/sb1/files/content?path=${encodeURIComponent('/workspace/notes.md')}`,
    );
    await fillEditor(page, text, 'mine\n');
    await editor(page).getByTestId('ide-editor-save').click();
    const conflict = editor(page).getByTestId('ide-editor-conflict');
    await expect(conflict).toContainText('This file changed since you opened it');
    // Reload shows theirs and drops mine.
    await conflict.getByTestId('ide-editor-reload').click();
    await expect.poll(() => editorText(text)).toBe('changed elsewhere\n');
    // Overwrite sends mine over theirs with the current tag.
    await page.evaluate(
      async (url) => void (await fetch(url, { method: 'PUT', credentials: 'include', headers: { 'X-Workspace-ID': 'ws-e2e' }, body: 'changed again\n' })),
      `${API_URL}/api/v1/fos/compute/computers/sb1/files/content?path=${encodeURIComponent('/workspace/notes.md')}`,
    );
    await fillEditor(page, text, 'mine for real\n');
    await editor(page).getByTestId('ide-editor-save').click();
    await editor(page).getByTestId('ide-editor-overwrite').click();
    await expect(editor(page).getByTestId('ide-editor-state')).toHaveText('Saved');
    await expect(editor(page).getByTestId('ide-editor-conflict')).toHaveCount(0);
  });

  test('large file offers download', async ({ page }) => {
    await page.goto('/compute/sb1?tab=editor');
    await editor(page).getByRole('treeitem', { name: /render\.mov/ }).click();
    const dl = editor(page).getByTestId('ide-editor-download');
    await expect(dl).toContainText('This file is too large to edit here');
    const [download] = await Promise.all([page.waitForEvent('download'), dl.getByTestId('ide-editor-download-button').click()]);
    expect(download.suggestedFilename()).toBe('render.mov');
    await editor(page).getByRole('treeitem', { name: /logo\.png/ }).click();
    await expect(editor(page).getByTestId('ide-editor-download')).toContainText("This file isn't text");
  });

  test('leaving with changes asks', async ({ page }) => {
    await page.goto('/compute/sb1?tab=editor');
    await editor(page).getByRole('treeitem', { name: /notes\.md/ }).click();
    await fillEditor(page, editor(page).getByTestId('ide-editor-text'), 'unsaved\n');
    // Opening another file asks first.
    await editor(page).getByRole('treeitem', { name: /logo\.png/ }).click();
    const ask = page.getByTestId('ide-editor-ask-switch');
    await expect(ask).toContainText('Leave without saving?');
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    await expect.poll(() => editorText(editor(page).getByTestId('ide-editor-text'))).toBe('unsaved\n');
    // Switching tabs keeps the edit (the editor stays mounted).
    await page.getByRole('tab', { name: 'Terminal' }).click();
    await page.getByRole('tab', { name: 'Editor' }).click();
    await expect.poll(() => editorText(editor(page).getByTestId('ide-editor-text'))).toBe('unsaved\n');
    // Leaving the page asks; Keep editing stays, Leave goes (through the rail, 2.2 CR80).
    const rail = page.getByRole('navigation', { name: 'FounderOS navigation' });
    await rail.getByRole('link', { name: 'Brain', exact: true }).click();
    const leave = page.getByTestId('ide-editor-ask-leave');
    await expect(leave).toBeVisible();
    await leave.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page).toHaveURL(/\/compute\/sb1/);
    await rail.getByRole('link', { name: 'Brain', exact: true }).click();
    await page.getByTestId('ide-editor-ask-leave').getByRole('button', { name: 'Leave' }).click();
    await expect(page).toHaveURL(/\/brain$/);
  });
});

test.describe('entry points by role (W13-37)', () => {
  for (const role of ['member', 'manager'] as const) {
    test.describe(role, () => {
      test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox] }, asRole(role)) });
      test(`entry points by role: ${role === 'member' ? 'member sees none' : 'manager sees both'}`, async ({ page }) => {
        await page.goto('/compute');
        await page.getByRole('button', { name: 'Actions for Render box' }).click();
        const menu = page.getByRole('menu');
        await expect(menu.getByRole('menuitem', { name: 'Open' })).toBeVisible();
        await expect(menu.getByTestId('compute-action-terminal')).toHaveCount(role === 'member' ? 0 : 1);
        await expect(menu.getByTestId('compute-action-editor')).toHaveCount(role === 'member' ? 0 : 1);
        await page.keyboard.press('Escape');
        await page.goto('/compute/sb1');
        await expect(page.getByRole('tab', { name: 'Details' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Terminal' })).toHaveCount(role === 'member' ? 0 : 1);
        await expect(page.getByRole('tab', { name: 'Editor' })).toHaveCount(role === 'member' ? 0 : 1);
        if (role === 'manager') {
          await page.goto('/compute');
          await page.getByRole('button', { name: 'Actions for Render box' }).click();
          await page.getByRole('menu').getByTestId('compute-action-editor').click();
          await expect(page).toHaveURL(/\/compute\/sb1\?tab=editor/);
          await expect(page.getByTestId('editor')).toBeVisible();
        }
      });
    });
  }
});

test.describe('This Mac (W13-18)', () => {
  test.describe('in a browser', () => {
    test.use({ apiOptions: withCompute({ source: 'fake', computers: [sandbox] }) });
    test('this mac absent in a browser', async ({ page, api }) => {
      await page.goto('/compute');
      await expect(page.getByTestId('compute-table')).toBeVisible();
      await expect(page.getByTestId('compute-this-mac')).toHaveCount(0);
      await expect(page.getByTestId('canopy-card')).toHaveCount(0);
      await page.goto('/compute/this-mac');
      await expect(page.getByTestId('this-mac-elsewhere')).toContainText("This Mac's terminal opens in the FounderOS app on this Mac.");
      await expect(page.getByTestId('this-mac-terminal')).toHaveCount(0);
      // A browser never asks for operator mode: only Electron main can add the header.
      expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/local/operator')).toEqual([]);
    });
  });

  test.describe('in the app, not the operator', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: false, reason: 'not_install_operator' } }, withCompute({ source: 'fake', computers: [sandbox] })) });
    test('this mac absent for another account in the app', async ({ page }) => {
      await page.goto('/compute');
      await expect(page.getByTestId('compute-table')).toBeVisible();
      await expect(page.getByTestId('compute-this-mac')).toHaveCount(0);
      await page.goto('/compute/this-mac');
      await expect(page.getByTestId('this-mac-elsewhere')).toBeVisible();
    });
  });

  test.describe('in the app, the operator', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' }, localFiles: { 'notes.md': 'local notes\n' } }, withCompute({ source: 'fake', computers: [sandbox] })) });
    test('this mac terminal and editor on the local bridge', async ({ page }) => {
      await page.goto('/compute');
      await page.getByTestId('compute-this-mac').click();
      await expect(page).toHaveURL(/\/compute\/this-mac/);
      const t = page.getByTestId('this-mac-terminal');
      await expect(t).toContainText('Connected');
      await t.getByTestId('ide-terminal-input').first().focus();
      await page.keyboard.type('echo on this mac');
      await page.keyboard.press('Enter');
      await expect(t.locator('[data-slot="terminal-screen"]').first()).toContainText(/echo on this mac[\s\S]*on this mac/);
      await page.getByRole('tab', { name: 'Editor' }).click();
      const ed = page.getByTestId('this-mac-editor');
      await ed.getByRole('treeitem', { name: /notes\.md/ }).click();
      await fillEditor(page, ed.getByTestId('ide-editor-text'), 'edited locally\n');
      await ed.getByTestId('ide-editor-save').click();
      await expect(ed.getByTestId('ide-editor-state')).toHaveText('Saved');
      expect(await page.evaluate(() => (window as unknown as { __w13: { files: Record<string, string> } }).__w13.files['notes.md'])).toBe('edited locally\n');
    });
  });
});

test.describe('demo workspace (W13-40)', () => {
  // The server reports the desktop and Canopy switches off in the demo workspace and Canopy not available there.
  test.use({
    apiOptions: withW13(
      { electron: true, operator: { operator: true, reason: 'ok' }, canopy: canopyState('not_available_here', 'Canopy is not part of this workspace.') },
      withCompute({ source: 'fake', computers: [sandbox] }, { fakes: ['miosa'], modules: [{ module: 'desktop', enabled: false }, { module: 'canopy', enabled: false }] }),
    ),
  });
  test('demo uses the fake, no this mac, no canopy', async ({ page }) => {
    await page.goto('/compute');
    await expect(page.getByTestId('compute-table')).toBeVisible();
    await expect(page.getByTestId('compute-this-mac')).toHaveCount(0);
    await expect(page.getByTestId('canopy-card')).toHaveCount(0);
    const nav = page.getByRole('navigation').first();
    await expect(nav.getByRole('button', { name: 'Canopy' })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'Desktop' })).toHaveCount(0);
    // Terminal runs against the MIOSA fake's exec stream.
    await page.goto('/compute/sb1?tab=terminal');
    await typeInTerminal(page, 'echo from the fake');
    await expect(activeLog(page)).toContainText(/echo from the fake[\s\S]*from the fake/);
  });
});
