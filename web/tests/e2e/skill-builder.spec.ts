import { expect, test } from './fixtures';
import { withSkills } from './mocks/skills';

/** M08-U05: the builder. Propose shows 1 plus up to 2 placements; a collision suggests -2; create lands on the draft page. */
test.use({
  apiOptions: withSkills({
    skills: [
      { slug: 'cold-email', description: 'Write cold email sequences for outbound leads.', group: 'Sales/Outbound' },
      { slug: 'email-copy', description: 'Write email copy for launches.', group: 'Marketing/Email' },
      { slug: 'deck', description: 'Pitch deck slides.', group: 'Fundraising/Decks' },
      { slug: 'draft-follow-email-sequence-outbound', description: 'Taken on purpose.', group: 'Sales/Outbound' },
    ],
  }),
});

test('propose, a collision suggestion, then create lands on the draft page', async ({ page }) => {
  await page.goto('/skills/new');
  await expect(page.getByTestId('builder-propose')).toBeDisabled();
  await page.getByTestId('builder-description').fill('Draft a follow-up email sequence for outbound leads');
  await page.getByTestId('builder-propose').click();
  const places = page.getByTestId('builder-placements');
  await expect(places.getByRole('radio')).toHaveCount(4); // three placements and Other
  await expect(places.getByRole('radio').first()).toBeChecked();
  await expect(places).toContainText('Sales / Outbound');
  await expect(places).toContainText('Marketing / Email');
  await expect(page.getByTestId('builder-name')).toHaveValue('draft-follow-email-sequence-outbound');
  await expect(page.getByTestId('builder-collision')).toContainText('draft-follow-email-sequence-outbound-2');
  await expect(page.getByTestId('builder-create-button')).toBeDisabled();
  await page.getByTestId('builder-use-suggestion').click();
  await expect(page.getByTestId('builder-name')).toHaveValue('draft-follow-email-sequence-outbound-2');
  await expect(page.getByTestId('builder-slug')).toContainText('Sales / Outbound / draft-follow-email-sequence-outbound-2');
  await page.getByTestId('builder-create-button').click();
  await expect(page).toHaveURL(/\/skills\/draft-follow-email-sequence-outbound-2$/);
  await expect(page.getByTestId('skill-draft-banner')).toBeVisible();
  await expect(page.getByTestId('skill-what')).toContainText('Draft a follow-up email sequence');
});

test('Other takes a Domain and a Group; the name preview is kebab case', async ({ page }) => {
  await page.goto('/skills/new');
  await page.getByTestId('builder-description').fill('Summarise every customer call into notes with next steps.');
  await page.getByTestId('builder-propose').click();
  await page.getByTestId('builder-placement-other').click();
  await page.getByTestId('builder-domain').fill('Customers');
  await page.getByTestId('builder-group').fill('Calls');
  await page.getByTestId('builder-name').fill('Call Notes Café');
  await expect(page.getByTestId('builder-slug')).toContainText('Slug: call-notes-cafe');
  await expect(page.getByTestId('builder-slug')).toContainText('Customers / Calls / call-notes-cafe');
  await page.getByTestId('builder-create-button').click();
  await expect(page).toHaveURL(/\/skills\/call-notes-cafe$/);
});

test.describe('an empty catalogue', () => {
  test.use({ apiOptions: withSkills({}) });
  test('propose returns General / Uncategorised only', async ({ page }) => {
    await page.goto('/skills/new');
    await page.getByTestId('builder-description').fill('Turn a podcast transcript into show notes.');
    await page.getByTestId('builder-propose').click();
    await expect(page.getByTestId('builder-placements').getByRole('radio')).toHaveCount(2); // General / Uncategorised and Other
    await expect(page.getByTestId('builder-placements')).toContainText('General / Uncategorised');
    await expect(page.getByTestId('builder-general')).toBeVisible();
  });
});
