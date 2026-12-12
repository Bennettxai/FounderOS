import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { KINDS, addMenu, content, openWork, win, windowOf } from './helpers';

/**
 * C-40 and C-41 (C §3.9): every K2 kind opens in C's frame, the Add window
 * menu offers only kinds with a registered renderer and shows the reserved
 * ones disabled, and the three availability states keep the frame and say
 * so: needs_setup (Not configured and a Set up link), operator_only outside
 * the owner's Mac, reserved ("Not available yet").
 */

const RUNTIME: Record<string, string> = { terminal_local: 'Local', browser_local: 'Local', terminal_cloud: 'Cloud', browser_cloud: 'Cloud', computer: 'Cloud' };
/** A window of every kind with something to show: its kind's minimum size, six to a row. */
const EVERY = KINDS.map((k, i) =>
  win(k.kind, {
    x: (i % 6) * 560,
    y: Math.floor(i / 6) * 460,
    w: Math.max(k.min.w, 480),
    h: Math.max(k.min.h, 400),
    ref: k.kind === 'agent_chat' || k.kind === 'conductor' ? { type: 'thread', id: 'thread-team' } : null,
    props: k.kind === 'module' ? { path: '/usage' } : k.kind === 'widget' ? { widget: 'canvas.activity' } : k.kind === 'browser_embed' ? { url: 'https://example.test/' } : {},
  }),
);

test.describe('every kind', () => {
  test.use({ viewport: { width: 1920, height: 1200 }, apiOptions: withCanvas({ windows: EVERY }) });

  test('every K2 kind opens in its frame', async ({ page, context }) => {
    await context.route('https://example.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Example</title><p>Example page</p>' }));
    await openWork(page);
    await expect(page.locator('[data-window]')).toHaveCount(KINDS.length);
    for (const k of KINDS) {
      const w = windowOf(page, k.kind);
      await expect(w, k.kind).toHaveCount(1);
      // A labelled group with C's title bar: title, Focus, Minimize, Close and the ··· menu.
      await expect(w).toHaveAttribute('role', 'group');
      await expect(w).toHaveAttribute('aria-label', k.label);
      await expect(w.locator('[data-window-title]')).toHaveText(k.label);
      for (const a of ['focus', 'minimize', 'close']) await expect(w.locator(`[data-window-action="${a}"]`), `${k.kind} ${a}`).toHaveCount(1);
      if (RUNTIME[k.kind]) await expect(w.locator('[data-window-runtime]'), k.kind).toHaveText(RUNTIME[k.kind]!);
      else await expect(w.locator('[data-window-runtime]'), k.kind).toHaveCount(0);
      // Something honest in the body at every level: never a blank frame.
      await expect.poll(async () => (await content(w).innerText()).trim().length + (await content(w).locator('iframe, img, [data-notes], .cv-board, [role="table"]').count()), k.kind).toBeGreaterThan(0);
    }
  });
});

test('the Add menu lists registered kinds and shows the reserved ones disabled', async ({ page }) => {
  await openWork(page);
  const chats = await addMenu(page, 'Chats');
  await expect(chats.locator('[data-add-kind="whatsapp"]')).toBeDisabled();
  await expect(chats.locator('[data-add-kind="whatsapp"]')).toContainText('not available yet');
  await chats.getByRole('tab', { name: 'Apps' }).click();
  await expect(chats.locator('[data-add-kind="user_module"]')).toBeDisabled();
  // Widgets: C's own kinds with a create (notes, board) and the widget catalog.
  await chats.getByRole('tab', { name: 'Widgets' }).click();
  await expect(chats.locator('[data-add-kind="notes"]')).toBeEnabled();
  await expect(chats.locator('[data-add-kind="canvas_board"]')).toBeEnabled();
  await expect(chats.locator('[data-add-widget="canvas.activity"]')).toBeEnabled();
  // Outside the owner's Mac, no operator-only kind is offered.
  await chats.getByRole('tab', { name: 'Terminals' }).click();
  await expect(chats.locator('[data-add-kind="terminal_local"]')).toHaveCount(0);
  await chats.getByRole('tab', { name: 'Browser' }).click();
  await expect(chats.locator('[data-add-kind="browser_local"]')).toHaveCount(0);
  await expect(chats.getByRole('textbox', { name: 'Web address' })).toBeVisible();
});

const STATES = [
  win('computer', { x: 20, y: 20, w: 480, h: 300 }),
  win('browser_cloud', { x: 540, y: 20, w: 480, h: 300 }),
  win('terminal_cloud', { x: 1060, y: 20, w: 480, h: 300 }),
  win('terminal_local', { x: 20, y: 360, w: 480, h: 300 }),
  win('browser_local', { x: 540, y: 360, w: 480, h: 300 }),
  win('whatsapp', { x: 1060, y: 360, w: 480, h: 380 }),
  win('user_module', { x: 1580, y: 20, w: 480, h: 380 }),
];

test.describe('states', () => {
  test.use({ viewport: { width: 2400, height: 1200 }, apiOptions: withCanvas({ windows: STATES }, { connections: 'not_set_up' }) });

  test('needs_setup, operator_only and reserved keep the frame and say so', async ({ page }) => {
    await openWork(page);
    for (const k of ['computer', 'browser_cloud', 'terminal_cloud']) {
      const c = content(windowOf(page, k));
      await expect(c.getByText('Not configured', { exact: false }), k).toBeVisible();
      // The Set up link is built by SetupLink (setupHrefFor), never a raw href.
      const link = c.locator('[data-setup-slug]');
      await expect(link, k).toHaveText('Set up');
      await expect(link, k).toHaveAttribute('href', /\/connections[^#]*#miosa$/);
    }
    for (const k of ['terminal_local', 'browser_local']) {
      await expect(content(windowOf(page, k)), k).toContainText("Runs only in the desktop app on the owner's Mac");
      await expect(windowOf(page, k).locator('iframe, [data-slot="terminal-pane"]'), k).toHaveCount(0);
    }
    for (const k of ['whatsapp', 'user_module']) await expect(content(windowOf(page, k)), k).toContainText('Not available yet');
    // Every frame stays: title, buttons, menu.
    for (const w of STATES) await expect(page.locator(`[data-window-id="${w.id}"] [data-window-titlebar]`)).toBeVisible();
  });
});
