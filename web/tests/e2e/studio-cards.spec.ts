import { expect as base, test } from './fixtures';
import { recordStudio, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C06, P1 cards through M05's registerToolRenderer (M02-T04, the card
 * contract, is the vitest `cards/contract.test.tsx`): "what files does this
 * have" lists every version, its poster and the raw clips; "night shots of me
 * in Austin, wide" returns shots whose facets match, each playing from its
 * time in; an ambiguous write-shaped ask returns a pick card and no approval.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

/** One frame of the fixture footage (24 fps). */
const FRAME_S = 1 / 24;
const seconds = (clock: string) => {
  const [m, s] = clock.trim().split(':').map(Number);
  return m! * 60 + s!;
};

test('"what files does this have" lists every version, its poster and every raw clip', async ({ page }) => {
  await page.goto('/studio?about=edit:e-austin');
  await expect(page.getByTestId('landing-subject')).toContainText('Austin reel');
  await startChat(page, 'what files does this have');
  const rows = page.getByTestId('files-card').getByTestId('file-row');
  // Austin reel: v1 to v3, each with its poster, and the four clips of Austin Nov 19.
  await expect(rows).toHaveCount(10);
  const names = (await rows.locator('td:first-child').allInnerTexts()).map((t) => t.split('\n')[0]!.trim());
  expect(names).toEqual(['v1.mp4', 'v1 poster', 'v2.mp4', 'v2 poster', 'v3.mp4', 'v3 poster', 'C000.MP4', 'C001.MP4', 'C002.MP4', 'C003.MP4']);
  for (const n of [1, 2, 3]) await expect(page.getByRole('button', { name: `Download v${n} poster` })).toHaveAttribute('href', /poster\.png$/);
});

test('"night shots of me in Austin, wide" returns shots whose facets match, each playing from its time in', async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'night shots of me in Austin, wide');
  const tiles = page.getByTestId('shots-card').getByTestId('shot-tile');
  // The fixture has four night, wide shots in Austin Nov 19.
  await expect(tiles).toHaveCount(4);
  for (const tile of await tiles.all()) {
    await expect(tile).toHaveAttribute('data-time-of-day', 'night');
    await expect(tile.locator('[data-slot="badge"]', { hasText: /^wide$/ })).toHaveCount(1);
    const times = tile.getByTestId('shot-times');
    await expect(times).toContainText('Austin Nov 19');
    const [tin, tout] = (await times.innerText()).split(' · ')[0]!.split(' to ').map(seconds);
    await tile.getByTestId('shot-play').click();
    const video = tile.locator('video');
    // Playback starts at the shot's time in and stays inside it.
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.played.length)).toBeGreaterThan(0);
    const [start, end] = await video.evaluate((v: HTMLVideoElement) => [v.played.start(0), v.played.end(v.played.length - 1)]);
    expect(Math.abs(start! - tin!)).toBeLessThanOrEqual(FRAME_S);
    expect(end!).toBeLessThanOrEqual(tout! + 0.5);
    expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
  }
});

test('an ambiguous write-shaped ask returns a pick card and no approval; Pick posts it as the user', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'approve the Austin one');
  const pick = page.getByTestId('pick-card');
  await expect(pick).toBeVisible();
  await expect(pick.getByRole('radio')).toHaveCount(2);
  await expect(page.getByTestId('approval-card')).toHaveCount(0);
  await expect(page.locator('[data-testid="tool-row"][data-status="pending_approval"]')).toHaveCount(0);
  expect(calls.some((c) => c.path.startsWith('/api/v1/fos/approvals/'))).toBe(false);
  await pick.getByRole('radio', { name: 'Austin teaser' }).click();
  await pick.getByRole('button', { name: 'Pick one' }).click();
  // The pick is the user's message, its ref a chip.
  const picked = page.locator('[data-role="user"]').last();
  await expect(picked).toContainText('Picked Austin teaser');
  await expect(picked.getByTestId('ref-chip')).toHaveAttribute('data-ref', 'edit:e-austin-teaser');
});

