/** Shared by W11's Funnel layout specs: the Overview grid's region boxes, once it has loaded. */
import type { Page } from '@playwright/test';
import { boxes, type Box } from './studio-sizes.ts';

const SEL = {
  tabs: '[data-layout="funnel.tabs"]',
  title: '[data-layout="funnel.title"]',
  touches: '[data-layout="funnel.touches"]',
  leads: '[data-layout="funnel.leads"]',
  newLeads: '[data-layout="funnel.new-leads"]',
  converted: '[data-layout="funnel.converted"]',
  revenue: '[data-layout="funnel.revenue"]',
  pipeline: '[data-layout="funnel.pipeline"]',
  insight: '[data-layout="funnel.insight"]',
  links: '[data-layout="funnel.links"]',
  channels: '[data-layout="funnel.channels"]',
  sources: '[data-layout="funnel.sources"]',
};

export async function funnelBoxes(page: Page) {
  await page.locator(SEL.pipeline).waitFor();
  await page.locator('[data-testid="funnel-overview"]:not([data-state="loading"])').waitFor();
  return boxes(page, SEL) as Promise<Record<keyof typeof SEL, Box>>;
}

