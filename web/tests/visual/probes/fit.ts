/**
 * The fit probe (W03-17), node side. Shared with W02's `min-size.spec.ts`,
 * which imports `MIN_SIZES` and `fitFindings` (the page must have the probe
 * agent installed: `installFitAgent(page)` does that for a page that wasn't
 * opened through the harness).
 *
 * Fails on any of: the document scrolling sideways; an element past the right
 * edge by more than 1 px outside a scroll container; two widgets overlapping
 * by more than 1 px (neither containing the other, neither in a popup);
 * content past its widget by more than 1 px; a top-bar child outside the bar;
 * the dock over the sidebar; a sidebar nav item that can't be scrolled into
 * view.
 */
import type { Page } from '@playwright/test';
import { AGENT_CONFIG, installAgent, type FitFinding } from './agent';

/**
 * W02's minimum window (1024 x 700) at zoom 1, 1.1, 1.25 and 1.5, as CSS px
 * (W03 §4): a window W wide at zoom z lays out at W / z.
 */
export const MIN_SIZES = [
  { width: 1024, height: 700, zoom: 1 },
  { width: 931, height: 636, zoom: 1.1 },
  { width: 819, height: 560, zoom: 1.25 },
  { width: 683, height: 467, zoom: 1.5 },
] as const;

export const sizeName = (s: { width: number; height: number }) => `(fit ${s.width}x${s.height})`;

/** Install the probe agent on a page opened outside the harness (before its first navigation). */
export async function installFitAgent(page: Page): Promise<void> {
  await page.addInitScript(installAgent, AGENT_CONFIG);
}

/** Every fit failure on the page as it is now. */
export async function fitFindings(page: Page): Promise<FitFinding[]> {
  return page.evaluate(() => window.__vis.fit());
}
