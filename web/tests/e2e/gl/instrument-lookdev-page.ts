import { expect, type Page } from '@playwright/test';
import type { LookdevApi } from '../../../src/instrument/proto/lookdev';

/**
 * The Instrument look-dev page (/__instrument-lookdev, test builds only,
 * B-02): open it in a mode and wait until its fixtures are in and the first
 * frame is drawn. perf-gl serves the Instrument fixtures beside the build.
 */
export async function openLookdev(page: Page, query: string): Promise<void> {
  await page.goto(`/__instrument-lookdev?${query}`);
  await page.waitForFunction(() => window.__instrumentLookdev?.ready || window.__instrumentLookdev?.error, null, { timeout: 60_000 });
  const err = await page.evaluate(() => window.__instrumentLookdev?.error ?? null);
  expect(err, 'look-dev page error').toBeNull();
}

export const lookdev = (page: Page) => ({
  stats: () => page.evaluate(() => window.__instrumentLookdev!.stats()),
  reset: () => page.evaluate(() => window.__instrumentLookdev!.reset()),
  frames: () => page.evaluate(() => window.__instrumentLookdev!.frames),
  render: (id: string, t: number) => page.evaluate(([i, tt]) => window.__instrumentLookdev!.render(i, tt), [id, t] as const),
});

export type { LookdevApi };
