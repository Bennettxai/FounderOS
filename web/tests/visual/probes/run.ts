/**
 * Runs the pixel probe and the self-test share: classify a route's triggers
 * (from the DOM project's results when they exist, else by running them), and
 * one trigger under the slowed screencast (W03-14).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { enumerateTriggers } from '../crawl';
import { freshPage, moduleOf, open, runTrigger, type OpenOptions, type RunHooks, type TriggerRun } from '../harness';
import { readParts, RESULTS_DIR } from '../report';
import { probesFrameHere, type VisRoute } from '../routes';
import type { Rect } from './agent';
import { AVATAR, AVATAR_MARGIN_PX } from './exclusions';
import { flaggedPng, flickerScore, grow, idleMask, maskSelector, startScreencast, type Frame, type Score } from './pixels';

export type TriggerClass = { key: string; overlay: boolean; modal: boolean; shift: number; crossModule: boolean; pathAfter: string; popups: string[]; clicked: string | null };

/** A plant (W03-22): an init script before load and/or a style tag after it, injected by the test, never built into the app. */
export type Plant = { script?: string; style?: string };

export async function withPlant(page: Page, plant?: Plant): Promise<RunHooks> {
  if (plant?.script) await page.addInitScript({ content: plant.script });
  return plant?.style ? { afterLoad: async () => void (await page.addStyleTag({ content: plant.style })) } : {};
}

/** The DOM project's classification of each trigger on this route and mode, when it ran in this results folder. */
export function classesFromDomRun(route: VisRoute, mode: string): TriggerClass[] | null {
  const part = readParts().find((p) => p.project === 'visual-dom' && p.route === route.pattern && p.mode === mode && p.probes.includes('frost-change'));
  const classes = (part?.measures as { classes?: TriggerClass[] } | undefined)?.classes;
  return classes ?? null;
}

/** Classify by running every trigger once with the DOM probes (when no DOM run is at hand). */
export async function classifyTriggers(browser: Browser, page: Page, route: VisRoute, opts: OpenOptions, plant?: Plant): Promise<TriggerClass[]> {
  await open(page, route, opts);
  // CR30: the shared frame's triggers are classified (and scored) only on their module's representative route
  const triggers = (await enumerateTriggers(page)).filter((t) => !t.skip && probesFrameHere(route.pattern, t.landmark));
  const out: TriggerClass[] = [];
  for (const t of triggers) {
    const fresh = await freshPage(browser, route, opts);
    try {
      const r = await runTrigger(fresh.page, route, t, await withPlant(fresh.page, plant));
      if (!r.probes || !r.clicked) continue;
      const p = r.probes;
      out.push({ key: t.key, overlay: p.newPopups.length > 0, modal: p.modal, shift: p.shift, crossModule: moduleOf(p.pathAfter) !== moduleOf(p.pathBefore), pathAfter: p.pathAfter, popups: p.newPopups.map((x) => x.desc), clicked: r.clicked });
    } finally {
      await fresh.close();
    }
  }
  return out;
}

/** The triggers the pixel probe scores: non-modal overlays opened with no layout change (W03-14). */
export function pixelCandidates(classes: TriggerClass[]): TriggerClass[] {
  return classes.filter((c) => c.overlay && !c.modal && c.shift <= 0.001 && !c.crossModule);
}

export type PixelRun = { key: string; run: TriggerRun; score: Score; frames: Frame[]; exclude: Rect[] };

/** One trigger under the slowed screencast: idle mask, click, 1.4 s, score outside the popup, the trigger and avatars. */
export async function pixelRun(browser: Browser, route: VisRoute, opts: OpenOptions, key: string, plant?: Plant): Promise<PixelRun> {
  const fresh = await freshPage(browser, route, opts);
  try {
    const page = fresh.page;
    const hooks = await withPlant(page, plant);
    let mask: Uint8Array | null = null;
    let sc: Awaited<ReturnType<typeof startScreencast>> | null = null;
    let trigger: Rect | null = null;
    const run = await runTrigger(page, route, { key }, {
      ...hooks,
      before: async () => {
        // the idle mask is recorded on the armed, found page; then the screencast that scores the click
        mask = await idleMask(page, 1200, 0.25);
        const box = await page.locator('[data-vis-target]').boundingBox();
        trigger = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
        sc = await startScreencast(page, { rate: 0.25 });
      },
    });
    const frames = sc ? await (sc as { stop: () => Promise<Frame[]> }).stop() : [];
    const avatars = await maskSelector(page, AVATAR, AVATAR_MARGIN_PX);
    const exclude = [...(run.probes?.newPopups ?? []).map((p) => grow(p.rect, 56)), ...(trigger ? [grow(trigger, 8)] : []), ...avatars];
    const score = flickerScore(frames, { exclude, mask, keepMask: true });
    return { key, run, score, frames, exclude };
  } finally {
    await fresh.close();
  }
}

/** A failure's evidence: every 4th frame and the flagged-pixel mask (W03-25). */
export function saveEvidence(name: string, r: PixelRun) {
  const dir = path.join(RESULTS_DIR, 'evidence', name.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 120));
  mkdirSync(dir, { recursive: true });
  r.frames.forEach((f, i) => {
    if (i % 4) return;
    const png = new PNG({ width: f.width, height: f.height });
    for (let p = 0; p < f.width * f.height; p++) {
      png.data[p * 4] = png.data[p * 4 + 1] = png.data[p * 4 + 2] = f.lum[p]!;
      png.data[p * 4 + 3] = 255;
    }
    writeFileSync(path.join(dir, `frame-${String(i).padStart(3, '0')}.png`), PNG.sync.write(png));
  });
  const f0 = r.frames[0];
  if (r.score.flaggedMask && f0) writeFileSync(path.join(dir, 'flagged.png'), flaggedPng(r.score.flaggedMask, f0.width, f0.height));
}
