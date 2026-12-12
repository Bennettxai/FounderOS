import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures';
import { KNOWLEDGE_230, orgOnly, withBrain } from './mocks/brain';
import type { GraphPayload } from '../../src/graph/types';

/**
 * M07-U07, inside the Brain page's Files section (W06-23, W06-33): the Files
 * view (spec/modules/M07-brain.md §3.3) against the brain
 * mock: browse the node forest and a node's files, preview through
 * /brain/read, upload a PDF and watch the log reach indexed, see a private
 * website refused with the server's reason, and every OE state honestly.
 */
const PDF = fileURLToPath(new URL('../fixtures/brain/board-deck.pdf', import.meta.url));

const emptyBrain: GraphPayload = (() => {
  const g = orgOnly(KNOWLEDGE_230);
  return { ...g, meta: { ...g.meta, stats: { signals: 0, contexts: 0, entities: 0, edges: 0, memories: 0, claims_pending: 0 } } };
})();

test.describe('live', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

  test('browse the node forest, a node\'s files and the preview sheet', async ({ page }) => {
    await page.goto('/brain/files');
    const nodes = page.getByTestId('brain-nodes');
    await expect(nodes.getByRole('tree', { name: 'Brain nodes' })).toBeVisible();
    await nodes.getByRole('treeitem', { name: /^Sales/ }).click();
    const files = page.getByTestId('brain-node-files');
    await expect(files.getByRole('treeitem').first()).toBeVisible();
    await files.getByRole('treeitem').first().click();
    const sheet = page.getByTestId('brain-preview');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('brain-preview-content')).toContainText('growth retainer');
    await expect(page.getByTestId('brain-oe-chip').getByTestId('brain-state')).toContainText('Live');
  });

  test('what is indexed shows the real counts', async ({ page }) => {
    await page.goto('/brain/files');
    const stats = page.getByTestId('brain-stats');
    await expect(stats.getByTestId('brain-stat-contexts')).toContainText(String(KNOWLEDGE_230.meta.stats.contexts));
    await expect(stats.getByTestId('brain-stat-claims_pending')).toContainText('from the brain');
    await expect(stats.getByTestId('brain-stat-signals').getByRole('img', { name: `Signals: ${KNOWLEDGE_230.meta.stats.signals}` })).toBeVisible();
  });

  test('upload a PDF: the log shows sending, then indexed', async ({ page, api }) => {
    await page.goto('/brain/files');
    await expect(page.getByTestId('brain-ingest-log')).toContainText('Nothing added yet.');
    await page.getByTestId('brain-upload-input').setInputFiles(PDF);
    const log = page.getByTestId('brain-ingest-log');
    await expect(log).toContainText('board-deck');
    await expect(log.getByText('Indexed')).toBeVisible({ timeout: 8000 });
    const post = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/brain/ingest/file');
    expect(post?.headers['content-type']).toContain('multipart/form-data');
    expect(post?.headers['idempotency-key']).toBeTruthy();
  });

  test('add text lands in the log as indexed', async ({ page }) => {
    await page.goto('/brain/files');
    await page.getByRole('button', { name: 'Add text' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add text' });
    await dialog.getByLabel('Title').fill('Refund policy');
    await dialog.getByLabel('Text').fill('Refunds within 30 days.');
    await dialog.getByRole('button', { name: 'Add to brain' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('brain-ingest-log')).toContainText('Refund policy');
    await expect(page.getByTestId('brain-ingest-log').getByText('Indexed')).toBeVisible();
  });

  test.describe('refusals', () => {
    test.use({ apiOptions: withBrain({}, { connections: 'live' }), expectedHttpErrors: ['/api/v1/fos/brain/ingest/url', '/api/v1/fos/brain/ingest/file'] });

    test('a private website is refused with the reason', async ({ page }) => {
      await page.goto('/brain/files');
      await page.getByRole('button', { name: 'Add a website' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a website' });
      await dialog.getByLabel('Web address').fill('http://192.168.1.10/admin');
      await dialog.getByRole('button', { name: 'Add page' }).click();
      await expect(dialog.getByTestId('brain-url-error')).toContainText('private network');
      await expect(page.getByTestId('brain-ingest-log')).toContainText('Nothing added yet.');
    });

    test('a type the brain does not take shows the inline error', async ({ page }) => {
      await page.goto('/brain/files');
      await page.getByTestId('brain-upload-input').setInputFiles({ name: 'tool.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
      await expect(page.getByTestId('brain-upload-error')).toContainText("isn't a type the brain takes");
    });
  });
});

test.describe('stats that failed', () => {
  test.use({ apiOptions: withBrain({ statsFail: true }, { connections: 'live' }) });
  test('every count reads Not reported, never 0', async ({ page }) => {
    await page.goto('/brain/files');
    const stats = page.getByTestId('brain-stats');
    for (const k of ['contexts', 'entities', 'edges', 'memories', 'claims_pending']) {
      await expect(stats.getByTestId(`brain-stat-${k}`)).toContainText('Not reported');
    }
    await expect(stats.getByTestId('brain-stat-signals')).toContainText('Not reported');
    expect(await stats.innerText()).not.toMatch(/\d/);
  });
});

test.describe('empty brain', () => {
  test.use({ apiOptions: withBrain({ graph: emptyBrain }, { connections: 'live' }) });
  test('says what to do first', async ({ page }) => {
    await page.goto('/brain/files');
    await expect(page.getByTestId('brain-files-empty')).toContainText('Nothing in the brain yet. Upload a file, paste text or add a website.');
  });
});

test.describe('snapshot', () => {
  test.use({ apiOptions: withBrain({ state: 'snapshot' }, { connections: 'live' }) });
  test('browsing is disabled and counts come from the snapshot', async ({ page }) => {
    await page.goto('/brain/files');
    await expect(page.getByTestId('brain-files').getByTestId('brain-notice')).toContainText('Files need a live brain; showing counts from 2 h ago.');
    await expect(page.getByTestId('brain-oe-chip').getByTestId('brain-state')).toContainText('Snapshot, 2 h old');
    await expect(page.getByTestId('brain-nodes')).toContainText('Files need a live brain.');
    await expect(page.getByTestId('brain-stats').getByTestId('brain-stat-contexts')).toContainText(String(KNOWLEDGE_230.meta.stats.contexts));
  });
});

test.describe('down', () => {
  test.use({ apiOptions: withBrain({ state: 'down' }, { connections: 'live' }) });
  test('shows the real error and no counts', async ({ page }) => {
    await page.goto('/brain/files');
    await expect(page.getByTestId('brain-files').getByTestId('brain-notice')).toContainText('The brain is down: OptimalEngine failed: connection refused (127.0.0.1:4200)');
    await expect(page.getByTestId('brain-oe-chip').getByTestId('brain-state')).toContainText('Down');
    await expect(page.getByTestId('brain-stats').getByTestId('brain-stat-contexts')).toContainText('Not reported');
  });
});

test.describe('not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }) });
  test('Not set up with the Set up link; adding is off; no numbers', async ({ page, api }) => {
    await page.goto('/brain/files');
    await expect(page.getByTestId('brain-files').getByTestId('brain-notice')).toContainText('Not set up');
    await expect(page.getByTestId('brain-files').locator('[data-testid="brain-notice"] a[href$="/connections#optimalengine"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload files' })).toBeDisabled();
    for (const el of await page.locator('[data-depends="optimalengine"]').all()) expect(await el.innerText()).not.toMatch(/\d/);
    expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/brain/nodes' || c.url.pathname === '/api/v1/fos/brain/stats')).toBe(false);
  });
});
