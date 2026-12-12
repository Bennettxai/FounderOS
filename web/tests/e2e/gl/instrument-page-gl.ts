import type { Page } from '@playwright/test';
import { BRAIN_530 } from '../mocks/brain';
import { instrumentRoutes, type InstrumentMockOptions } from '../mocks/instrument';

/**
 * The Instrument on the real /brain page (B-64) in the perf-gl production
 * build with the test hooks: `?instrument=on` (test builds only, CR83's flag
 * otherwise comes from the server), the brain mocks and the Instrument's own
 * routes, and `window.__instrument` (stage/stage.tsx's test API).
 */
export type InstrumentApi = {
  ready: boolean;
  level(): 'dial' | 'department' | 'documents';
  slot(): number;
  rotation(): number;
  renderer(): '2d' | 'webgl2';
  transition(): string | null;
  stats(): { frames: number; blankFrames: number; cpu: number[]; drawCalls: number; instances: number; uniformWrites: number; uploads: number; sweepActive: boolean; pulses: number; overflow: number };
  resetStats(): void;
  setTime(t: number | null): void;
  draw(): boolean;
  layout(): {
    R: number;
    coreR: number;
    creatures: { id: string; x: number; y: number; r: number; slot: number }[];
    skills: { id: string; x: number; y: number; slot: number }[];
    sectors: { slot: number; bearing: number }[];
  } | null;
  toScreen(x: number, y: number): { x: number; y: number };
  enter(slot: number): void;
  core(): void;
  back(): void;
  lock(kind: 'creature' | 'skill', id: string): void;
  hover(id: string | null): void;
  card(skillId: string | null): void;
  zoom(f: number, wx?: number, wy?: number): void;
  feed(e: Record<string, unknown>): void;
  loseContext(): boolean;
  capture(): string | null;
};

declare global {
  interface Window {
    __instrument?: InstrumentApi;
  }
}

export async function openInstrument(page: Page, query = '', o: InstrumentMockOptions = {}): Promise<void> {
  await instrumentRoutes(page, { replayFrom: BRAIN_530, ...o });
  const q = new URLSearchParams(query.replace(/^\?/, ''));
  if (!q.has('instrument')) q.set('instrument', 'on');
  await page.goto(`/brain?${q}`);
  await page.waitForFunction(() => window.__instrument?.ready, null, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** Two animation frames, so a frozen-clock draw is on screen. */
export const settle = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** The ingest fixture's frames, shifted so they start at `t0` on the stage clock (only their order and gaps matter). */
export function ingestFrames(lines: string): Record<string, unknown>[] {
  return lines
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}
