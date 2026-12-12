/**
 * W11-09: with no source keyed, every region of the ready Overview is
 * present at the same box within 4 px (master §3.3, D6): the not-set-up grid
 * is the ready grid.
 */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { funnelBoxes } from './funnel-sizes.ts';

const record = loadRecord('funnel');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('each region box equal to the ready run within 4 px', async ({ browser }) => {
  const measure = async (state: 'ready' | 'not_set_up') => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await openState(page, record, state);
    const b = await funnelBoxes(page);
    const st = await page.getByTestId('funnel-overview').getAttribute('data-state');
    await ctx.close();
    return { b, st };
  };
  const ready = await measure('ready');
  const nsu = await measure('not_set_up');
  expect(ready.st).toBe('ready');
  expect(nsu.st).toBe('not_configured');
  const off: string[] = [];
  for (const [k, r] of Object.entries(ready.b)) {
    const n = nsu.b[k as keyof typeof ready.b];
    if (!n) {
      off.push(`${k}: missing`);
      continue;
    }
    // The pill row differs in what sits at its right (Refresh and Connect a CRM), never in where it is.
    for (const d of ['x', 'y', 'w', 'h'] as const) if (Math.abs(r[d] - n[d]) > 4) off.push(`${k}.${d}: ready ${Math.round(r[d])}, not set up ${Math.round(n[d])}`);
  }
  expect(off).toEqual([]);
});
