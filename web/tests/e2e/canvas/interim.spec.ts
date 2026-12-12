import { expect, test } from '../fixtures';
import { withAgents } from '../mocks/agents';
import { withCanvas } from '../mocks/canvas';
import { API_URL, activate, content, openWork, win, windowOf } from './helpers';

/**
 * C-42 (C §3.9): the P1 interim renderers. A chat window is 2.1's thread
 * view (a message sent in it streams its reply), a module window renders its
 * page, and a video window shows the edit's latest poster with no <video>
 * element (V's player lands in P5).
 */

const EDIT = 'edit-launch-cut';
// A 1 x 1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const WINDOWS = [
  win('agent_chat', { x: 20, y: 20, w: 440, h: 560, ref: { type: 'thread', id: 'thread-team' }, title: 'Team' }),
  win('module', { x: 480, y: 20, w: 760, h: 560, ref: { type: 'module_page', id: 'usage:usage' }, props: { path: '/usage' }, title: 'Usage' }),
  win('video', { x: 1260, y: 20, w: 480, h: 400, ref: { type: 'studio_edit', id: EDIT }, title: 'Launch cut' }),
];

test.use({ viewport: { width: 2000, height: 1000 }, apiOptions: withAgents({ agents: [], replyDelay: 600 }, withCanvas({ windows: WINDOWS }, { fakes: ['llm'] })) });

test.beforeEach(async ({ page }) => {
  await page.route(`${API_URL}/api/v1/fos/studio/edits/${EDIT}`, (r) =>
    r.fulfill({ status: 200, headers: { 'access-control-allow-origin': r.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' }, body: JSON.stringify({ edit: { name: 'Launch cut', poster_url: `${API_URL}/e2e-poster/${EDIT}.png` } }) }),
  );
  await page.route(`${API_URL}/e2e-poster/**`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
});

test('a message sent in a chat window streams', async ({ page }) => {
  await openWork(page);
  const chat = windowOf(page, 'agent_chat');
  await expect(content(chat).locator('[data-chat-window] [data-testid="agent-thread"]')).toBeVisible();
  await activate(chat);
  const box = content(chat).getByRole('textbox', { name: 'Message Team' });
  await box.fill('what changed today');
  await box.press('Enter');
  const reply = content(chat).locator('[data-role="assistant"]').last();
  await expect(reply).toHaveAttribute('data-status', 'streaming');
  await expect(reply).toContainText('stub reply');
  await expect(content(chat).locator('[data-role="assistant"][data-status="done"]').last()).toContainText('stub reply: what changed today');
});

test('a module window renders its page', async ({ page }) => {
  await openWork(page);
  const mod = windowOf(page, 'module');
  await expect(content(mod).getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();
  // The page only: no app frame, rail or chat dock inside a window.
  await expect(mod.locator('[data-slot="sidebar"], [data-slot="app-topbar"], [data-testid="chat-dock-toggle"]')).toHaveCount(0);
});

test('the video window shows the poster with no <video> element', async ({ page }) => {
  await openWork(page);
  const video = windowOf(page, 'video');
  const poster = content(video).locator('img[data-video-poster]');
  await expect(poster).toBeVisible();
  await expect(poster).toHaveAttribute('alt', 'Launch cut, latest version');
  await expect(poster).toHaveAttribute('src', new RegExp(`/e2e-poster/${EDIT}\\.png$`));
  await expect(video.locator('video')).toHaveCount(0);
});
