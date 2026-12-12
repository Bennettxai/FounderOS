import { expect, type Page } from '@playwright/test';
import { CANVAS_FIXTURE_ORIGIN } from '../../../../playwright.config.ts';
import type { LiveBudgets } from '../../../../src/canvas/lod/budgets.ts';

/**
 * The engine as the perf specs see it (C-33 to C-35): the app's own test
 * build at /__canvas-engine (web/src/canvas/testing/bench.tsx), the P0
 * fixtures on the real engine with bench renderers carrying the same live
 * load as the prototype. Levels are the engine's: budgets.json, or the
 * `budgets` a sweep point passes.
 */
/** Live counts a point names (for the records; on the engine the LOD decides what is live). */
export type Live = { iframes: number; iframesWarm?: number; webgl: number; webglWarm?: number; videos: number; videosWarm?: number; streams: number };
export type Fixture = 'scenario-a' | 'scenario-b' | 'scenario-sweep';

export type BenchState = {
  ready: boolean;
  error: string | null;
  ids: { drag: string; resize: string };
  levels: Record<string, Record<string, number>>;
  stats: { iframeLoads: number; termBytes: number; termWrites: number; streamFrames: number; videosPlaying: number; glContextLost: number };
  iframeUrls: string[];
};

type W = { __canvasEngineBench: BenchState & { reset(): number; camera(): { x: number; y: number; z: number } } };

export function engineUrl(fixture: Fixture, budgets?: LiveBudgets): string {
  const q = new URLSearchParams({ fixture, origin: CANVAS_FIXTURE_ORIGIN });
  if (budgets) q.set('budgets', JSON.stringify(budgets));
  return `/__canvas-engine?${q}`;
}

/** Open the engine page and wait until its levels settled and every live window is live. */
export async function openEngine(page: Page, fixture: Fixture, budgets?: LiveBudgets): Promise<BenchState> {
  await page.goto(engineUrl(fixture, budgets));
  await page.waitForFunction(
    () => {
      const b = (window as unknown as Partial<W>).__canvasEngineBench;
      return !!b && (b.ready || !!b.error);
    },
    null,
    { timeout: 60_000 },
  );
  const state = await engineBench(page);
  expect(state.error, 'engine bench error').toBeNull();
  return state;
}

export const engineBench = (page: Page) =>
  page.evaluate(() => {
    const b = (window as unknown as W).__canvasEngineBench;
    return JSON.parse(JSON.stringify({ ready: b.ready, error: b.error, ids: b.ids, levels: b.levels, stats: b.stats, iframeUrls: b.iframeUrls })) as BenchState;
  });

export const engineReset = (page: Page) => page.evaluate(() => (window as unknown as W).__canvasEngineBench.reset());
export const engineCamera = (page: Page) => page.evaluate(() => (window as unknown as W).__canvasEngineBench.camera());

/** Live counts per cost on the engine right now (hot and warm), for the records. */
export const engineLevels = (page: Page) =>
  page.evaluate(() => {
    const e = (window as unknown as { __canvasEngineBench: { engine: { windows(): { id: string }[]; getLevel(id: string): string; costOf(w: unknown): string } } }).__canvasEngineBench.engine;
    const out: Record<string, Record<string, number>> = {};
    for (const w of e.windows()) {
      const row = (out[e.costOf(w)] ??= { hot: 0, warm: 0, cold: 0, frozen: 0 });
      row[e.getLevel(w.id)] = (row[e.getLevel(w.id)] ?? 0) + 1;
    }
    return out;
  });
