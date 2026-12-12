import type { Page } from '@playwright/test';

/** The viewport from 1400 to `min` and back at 20 px a frame (research 05's resize pass). */
export async function resizePassTo(page: Page, min: number, onStep?: () => Promise<void>): Promise<number> {
  const vp = page.viewportSize() ?? { width: 1400, height: 900 };
  const widths: number[] = [];
  for (let w = vp.width - 20; w > min; w -= 20) widths.push(w);
  widths.push(min);
  for (let w = min + 20; w < vp.width; w += 20) widths.push(w);
  widths.push(vp.width);
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: vp.height });
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await onStep?.();
  }
  return widths.length;
}
