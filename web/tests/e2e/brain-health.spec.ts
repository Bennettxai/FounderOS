import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openBrain } from './brain-helpers';
import { KNOWLEDGE_230, withBrain } from './mocks/brain';

/**
 * W06-35: Engine health, the last section: the state, which engine (kind
 * and version), keyword-only search, the health checks' median latency and
 * the last check, and the counts. A failed read says "Not reported".
 */
const health = (page: Page) => page.getByTestId('brain-health');

test.describe('live, on the fake engine', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });
  test('state, engine kind and version, search, probe latency, last check and the counts', async ({ page }) => {
    await openBrain(page, '/brain');
    await page.getByTestId('brain-section-health').scrollIntoViewIfNeeded();
    await expect(health(page).getByTestId('brain-state')).toHaveText('Live');
    await expect(health(page).getByTestId('brain-health-engine')).toContainText('Fake engine (FOS_FAKES), version 0.3.14');
    await expect(health(page).getByTestId('brain-health-search')).toContainText('Keyword and meaning');
    await expect(health(page).getByTestId('brain-health-probe')).toContainText('Median 42 ms over the last 20');
    await expect(health(page).getByTestId('brain-health-probe')).toContainText('last ');
    await expect(health(page).getByTestId('brain-health-contexts')).toContainText(String(KNOWLEDGE_230.meta.stats.contexts));
    await expect(health(page).getByTestId('brain-health-claims_pending')).toContainText(String(KNOWLEDGE_230.meta.stats.claims_pending));
  });
});

test.describe('keyword only, on the dev engine', () => {
  test.use({ apiOptions: withBrain({ keywordOnly: true, engineKind: 'dev' }, { connections: 'live' }) });
  test('names the dev engine and the keyword-only search', async ({ page }) => {
    await openBrain(page);
    await expect(health(page).getByTestId('brain-health-engine')).toContainText('Local engine (dev stack), version 0.3.14');
    await expect(health(page).getByTestId('brain-health-search')).toContainText('Keyword only: the embedder is down');
  });
});

test.describe('failed reads', () => {
  test.use({ apiOptions: withBrain({ statsFail: true }, { connections: 'live' }) });
  test('every count reads Not reported, never 0', async ({ page }) => {
    await openBrain(page);
    for (const k of ['contexts', 'entities', 'edges', 'memories', 'claims_pending']) await expect(health(page).getByTestId(`brain-health-${k}`)).toContainText('Not reported');
    await expect(health(page).getByTestId('brain-health-signals')).toContainText('Not reported');
  });
});

test.describe('down', () => {
  test.use({ apiOptions: withBrain({ state: 'down' }, { connections: 'live' }) });
  test('the version and latency are not reported, and the real error shows', async ({ page }) => {
    await openBrain(page);
    await expect(health(page).getByTestId('brain-health-engine')).toContainText('version not reported');
    await expect(health(page).getByTestId('brain-health-probe')).toContainText('Latency not reported');
    await expect(health(page)).toContainText('OptimalEngine failed: connection refused (127.0.0.1:4200)');
  });
});

test.describe('not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }) });
  test('Not set up everywhere, with no numbers', async ({ page }) => {
    await openBrain(page);
    await expect(health(page).getByTestId('brain-health-engine')).toContainText('Not set up');
    expect(await health(page).innerText()).not.toMatch(/\d/);
  });
});
