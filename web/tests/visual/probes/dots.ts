/**
 * The Dots-ground check of W03-01: inside each card's empty area (the card's
 * box less 6 px of rim, less every piece of content grown by 4 px), the
 * luminance standard deviation. Frosted cards blur the dots away; once
 * L-W03-1 drops the frost, the kit's static layer must keep them hidden, so
 * the spread may not rise above today's baseline (baselines.json).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { PNG } from 'playwright-core/lib/utilsBundle';
import type { Rect } from './agent';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, '../baselines.json');

type Baselines = { about?: string; dots?: Record<string, { maxStd: number; meanStd: number; cards: number; perCard?: Record<string, number>; at: string }> };

export function readBaselines(): Baselines {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as Baselines;
  } catch {
    return {};
  }
}

export function writeBaselines(patch: Baselines) {
  const cur = readBaselines();
  const next: Baselines = {
    about: 'Measured before L-W03-1 lands (W03-01): the Dots ground luminance spread inside cards, with frost on. Rewrite only with FOS_VISUAL_WRITE_BASELINE=1 on a build where cards are still frosted.',
    ...cur,
    dots: { ...cur.dots, ...patch.dots },
  };
  writeFileSync(FILE, JSON.stringify(next, null, 2) + '\n');
}

export type CardSpread = { cards: { card: string; std: number; px: number }[]; maxStd: number; meanStd: number };

export async function cardSpread(page: Page): Promise<CardSpread> {
  const boxes = await page.evaluate(() => {
    const vis = window.__vis;
    const out: { card: string; box: Rect; holes: Rect[] }[] = [];
    for (const el of document.querySelectorAll('.glass-face')) {
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 40 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      if (el.closest('[role=dialog], [role=menu], [data-slot=sheet-content]')) continue;
      const holes: Rect[] = [];
      for (const d of el.querySelectorAll('*')) {
        const dr = d.getBoundingClientRect();
        if (dr.width < 1 || dr.height < 1) continue;
        const cs = getComputedStyle(d);
        const text = [...d.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
        const painted = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.borderTopWidth !== '0px' || cs.boxShadow !== 'none' || cs.backgroundImage !== 'none';
        if (text || painted || /^(svg|img|input|textarea|button|canvas|video)$/i.test(d.tagName)) holes.push({ x: dr.left - 4, y: dr.top - 4, width: dr.width + 8, height: dr.height + 8 });
      }
      out.push({ card: vis.desc(el), box: { x: r.left + 6, y: r.top + 6, width: r.width - 12, height: r.height - 12 }, holes });
    }
    return out;
  });
  const png = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const cards: CardSpread['cards'] = [];
  for (const c of boxes) {
    let n = 0;
    let sum = 0;
    let sq = 0;
    const x0 = Math.max(0, Math.floor(c.box.x));
    const y0 = Math.max(0, Math.floor(c.box.y));
    const x1 = Math.min(png.width, Math.ceil(c.box.x + c.box.width));
    const y1 = Math.min(png.height, Math.ceil(c.box.y + c.box.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (c.holes.some((h) => x >= h.x && x < h.x + h.width && y >= h.y && y < h.y + h.height)) continue;
        const i = (y * png.width + x) * 4;
        const l = 0.2126 * png.data[i]! + 0.7152 * png.data[i + 1]! + 0.0722 * png.data[i + 2]!;
        n++;
        sum += l;
        sq += l * l;
      }
    }
    if (n < 400) continue;
    const mean = sum / n;
    const std = Math.sqrt(Math.max(0, sq / n - mean * mean));
    cards.push({ card: c.card, std: Math.round(std * 100) / 100, px: n });
  }
  const maxStd = cards.length ? Math.max(...cards.map((c) => c.std)) : 0;
  const meanStd = cards.length ? Math.round((cards.reduce((s, c) => s + c.std, 0) / cards.length) * 100) / 100 : 0;
  return { cards, maxStd, meanStd };
}
