import { expect, test } from './fixtures';
import { withSkills } from './mocks/skills';
import { openTree } from './skills-data';
import { dateLabel } from '../../src/modules/skills/tree/replay';

/**
 * W07-11 (Playwright half): "Watch it grow". Play runs to the end and hands
 * back to the live tree; scrubbing snaps; `?replay=1&t=` opens at that date.
 */
test.use({ apiOptions: withSkills({ fixture: 79 }, { connections: 'live' }), viewport: { width: 1440, height: 900 } });

test('Play runs to the end at 4x and returns to live', async ({ page }) => {
  await openTree(page);
  const bar = page.getByTestId('skills-replay');
  await expect(bar).toHaveAttribute('data-state', 'live');
  await page.getByTestId('skills-replay-play').click();
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await page.getByTestId('skills-replay-speed-4').click();
  // 81 timeline skills: 12.15 s at 1x, about 3 s at 4x (it began at 1x for a moment).
  await expect(bar).toHaveAttribute('data-state', 'live', { timeout: 15_000 });
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-leaves', '79');
});

test('scrubbing snaps to a date, paused', async ({ page }) => {
  await openTree(page);
  const bar = page.getByTestId('skills-replay');
  await page.getByTestId('skills-replay-play').click();
  await page.getByTestId('skills-replay-play').click();
  await expect(bar).toHaveAttribute('data-state', 'paused');
  const slider = page.getByTestId('skills-replay-scrubber').getByRole('slider');
  await slider.focus();
  await page.keyboard.press('Home');
  const first = await page.getByTestId('skills-replay-date').innerText();
  for (let i = 0; i < 20; i++) await page.keyboard.press('PageUp');
  await expect(page.getByTestId('skills-replay-date')).not.toHaveText(first);
  await expect(bar).toHaveAttribute('data-state', 'paused');
  await page.getByTestId('skills-replay-live').click();
  await expect(bar).toHaveAttribute('data-state', 'live');
});

test('?replay=1&t= opens paused at that date', async ({ page }) => {
  const t = '2026-02-01T00:00:00.000Z';
  await openTree(page, `/skills?replay=1&t=${t}`);
  await expect(page.getByTestId('skills-replay')).toHaveAttribute('data-state', 'paused');
  await expect(page.getByTestId('skills-replay-date')).toHaveText(dateLabel(Date.parse(t)));
});
