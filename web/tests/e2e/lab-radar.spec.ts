import { expect, test } from './fixtures';
import { LAB_API, LAB_IDS, LAB_NO_APIFY, labOptions } from './lab-helpers';

/**
 * M03-U03, Radar (§3.5) on the fork's `full` fixture world: every region
 * (filters, launch timeline, ping density, Watching, topic tide, rising
 * topics, lead-time ledger, sources) and the honesty of each source that
 * isn't set up: Not set up, no figure, and a Set up link to where it is
 * set (the service's env for Wikipedia and RSSHub, the Lab's own Sources
 * for the X watch list, the Apify key for the priced sources).
 */
test.describe('full world', () => {
  test.use({ apiOptions: labOptions() });

  test('filters change the lanes and reach the API; a lane opens ?event=', async ({ page, api }) => {
    await page.goto('/lab/radar');
    const radar = page.getByTestId('lab-radar');
    const lanes = page.getByTestId('lane');
    await expect(lanes).toHaveCount(3);
    await expect(lanes.nth(0)).toHaveAttribute('data-state', 'open');
    await expect(lanes.nth(1)).toHaveAttribute('data-state', 'closing');
    await expect(lanes.nth(2)).toHaveAttribute('data-state', 'closed');
    await radar.getByText('Spike', { exact: true }).click();
    await expect(page).toHaveURL(/\/lab\/radar\?class=spike$/);
    await expect(lanes).toHaveCount(2);
    await expect.poll(() => api.calls.some((c) => c.url.pathname === `${LAB_API}/pages/radar` && c.url.searchParams.get('class') === 'spike')).toBe(true);
    await page.goto('/lab/radar');
    await radar.getByText('Open', { exact: true }).click();
    await expect(page).toHaveURL(/\/lab\/radar\?state=open$/);
    await expect(lanes).toHaveCount(1);
    await expect(lanes.first()).toHaveAttribute('data-state', 'open');
    await lanes.first().getByTestId('lane-link').click();
    await expect(page).toHaveURL(new RegExp(`event=${LAB_IDS.event1}`));
    await expect(page.getByTestId('sheet-event')).toBeVisible();
  });

  test('ping density, Watching, the topic tide and rising topics', async ({ page }) => {
    await page.goto('/lab/radar');
    const density = page.getByTestId('ping-density');
    await expect(density).toBeVisible();
    for (const s of ['HN', 'Vendor', 'X', 'GitHub', 'Hugging Face']) await expect(density.getByText(s, { exact: true }).first()).toBeAttached();
    const watching = page.getByTestId('watching');
    await expect(watching).toHaveText('Watching 1');
    await watching.click();
    await expect(page.getByRole('dialog').getByText('tinyagent', { exact: true })).toBeVisible();
    await expect(page.getByText('Seen on GitHub only', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const tide = page.getByTestId('topic-tide');
    await expect(tide.locator('svg').first()).toBeVisible();
    await expect(tide).not.toContainText('Not enough analysed posts');
    const rising = page.getByTestId('rising');
    await expect(rising.locator('[data-slot="item"]')).toHaveCount(7);
    await expect(rising.getByTestId('rising-trend').first()).toHaveText(/^(rising|peaking|declining)$/);
    await expect(rising).toContainText('a week');
  });

  test('the lead-time ledger is collapsed, and says not enough yet under 5 events', async ({ page }) => {
    await page.goto('/lab/radar');
    const rows = page.getByTestId('lead-row');
    await expect(rows).toHaveCount(0);
    await page.getByTestId('lead-time-trigger').click();
    await expect(rows).toHaveCount(8);
    await expect(rows.first()).toContainText('adopted');
    await expect(rows.first()).toContainText('not enough yet');
  });

  test('sources: the free ones are live; each one not set up says so, shows no figure, and links to where it is set', async ({ page }) => {
    await page.goto('/lab/radar');
    const src = (id: string) => page.locator(`[data-testid="radar-source"][data-source="${id}"]`);
    for (const id of ['hn', 'hf', 'github', 'vendor', 'tiktok_cc', 'producthunt']) await expect(src(id)).toHaveAttribute('data-state', 'live');
    await expect(src('hn')).toContainText('read an hour ago');
    await expect(src('tiktok_cc')).toContainText('Priced on apify.radar_tiktok');
    for (const id of ['wikipedia', 'vendor_rsshub']) {
      await expect(src(id)).toHaveAttribute('data-state', 'not_set_up');
      await expect(src(id).getByText('Not set up', { exact: true })).toBeVisible();
      await expect(src(id).locator('a[href$="#contentlab"]')).toBeVisible();
    }
    await expect(src('wikipedia')).toContainText('LAB_CONTACT_URL');
    await expect(src('vendor_rsshub')).toContainText('RSSHUB_URL');
    await expect(src('x')).toHaveAttribute('data-state', 'not_set_up');
    await src('x').getByTestId('source-setup-sources').click();
    await expect(page).toHaveURL(/setup=sources/);
    await expect(page.getByTestId('sheet-setup')).toBeVisible();
    for (const el of await page.locator('[data-testid="radar-source"][data-depends]').all()) {
      expect((await el.innerText()).replace(/apify\.radar_\w+/g, ''), 'a figure on a source that is not set up').not.toMatch(/\d/);
    }
  });
});

test.describe('no Apify key', () => {
  test.use({ apiOptions: labOptions({}, LAB_NO_APIFY) });
  test('the Radar keeps every region; each says Not configured with a Set up link to the Apify key, and the frame names it once', async ({ page }) => {
    await page.goto('/lab/radar');
    const banner = page.getByTestId('lab-not-configured');
    await expect(banner).toContainText('Content Lab needs an Apify key');
    await expect(banner.locator('a[href$="#apify"]')).toBeVisible();
    await expect(page.getByTestId('lab-radar')).toBeVisible();
    for (const id of ['open-windows', 'launch-timeline', 'ping-density', 'watching-card', 'topic-tide', 'rising', 'lead-time', 'radar-sources']) {
      const region = page.getByTestId(id);
      await expect(region.getByTestId('lab-section-nc')).toBeVisible();
      await expect(region.locator('a[href$="#apify"]')).toBeVisible();
      for (const el of await region.locator('[data-depends]').all()) expect((await el.innerText()).trim(), `${id} shows a figure`).not.toMatch(/\d/);
    }
  });
});
