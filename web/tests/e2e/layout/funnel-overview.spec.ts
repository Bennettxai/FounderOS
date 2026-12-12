/**
 * W11-01 to W11-04: the Funnel Overview's GladOS grid inside FounderOS's
 * content box (research 01 §10). The generated funnel.spec.ts runs W16's
 * harness on the record; this checks what W11 states on top of it: the two
 * header rows in order, row 1 at 1 : 2 : 1 and 392 tall with the stacked
 * cards at 186, row 2 at 853 : 271 and 459 tall, row 3 half and half.
 */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { near, sideways } from './studio-sizes.ts';
import { funnelBoxes } from './funnel-sizes.ts';

const record = loadRecord('funnel');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('header rows and order, the 1 : 2 : 1 row, Pipeline beside the insight hero, Links and Channels', async ({ page }) => {
  await openState(page, record, 'ready');
  const b = await funnelBoxes(page);
  for (const [k, v] of Object.entries(b)) expect(v, k).not.toBeNull();
  // Header: the pill row above the title row, both full width, above the grid.
  expect(b.tabs.y + b.tabs.h).toBeLessThanOrEqual(b.title.y + 1);
  expect(b.title.y + b.title.h).toBeLessThanOrEqual(b.touches.y + 1);
  expect(near(b.tabs.w, b.title.w, 2)).toBe(true);
  // Row 1: 1 : 2 : 1 within 0.05, 392 tall, the stacked cards 186 each.
  expect(near(b.touches.y, b.leads.y, 2) && near(b.leads.y, b.revenue.y, 2)).toBe(true);
  expect(near(b.leads.w / b.touches.w, 562 / 271, 0.05 * (562 / 271))).toBe(true);
  expect(near(b.revenue.w / b.touches.w, 1, 0.05)).toBe(true);
  for (const k of ['touches', 'leads', 'revenue'] as const) expect(near(b[k].h, 392, 8), `${k} ${b[k].h}`).toBe(true);
  for (const k of ['newLeads', 'converted'] as const) expect(near(b[k].h, 186, 6), `${k} ${b[k].h}`).toBe(true);
  expect(b.newLeads.y).toBeLessThan(b.converted.y);
  // Row 2: 853 : 271 within 0.05, 459 tall, under row 1.
  expect(near(b.pipeline.y, b.insight.y, 2)).toBe(true);
  expect(near(b.pipeline.w / b.insight.w, 853 / 271, 0.05 * (853 / 271))).toBe(true);
  for (const k of ['pipeline', 'insight'] as const) expect(near(b[k].h, 459, 8), `${k} ${b[k].h}`).toBe(true);
  expect(b.pipeline.y).toBeGreaterThan(b.touches.y + b.touches.h);
  // Row 3: half and half within 4 px, then the footer chips.
  expect(near(b.links.y, b.channels.y, 2)).toBe(true);
  expect(near(b.links.w, b.channels.w, 4)).toBe(true);
  expect(b.links.y).toBeGreaterThan(b.pipeline.y + b.pipeline.h);
  expect(b.sources.y).toBeGreaterThan(b.links.y + b.links.h);
  expect(await sideways(page)).toBe(false);
});
