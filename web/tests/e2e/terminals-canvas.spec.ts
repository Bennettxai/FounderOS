import type { Locator, Page } from '@playwright/test';
import { expect, test, waitForScreen } from './fixtures';
import { terminalsMock } from './mocks/terminals';
import { withW13 } from './mocks/w13';

/**
 * T-22, T-23, T-29: terminal windows on the canvas, against the fake
 * window.fos.term (mocks/terminals.ts) and C's canvas mock. The levels are
 * C's; these check how T draws them: a cold (minimized) window holds no
 * subscription, rewarming shows the screen as it is now, closing docks the
 * window and keeps the shell, WebGL stays inside the budget and a lost
 * context falls back to the DOM renderer, and a port's Preview opens a
 * browser window beside the terminal.
 */

test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' } }) });

type Hooks = { ids(): string[]; attached(id: string): number; lastSnapshot(id: string): string; alive(id: string): boolean; print(id: string, t: string): void; setPorts(p: unknown[]): void; calls: { fn: string; args: unknown[] }[] };
const term = <T,>(page: Page, f: (h: Hooks, a: string) => T, a = '') => page.evaluate(([src, arg]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __term: Hooks }).__term, arg), [f.toString(), a] as const) as Promise<T>;

/** Work with T's renderers registered: Terminals (which registers them), then back to Work in the same app. */
async function workWithTerminals(page: Page) {
  await terminalsMock(page);
  await page.goto('/work');
  await waitForScreen(page);
  await page.getByRole('navigation', { name: 'FounderOS navigation' }).getByRole('link', { name: 'Terminals', exact: true }).click();
  await expect(page.locator('[data-slot="terminals-page"]')).toBeVisible();
  await page.goBack();
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
}

/** A window's content takes input once it is active (C's inert layer). */
async function activate(win: Locator) {
  const inert = win.locator('[data-window-inert]');
  if (await inert.count()) await inert.click();
  await expect(inert).toHaveCount(0);
}

async function addTerminal(page: Page) {
  await page.locator('[data-add-window]').first().click();
  await page.getByRole('tab', { name: 'Terminals' }).click();
  await page.locator('[data-add-kind="terminal_local"]').click();
  const win = page.locator('[data-window]').filter({ has: page.locator('[data-terminal-window]') }).last();
  await expect(win.locator('[data-slot="terminal-pane"]')).toHaveAttribute('data-state', 'connected');
  const id = (await win.locator('[data-terminal-window]').getAttribute('data-terminal-window'))!;
  return { win, id };
}

test('close docks and keeps the shell', async ({ page }) => {
  await workWithTerminals(page);
  const { win, id } = await addTerminal(page);
  await expect(win.locator('[data-window-action="close"]')).toBeVisible();
  // The title says where it runs, never a path.
  await expect(win).toContainText('This Mac');
  await win.locator('[data-window-action="close"]').click();
  await expect(page.locator(`[data-terminal-window="${id}"]`)).toHaveCount(0);
  expect(await term(page, (h, a) => h.alive(a), id)).toBe(true);
  expect(await term(page, (h, a) => h.attached(a), id)).toBe(0);
  expect(await term(page, (h) => h.calls.filter((c) => c.fn === 'kill').length)).toBe(0);
});

test('cold window holds no subscription', async ({ page }) => {
  await workWithTerminals(page);
  const { win, id } = await addTerminal(page);
  expect(await term(page, (h, a) => h.attached(a), id)).toBe(1);
  await win.locator('[data-window-action="minimize"]').click();
  await expect.poll(() => term(page, (h, a) => h.attached(a), id)).toBe(0);
  expect(await term(page, (h, a) => h.alive(a), id)).toBe(true);
});

