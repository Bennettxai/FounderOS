import { expect as base, test } from './fixtures';
import { asMember, recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U04, Queue and workers on the render-queue block: reorder, cancel a
 * running job (fake worker `cancel`), move a waiting job, answer the run's
 * question, an offline Mac (`offline_mid_job`: its job is back in Up next
 * after the 120 s stale window), and Register a Mac through M06's
 * registration (role studio_worker) then the Studio profile.
 */
test.describe('on the fixture library', () => {
  test.use({ apiOptions: studioLibrary() });

  test('running, up next, waiting, failed, workers and the spend card', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/queue');
    const q = page.getByTestId('queue');
    await expect(q.getByRole('region', { name: 'Now running' })).toContainText('Office tour');
    await expect(q.getByRole('region', { name: 'Up next' }).locator('li')).toHaveCount(2);
    await expect(q.getByTestId('waiting-reason')).toHaveText('Waiting for a Mac that can grade (none online)');
    await expect(q.getByTestId('failed-today')).toContainText('ffmpeg exited 1: no space left on device');
    await expect(q.getByTestId('spend-rate').locator('[aria-label^="Dollars an hour"]')).toHaveCount(1);

    // Reorder: move the first job down.
    await q.getByRole('button', { name: 'Move Lisbon trams down' }).click();
    await expect.poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/queue' && c.method === 'PATCH')?.body).toEqual({ order: ['j-next-2', 'j-next-1'] });

    // Move the waiting grade job to the Mac.
    await q.getByRole('combobox', { name: 'Move Office tour grade to' }).click();
    await page.getByRole('option', { name: 'the mini' }).click();
    await expect.poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/jobs/j-wait' && c.method === 'PATCH')?.body).toEqual({ worker_id: 'w-mac' });

    // The run's question, then cancel the running job (stating the loss).
    await q.getByTestId('queue-question').getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.some((c) => c.path === '/api/v1/fos/studio/runs/r-office/answer')).toBe(true);
    await q.getByRole('region', { name: 'Now running' }).getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('You lose the work so far on Office tour');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel render' }).click();
    await expect(q.getByRole('region', { name: 'Now running' })).not.toContainText('Office tour');
  });

  test('pausing the queue shows the banner; Resume clears it', async ({ page }) => {
    await page.goto('/studio/queue');
    await page.getByTestId('queue-switch').click();
    await expect(page.getByTestId('queue-paused')).toContainText('Queue paused');
    await page.getByTestId('queue-paused').getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByTestId('queue-paused')).toHaveCount(0);
  });

  test('Register a Mac: M06 makes the machine and its token, then Studio adds the profile', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/queue');
    await page.getByTestId('register-mac').click();
    const d = page.getByTestId('register-mac-dialog');
    await d.getByRole('textbox', { name: 'Name' }).fill('Edit bay');
    await d.getByTestId('register-make').click();
    await expect(d).toContainText("You won't see this again.");
    await d.getByTestId('can-grade').click();
    await d.getByTestId('register-profile').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'joined Studio' })).toBeVisible();
    expect(calls.find((c) => c.path === '/api/v1/fos/compute/machines')?.body).toMatchObject({ name: 'Edit bay', platform: 'macos', role: 'studio_worker' });
    expect(calls.find((c) => c.path === '/api/v1/fos/studio/workers' && c.method === 'POST')?.body).toMatchObject({ can_grade: true });
  });
});

test.describe('with the Mac offline mid-job', () => {
  test.use({ apiOptions: studioLibrary({ offlineMac: true }) });
  test('the Mac reads Offline with its age and its job is back in Up next', async ({ page }) => {
    await page.goto('/studio/queue');
    // The kit DeviceTile: name, then the state line; offline draws no glow.
    const mac = page.locator('[data-testid="worker-tile"][data-worker="w-mac"]');
    await expect(mac).toHaveText(/, Offline \d+ min$/);
    await expect(mac).toHaveAttribute('data-tone', 'offline');
    await expect(page.getByRole('region', { name: 'Up next' })).toContainText('Austin teaser (back in line)');
  });
});

test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });
  test('the queue is read only', async ({ page }) => {
    await page.goto('/studio/queue');
    await expect(page.getByTestId('queue')).toContainText('Office tour');
    await expect(page.getByTestId('queue-switch')).toHaveCount(0);
    await expect(page.getByTestId('register-mac')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Move .* down$/ })).toHaveCount(0);
  });
});

