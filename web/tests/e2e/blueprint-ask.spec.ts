import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/** M09-U04: the Ask bar: suggestions follow the scope's kind; the stub answer shows its scope and model; no provider is Not set up. */
const f = buildBlueprint();
const rep = f.nodes.find((n) => n.label === 'Rep')!.id;
const keyed = (o = {}) => withBlueprint({ graph: f, ...o }, { connectionsOptions: { states: { llm: 'key_saved' } } });

const suggestions = (page: Page) => page.getByTestId('bp-suggestions');

test.describe('with a model key', () => {
  test.use({ apiOptions: keyed() });

  test('suggestions change with the scope kind', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(suggestions(page)).toHaveAttribute('data-scope-kind', 'whole');
    await expect(suggestions(page)).toContainText('What is not wired yet?');
    await page.goto(`/blueprint?focus=${encodeURIComponent(rep)}`);
    await expect(suggestions(page)).toHaveAttribute('data-scope-kind', 'agent');
    await expect(suggestions(page)).toContainText('What does Rep do, and is it wired?');
    await page.goto(`/blueprint?focus=${encodeURIComponent('model:claude-sonnet-5-5')}`);
    await expect(suggestions(page)).toContainText('What routes to claude-sonnet-5-5?');
    await page.goto(`/blueprint?focus=${encodeURIComponent('group:install:daemons')}`);
    await expect(suggestions(page)).toContainText('Summarise Daemons in three lines.');
  });

  test('the stub answer shows its scope and model, and lands in recent asks', async ({ page, api }) => {
    await page.goto(`/blueprint?focus=${encodeURIComponent(rep)}`);
    await suggestions(page).getByText('What does Rep do, and is it wired?').click();
    const answer = page.getByTestId('bp-answer');
    await expect(answer).toContainText('stub reply: Question about Rep: What does Rep do, and is it wired?');
    await expect(page.getByTestId('bp-answer-scope')).toHaveText('About Rep');
    await expect(page.getByTestId('bp-answer-model')).toHaveText('claude-sonnet-5-5');
    const call = api.calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/blueprint/ask'))!;
    expect(call.body).toEqual({ question: 'What does Rep do, and is it wired?', selected: rep });
    expect(call.headers['idempotency-key']).toBeTruthy();
    await page.getByTestId('bp-recent').click();
    await expect(page.getByText('About Rep').last()).toBeVisible();
  });
});

test.describe('over budget', () => {
  test.use({ apiOptions: keyed({ budgetExceeded: true }), expectedHttpErrors: ['/api/v1/fos/blueprint/ask'] });
  test('the refusal sentence shows in the answer slot', async ({ page }) => {
    await page.goto('/blueprint');
    await suggestions(page).getByText('What is not wired yet?').click();
    await expect(page.getByTestId('bp-ask-error')).toContainText('This would pass the LLM budget');
  });
});

test('no provider: Ask is disabled and says Not set up, with a Set up link', async ({ page }) => {
  await page.goto('/blueprint');
  await expect(page.getByTestId('bp-ask-not-configured')).toContainText('Not set up: Ask needs a model key.');
  await expect(page.getByTestId('bp-ask').locator('a[href$="/connections#llm"]')).toBeVisible();
  await expect(page.getByTestId('bp-suggestions')).toHaveCount(0);
});