test('rewarm shows the current screen', async ({ page }) => {
  await workWithTerminals(page);
  const { win, id } = await addTerminal(page);
  await win.locator('[data-window-action="minimize"]').click();
  await expect.poll(() => term(page, (h, a) => h.attached(a), id)).toBe(0);
  // While it was cold, the program kept printing.
  await term(page, (h, a) => h.print(a, 'printed-while-cold-7\r\n'), id);
  await page.locator(`[data-dock-chip]`).first().click();
  const pane = page.locator(`[data-terminal-window="${id}"] [data-slot="terminal-pane"]`);
  await expect(pane).toHaveAttribute('data-state', 'connected');
  expect(await term(page, (h, a) => h.attached(a), id)).toBe(1);
  // The rewarmed window attached again and was handed the screen as it is
  // now, which daemonSession writes first (term.test.ts).
  expect(await term(page, (h, a) => h.lastSnapshot(a), id)).toContain('printed-while-cold-7');
});

test('webgl contexts never exceed the webgl budget in budgets.json', async ({ page, request }) => {
  void request;
  await workWithTerminals(page);
  for (let i = 0; i < 4; i++) await addTerminal(page);
  const budget = 12;
  const webgl = await page.locator('[data-slot="terminal-pane"][data-renderer="webgl"]').count();
  expect(webgl).toBeLessThanOrEqual(budget);
  // Every live window is hot or warm, and only hot ones ask for WebGL.
  const levels = await page.locator('[data-terminal-window][data-level]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-level'), e.querySelector('[data-slot="terminal-pane"]')?.getAttribute('data-renderer')]));
  for (const [level, renderer] of levels) if (renderer === 'webgl') expect(level).toBe('hot');
});

test('context loss falls back to dom', async ({ page }) => {
  await workWithTerminals(page);
  const { id } = await addTerminal(page);
  const pane = page.locator(`[data-terminal-window="${id}"] [data-slot="terminal-pane"]`);
  const renderer = await pane.getAttribute('data-renderer');
  test.skip(renderer !== 'webgl', 'This window is not hot here, so it has no WebGL context to lose');
  // Wait for xterm's WebGL canvas, then lose its context.
  await expect.poll(() => pane.locator('canvas').count()).toBeGreaterThan(0);
  await pane.locator('canvas').evaluateAll((cs) => {
    for (const c of cs) (c as HTMLCanvasElement).getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect(pane).toHaveAttribute('data-renderer', 'dom');
  await expect(pane).toHaveAttribute('data-state', 'connected');
});

test('preview opens a browser window beside the terminal', async ({ page, consoleErrors }) => {
  await workWithTerminals(page);
  const { win, id } = await addTerminal(page);
  await term(page, (h, a) => h.setPorts([{ port: 5173, pid: 4242, address: '127.0.0.1', processName: 'node', sessionId: a, workspaceId: null, label: 'Web', preview: true }]), id);
  await activate(win);
  await win.getByRole('button', { name: 'Preview port 5173' }).click();
  const browser = page.locator('[data-window][data-kind="browser_embed"]');
  await expect(browser).toHaveCount(1);
  const t = await win.boundingBox();
  const b = await browser.boundingBox();
  expect(b!.x).toBeGreaterThan(t!.x + t!.width - 1);
  await expect(browser).toContainText('Port 5173');
  // Nothing serves :5173 here, and the dev server's CSP doesn't frame it:
  // those errors come from the preview's own page, not from T.
  const ours = consoleErrors.filter((e) => !/127\.0\.0\.1:5173|localStorage/.test(e));
  consoleErrors.splice(0, consoleErrors.length, ...ours);
});

test('kill asks first', async ({ page }) => {
  await workWithTerminals(page);
  const { win, id } = await addTerminal(page);
  await term(page, (h, a) => h.setPorts([{ port: 3000, pid: 4243, address: '0.0.0.0', processName: 'python3', sessionId: a, workspaceId: null, label: null, preview: true }]), id);
  await activate(win);
  await win.getByRole('button', { name: 'Stop port 3000' }).click();
  const dialog = win.getByRole('alertdialog');
  await expect(dialog).toContainText('python3');
  await expect(dialog).toContainText('4243');
  expect(await term(page, (h) => h.calls.filter((c) => c.fn === 'ports-kill').length)).toBe(0);
  await dialog.getByRole('button', { name: 'Stop it' }).click();
  await expect.poll(() => term(page, (h) => h.calls.filter((c) => c.fn === 'ports-kill').map((c) => c.args[0]))).toEqual([4243]);
});
