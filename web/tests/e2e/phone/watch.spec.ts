import { expect, test } from '../fixtures';
import { recordStudio, studioLibrary } from '../studio-helpers';
import { forModes, openPhone } from './modes';

// W14-11: Watch on a phone. Top to bottom: the video (sticky, 16:9) with its
// scrubber and note dots, the note input pinned directly under it at the
// playhead time, the notes scrolling beneath; Approve and Send revisions in
// a bottom action row.

forModes(() => {
  test.use({ apiOptions: studioLibrary() });

  test('input pinned under the video while notes scroll', async ({ page }) => {
    await openPhone(page, '/studio/videos/e-austin');
    const player = page.locator('[data-region="studio.watch.player"]');
    const input = page.getByTestId('note-input');
    await expect(input).toBeVisible();
    const video = player.locator('[data-slot="video-frame"]').first();
    const vb = (await video.boundingBox())!;
    expect(vb.width / vb.height).toBeGreaterThan(1.6);
    const gap = async () => (await input.boundingBox())!.y - ((await video.boundingBox())!.y + (await video.boundingBox())!.height);
    const g0 = await gap();
    expect(g0).toBeGreaterThanOrEqual(0);
    // Directly under the player's controls: one row, or two where the kit player is under 360 px and gives the
    // seek bar its own line (L-W03-7, kit v1.1.0)
    const controls = (await player.locator('[data-slot="video-controls"]').first().boundingBox())!;
    expect((await input.boundingBox())!.y - (controls.y + controls.height)).toBeLessThan(40);
    // The title row scrolls away; then the video holds under the top bar while the notes keep scrolling.
    const bar = (await page.getByTestId('phone-title').boundingBox())!;
    await page.evaluate((y) => window.scrollBy(0, y), 400);
    await page.waitForTimeout(300);
    const stuck = (await video.boundingBox())!.y;
    expect(stuck).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(stuck).toBeLessThan(bar.y + bar.height + 40);
    const notesBefore = (await page.getByTestId('watch-notes').boundingBox())!.y;
    const y0 = await page.evaluate(() => window.scrollY);
    await page.evaluate((y) => window.scrollBy(0, y), 300);
    await page.waitForTimeout(300);
    expect(Math.abs((await video.boundingBox())!.y - stuck)).toBeLessThan(2);
    expect(Math.abs((await gap()) - g0)).toBeLessThan(2);
    // Where the page could still scroll (a tall phone may already show the end), the notes moved under the video.
    if ((await page.evaluate(() => window.scrollY)) > y0) expect((await page.getByTestId('watch-notes').boundingBox())!.y).toBeLessThan(notesBefore);
    await expect(page.getByTestId('watch-notes')).toBeVisible();
  });

  test('note takes the playhead time', async ({ page }) => {
    const calls = recordStudio(page);
    await openPhone(page, '/studio/videos/e-austin?t=12000');
    const input = page.getByTestId('note-input');
    // The input names the playhead it will save at ("Note at 0:12"); the fixture's media may settle the player elsewhere.
    await expect(input).toHaveAttribute('aria-label', /^Note at \d+:\d{2}$/);
    await input.fill('Tighten this cut');
    await page.waitForTimeout(300);
    const label = (await input.getAttribute('aria-label'))!;
    const [m, sec] = label.replace('Note at ', '').split(':').map(Number) as [number, number];
    await input.press('Enter');
    await expect
      .poll(() => (calls.find((c) => c.method === 'POST' && (c.body as { tool?: string } | null)?.tool === 'studio_add_note')?.body as { args?: { at_ms?: number } } | undefined)?.args)
      .toMatchObject({ edit: 'e-austin', body: 'Tighten this cut' });
    const at = (calls.find((c) => (c.body as { tool?: string } | null)?.tool === 'studio_add_note')!.body as { args: { at_ms: number } }).args.at_ms;
    expect(Math.floor(at / 1000)).toBe(m * 60 + sec);
  });

  test('approve and send revisions reachable', async ({ page }) => {
    await openPhone(page, '/studio/videos/e-austin');
    const bar = page.getByTestId('request-bar');
    await expect(bar).toBeVisible();
    const vh = page.viewportSize()!.height;
    for (const id of ['request-revision', 'watch-approve']) {
      const b = (await bar.getByTestId(id).boundingBox())!;
      expect(b.y + b.height, id).toBeLessThanOrEqual(vh);
      expect(b.y, id).toBeGreaterThan(vh / 2);
      expect(b.height, id).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate((y) => window.scrollBy(0, y), 700);
    await expect(bar.getByTestId('watch-approve')).toBeInViewport();
  });
});
