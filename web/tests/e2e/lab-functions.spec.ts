import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { LAB_API, LAB_IDS, labOptions } from './lab-helpers';

/**
 * W10-22: every 2.0 function is kept through the redesign. One walk over the
 * fork's `full` fixture, through every action in M03 §3: the quick actions,
 * the run dialog and Stop, every sheet, Send to Studio, Generate ideas, New
 * idea, freeze and void a prediction, a test, an outside push, sources, spend
 * lines and the schedule. Each write is checked where it reaches the API.
 */
test.use({ apiOptions: labOptions({ studio: true, runPolls: 50 }) });

type Call = { method: string; url: URL; body: unknown; headers: Record<string, string> };
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method !== 'GET' && c.url.pathname === `${LAB_API}${path}`);

async function openCreate(page: Page, item: string) {
  await page.getByTestId('toolbar-more').click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('every Lab function, walked on the fixture', async ({ page, api }) => {
  test.setTimeout(120_000);
  const calls = api.calls as unknown as Call[];

  // Quick actions: Add source opens Sources; New idea opens the dialog on Ideas; Log a test opens its sheet.
  await page.goto('/lab');
  await expect(page.getByTestId('lab-today')).toBeVisible();
  await page.getByTestId('lab-actions-row').getByRole('button', { name: 'Add source', exact: true }).click();
  await expect(page).toHaveURL(/setup=sources/);
  const setup = page.getByTestId('sheet-setup');
  await setup.getByTestId('source-handle').fill('@newcreator');
  await setup.getByTestId('source-add').click();
  await expect.poll(() => posts(calls, '/sources').length).toBe(1);
  expect(posts(calls, '/sources')[0].body).toMatchObject({ handle: '@newcreator' });
  await expect(setup.getByTestId('sources')).toBeVisible();
  // Spend lines and the schedule are on the same sheet.
  await setup.getByRole('tab', { name: 'Spend' }).click();
  await expect(setup.getByTestId('spend')).toContainText('$1.20 of $5.00 used this month.');
  await setup.getByRole('tab', { name: 'Schedule' }).click();
  await expect(setup.getByText('Daily sync of your posts and tracked creators')).toBeVisible();
  await expect(setup.getByRole('switch', { name: 'Daily brief' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByTestId('lab-actions-row').getByRole('button', { name: 'Log a test', exact: true }).click();
  const test1 = page.getByTestId('sheet-test');
  await expect(test1).toBeVisible();
  await test1.getByTestId('test-hypothesis').fill('Hooks with a number lift reels');
  await test1.getByRole('button', { name: 'Log the test' }).click();
  await expect.poll(() => posts(calls, '/tests').length).toBe(1);
  expect(posts(calls, '/tests')[0].body).toMatchObject({ hypothesis: 'Hooks with a number lift reels' });

  // The run dialog: the estimate, one confirm, one run; Stop while it runs.
  await page.goto('/lab');
  await page.getByTestId('run-now').click();
  await expect(page.getByTestId('run-statement')).toHaveText('This run reads about 120 posts for $0.12 to $0.30.');
  await page.getByTestId('run-confirm').click();
  await expect(page.getByTestId('run-progress')).toBeVisible();
  await page.getByTestId('run-stop').click();
  await expect(page.getByTestId('run-progress')).toHaveAttribute('data-state', 'stopped');
  expect(posts(calls, '/runs')).toHaveLength(1);
  expect(calls.some((c) => c.method === 'POST' && /\/runs\/[^/]+\/stop$/.test(c.url.pathname))).toBe(true);

  // Every sheet opens from its URL param.
  for (const [param, id, testid] of [
    ['post', LAB_IDS.post1, 'sheet-post'],
    ['event', LAB_IDS.event1, 'sheet-event'],
    ['idea', LAB_IDS.idea1, 'sheet-idea'],
    ['script', LAB_IDS.script1, 'sheet-script'],
    ['test', LAB_IDS.test1, 'sheet-test'],
    ['ask', 'What broke out this week?', 'sheet-ask'],
    ['setup', 'checklist', 'sheet-setup'],
  ] as const) {
    await page.goto(`/lab?${param}=${encodeURIComponent(id)}`);
    await expect(page.getByTestId(testid), param).toBeVisible();
  }

  // An outside push on an owned post.
  await page.goto(`/lab?post=${LAB_IDS.post1}`);
  const post = page.getByTestId('sheet-post');
  await post.getByRole('button', { name: 'Mark an outside push' }).click();
  await page.getByRole('menuitem', { name: 'A collab' }).click();
  await page.getByRole('dialog', { name: 'Mark an outside push' }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => posts(calls, `/posts/${LAB_IDS.post1}/exogenous`).length).toBe(1);
  expect(posts(calls, `/posts/${LAB_IDS.post1}/exogenous`)[0].body).toMatchObject({ reason: 'collab' });

  // Make this on a launch: an idea from the event, then Ideas.
  await page.goto(`/lab?event=${LAB_IDS.event1}`);
  await page.getByTestId('sheet-event').getByTestId('make-this').click();
  await expect(page).toHaveURL(/\/lab\/ideas\?idea=/);
  expect(posts(calls, '/ideas').some((c) => (c.body as { action?: string }).action === 'from_event')).toBe(true);

  // Freeze a prediction from the script editor.
  await page.goto(`/lab?script=${LAB_IDS.script1}`);
  const script = page.getByTestId('sheet-script');
  await script.getByTestId('freeze-form').getByRole('button', { name: 'Freeze my pick' }).click();
  await expect.poll(() => posts(calls, '/predictions').length).toBe(1);
  expect(posts(calls, '/predictions')[0].body).toMatchObject({ action: 'freeze', subject_kind: 'script', subject_id: LAB_IDS.script1 });
  await page.keyboard.press('Escape');

  // Void a prediction on the Ledger, with its reason.
  await page.goto('/lab/ledger');
  await page.getByTestId('void-prediction').first().click();
  await page.getByTestId('void-reason').fill('Posted to the wrong account');
  await page.getByTestId('void-confirm').click();
  await expect.poll(() => calls.filter((c) => c.method === 'POST' && /\/predictions\/[^/]+\/void$/.test(c.url.pathname)).length).toBe(1);
  expect(calls.find((c) => /\/void$/.test(c.url.pathname))!.body).toEqual({ reason: 'Posted to the wrong account' });

  // Ideas: Generate (confirmed), New idea, Send to Studio once, Dismiss.
  await page.goto('/lab');
  await openCreate(page, 'Generate ideas');
  await expect(page).toHaveURL(/\/lab\/ideas$/);
  await page.getByTestId('generate').click();
  await page.getByTestId('generate-confirm').click();
  await expect(page.getByTestId('generate-result')).toHaveText('Kept 10 of 24.');
  await page.getByTestId('lab-actions-row').getByRole('button', { name: 'New idea', exact: true }).click();
  const dialog = page.getByTestId('new-idea');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('new-idea-title').fill('A hand idea on a grounded angle');
  await dialog.getByTestId('new-idea-angle').click();
  await page.getByRole('option', { name: 'Comparison' }).click();
  await dialog.getByTestId('new-idea-save').click();
  await expect(dialog).toBeHidden();
  expect(posts(calls, '/ideas').some((c) => (c.body as { action?: string }).action === 'create')).toBe(true);
  await page.goto(`/lab/ideas?idea=${LAB_IDS.idea1}`);
  const detail = page.getByTestId('idea-detail');
  await detail.getByTestId('send-to-studio').click();
  await expect(detail.getByTestId('sent-to-studio')).toHaveAttribute('href', /^\/studio\/calendar\?idea=/);
  await detail.getByRole('button', { name: 'Dismiss' }).click();
  await expect.poll(() => calls.some((c) => c.method === 'POST' && c.url.pathname === `${LAB_API}/ideas/${LAB_IDS.idea1}/state`)).toBe(true);

  // The create menu's last two: Log an outside score goes to the Ledger.
  await page.goto('/lab');
  await openCreate(page, 'Log an outside score');
  await expect(page).toHaveURL(/\/lab\/ledger$/);
  expect(api.unmocked).toEqual([]);
});