/** W09-19 to W09-26: Queue and computers as GladOS's. */
test.describe('GladOS layout', () => {
  test.use({ apiOptions: studioLibrary() });

  test('summary numbers, spend, not configured inside the card', async ({ page }) => {
    await page.goto('/studio/queue');
    const sum = page.getByTestId('queue-header');
    // One running at 50%, two up next and one waiting on a machine: 4 in the queue, 12.5% done.
    await expect(sum.getByTestId('queue-pct')).toHaveText(/^\d+(\.\d)?% of the queue done$/);
    for (const n of ['In queue', 'Running', 'Waiting']) await expect(sum.getByTestId('queue-numbers').locator(`[aria-label^="${n}: "]`)).toHaveCount(1);
    await expect(sum.getByTestId('queue-eta')).toContainText('Not reported');
    await expect(page.getByTestId('machine-online')).toBeVisible();
    const a = await sum.boundingBox();
    const b = await page.getByTestId('spend-card').boundingBox();
    expect(Math.abs(a!.height - 144)).toBeLessThanOrEqual(8);
    expect(Math.abs(a!.width / b!.width - 2)).toBeLessThanOrEqual(0.15);
  });

  test('glow only when online, add-a-machine tile when none', async ({ page }) => {
    await page.goto('/studio/queue');
    const tiles = page.getByTestId('worker-tile');
    await expect(tiles).toHaveCount(2);
    for (const t of await tiles.all()) {
      const box = await t.boundingBox();
      expect(Math.abs(box!.width - 221)).toBeLessThanOrEqual(4);
      expect(Math.abs(box!.height - 60)).toBeLessThanOrEqual(4);
    }
    // The kit DeviceTile glows only for the online and busy tones.
    await expect(page.locator('[data-testid="worker-tile"][data-worker="w-mac"]')).toHaveAttribute('data-tone', 'online');
    await expect(page.locator('[data-testid="worker-tile"][data-slot="device-tile"]')).toHaveCount(2);
    // The machines come right after the summary.
    const m = await page.getByTestId('queue-machines').boundingBox();
    const run = await page.getByTestId('queue-running').boundingBox();
    expect(m!.y).toBeLessThan(run!.y);
  });

  test('machine window keeps every 2.0 control, and pick a device', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/queue');
    await page.locator('[data-testid="worker-tile"][data-worker="w-cloud"]').click();
    const w = page.getByTestId('machine-window');
    expect(Math.abs((await w.boundingBox())!.width - 480)).toBeLessThanOrEqual(4);
    await expect(w.getByTestId('fake-worker')).toHaveText('Fake worker');
    await expect(w.getByTestId('machine-facts')).toContainText('Status');
    await expect(w.getByTestId('version-line')).toBeVisible();
    await expect(w.getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(w.getByRole('combobox', { name: 'Resize Studio worker 2' })).toBeVisible();
    await expect(w.getByText('Machine page', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="worker-tile"][data-worker="w-mac"]').click();
    await page.getByTestId('pick-device').click();
    await page.getByRole('option', { name: 'Mac mini' }).click();
    await expect.poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/workers/w-mac' && c.method === 'PATCH')?.body).toEqual({ device: 'mac_mini' });
  });

  test('filmstrip fills with progress, question in the card', async ({ page }) => {
    // The kit RenderQueue hero (L-W09-4): the phase line over one step bar per phase, the 48 px filmstrip in
    // colour up to the rendered frame (7 segments at 50%: three full, the fourth part way), the question in the card.
    await page.goto('/studio/queue');
    const running = page.getByRole('region', { name: 'Now running' });
    const hero = running.locator('[data-slot="render-hero"]').filter({ hasText: 'Office tour' });
    await expect(hero).toContainText('Rendering · 1,200 / 2,400 frames');
    await expect(hero).toContainText('Step 3 of 5');
    await expect(hero.locator('[data-slot="render-steps"] > span')).toHaveCount(5);
    const strip = hero.locator('[data-slot="render-filmstrip"]');
    expect(Math.abs((await strip.boundingBox())!.height - 48)).toBeLessThanOrEqual(2);
    await expect(strip.locator('img')).toHaveCount(7);
    expect(await strip.locator('img').evaluateAll((els) => els.filter((e) => !e.className.includes('grayscale')).length)).toBe(3);
    await expect(hero.locator('[data-slot="render-question"]').getByTestId('queue-question')).toContainText('Use the second take of the intro?');
  });

  test('review rows open Watch', async ({ page }) => {
    await page.goto('/studio/queue');
    const r = page.getByTestId('queue-review');
    await expect(r).toContainText('Waiting for your review (2) · 1 new');
    await r.getByTestId('review-row').filter({ hasText: 'Austin reel' }).click();
    await expect(page).toHaveURL(/\/studio\/videos\/e-austin$/);
  });

  test('reorder, cancel, waiting reasons, move to, held', async ({ page }) => {
    await page.goto('/studio/queue');
    await expect(page.getByRole('region', { name: 'Up next' })).toContainText('Lisbon trams');
    // Each row reads "kind · origin · ask" (the kit RenderQueue's Up next line).
    await expect(page.getByRole('region', { name: 'Up next' }).locator('li').filter({ hasText: 'Lisbon trams' })).toContainText(/ · by hand/);
    await expect(page.getByTestId('waiting-reason')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Move Office tour grade to' })).toBeVisible();
    // Order: summary, machines, running, waiting, review, failed.
    const ys = await Promise.all(['queue-summary', 'queue-machines', 'queue-running', 'queue-waiting', 'queue-review', 'failed-today'].map(async (id) => (await page.getByTestId(id).boundingBox())!.y));
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });
});

test.describe('with nothing set up', () => {
  test.use({ apiOptions: studioLibrary({ deps: { miosa: 'not_set_up' } }) });
  test('MIOSA not configured shows inside the spend card', async ({ page }) => {
    await page.goto('/studio/queue');
    await expect(page.getByTestId('spend-card').getByTestId('spend-not-configured')).toContainText('Not configured');
  });
});
