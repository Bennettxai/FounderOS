import { expect, test } from './fixtures';
import { GMAIL_DRAFT } from './mocks/settings';

// M12-U10: register, name the workspace, build the profile from the Gmail
// fixture, confirm it, add a department from a suggestion, keys, done.
test.use({
  apiOptions: { signedIn: false, workspaces: [], settings: { needs: { gmail: true, llm: true } } },
  withWorkspace: false,
  expectedHttpErrors: ['/api/v1/fos/settings/onboarding/scan'],
});

test('onboarding from register to done', async ({ page, api }) => {
  await page.goto('/register');
  await page.getByLabel('Name').fill('Ada Founder');
  await page.getByLabel('Email').fill('ada.new@example.com');
  await page.getByLabel('Password').fill('Another-Strong-Pass');
  await page.getByRole('button', { name: 'Create account' }).click();
  // No workspace yet: the frame asks for the first one.
  const first = page.getByTestId('first-workspace');
  await first.getByLabel('Workspace name').fill('Northwind');
  await first.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();

  await page.goto('/welcome');
  const rail = page.getByTestId('step-rail');
  await expect(rail.locator('[data-step="workspace"]')).toHaveAttribute('data-state', 'current');
  await page.getByTestId('step-workspace').getByRole('button', { name: 'Continue' }).click();

  const profile = page.getByTestId('step-profile');
  await profile.getByRole('button', { name: 'Build my profile from Gmail' }).click();
  await expect(profile).toContainText('$0.01 in model spend');
  await profile.getByRole('button', { name: 'Run the scan' }).click();
  await expect(profile.getByTestId('profile-draft')).toBeVisible();
  await expect(profile.getByLabel('Summary')).toHaveValue(GMAIL_DRAFT.summary);
  await profile.getByRole('button', { name: 'Confirm profile' }).click();

  const depts = page.getByTestId('step-departments');
  await expect(depts.getByTestId('department-suggestions')).toContainText('Suggested from your Gmail profile');
  await depts.getByRole('button', { name: 'Support' }).click();
  await expect(depts).toContainText('Added');
  await depts.getByRole('button', { name: 'Continue' }).click();

  const keys = page.getByTestId('step-connections');
  await expect(keys.locator('a[href$="/connections#llm"]')).toBeVisible();
  await keys.getByRole('button', { name: 'Continue' }).click();

  await page.getByTestId('step-team').getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByTestId('step-done')).toBeVisible();
  await page.getByTestId('step-done').getByRole('button', { name: 'Go to Home' }).click();
  await expect(page).toHaveURL(/\/$/);

  const scan = api.calls.filter((c) => c.url.pathname === '/api/v1/fos/settings/onboarding/scan').map((c) => c.body);
  expect(scan).toEqual([{ confirm: false }, { confirm: true }]);
  const confirm = api.calls.find((c) => c.url.pathname === '/api/v1/fos/settings/onboarding/profile');
  expect(confirm?.body).toMatchObject({ business_profile: { summary: GMAIL_DRAFT.summary } });
  const created = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/settings/departments');
  expect(created?.body).toMatchObject({ name: 'Support' });
  expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/settings/onboarding/complete')).toBe(true);
});

test.describe('without Gmail or a model key', () => {
  test.use({ apiOptions: { settings: { needs: { gmail: false, llm: false } } }, withWorkspace: true });
  test('the profile step shows both Set up links and Write it by hand', async ({ page }) => {
    await page.goto('/welcome');
    await page.getByTestId('step-workspace').getByRole('button', { name: 'Continue' }).click();
    const profile = page.getByTestId('step-profile');
    await expect(profile.getByText('Not set up')).toBeVisible();
    await expect(profile.locator('a[href$="/connections#gmail"]')).toBeVisible();
    await expect(profile.locator('a[href$="/connections#llm"]')).toBeVisible();
    await profile.getByRole('button', { name: 'Write it by hand' }).click();
    await expect(profile.getByTestId('profile-draft')).toBeVisible();
  });
});
