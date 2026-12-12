/**
 * Shared helpers for W09's hand-written Studio layout specs: the generated
 * studio-*.spec.ts run W16's harness on the records; these say what the
 * records can't (W09 acceptance sizes, other widths, states with a dialog).
 */
import type { Page } from '@playwright/test';

export type Box = { x: number; y: number; w: number; h: number };

/** The box of the first element matching each selector (page coordinates), or null. */
export async function boxes<K extends string>(page: Page, sel: Record<K, string>): Promise<Record<K, Box | null>> {
  return page.evaluate((s) => {
    const out: Record<string, Box | null> = {};
    for (const [k, q] of Object.entries(s)) {
      const el = document.querySelector(q as string);
      const r = el?.getBoundingClientRect();
      out[k] = r && (r.width || r.height) ? { x: r.x, y: r.y + window.scrollY, w: r.width, h: r.height } : null;
    }
    return out;
  }, sel as Record<string, string>) as Promise<Record<K, Box | null>>;
}

export const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
export const sideways = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth > innerWidth);
