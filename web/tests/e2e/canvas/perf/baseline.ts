import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { RunResult } from './run.ts';

/**
 * C-33, C-34: the engine's scenario numbers from a valid run on this
 * machine (engine-baseline.json). Later runs fail on a regression over 10%:
 * fps more than 10% under it, or a p95 frame more than 10% over it.
 * FOS_CANVAS_WRITE_BASELINE=1 writes it from a valid, passing measurement.
 */
const FILE = new URL('./engine-baseline.json', import.meta.url);
export type Row = { fps: number; p95: number; renderers: number; rssMb: number; date: string; chrome: string; load: number[] };
type File = Record<string, Row>;

export const readBaseline = (): File => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as File) : {});

/** The worst run's numbers (lowest fps, highest p95) as a row. */
export function rowOf(runs: readonly RunResult[], chrome: string): Row {
  return {
    fps: Math.min(...runs.map((r) => r.frames.fps)),
    p95: Math.max(...runs.map((r) => r.frames.p95)),
    renderers: Math.max(...runs.map((r) => r.procs.renderers)),
    rssMb: Math.max(...runs.map((r) => r.procs.totalRssMb)),
    date: new Date().toISOString().slice(0, 10),
    chrome,
    load: runs.flatMap((r) => r.load),
  };
}

export function writeBaseline(key: string, row: Row): void {
  const all = readBaseline();
  all[key] = row;
  writeFileSync(FILE, JSON.stringify(all, null, 2) + '\n');
}

/** Why a row regressed against the baseline by more than 10%, or [] (no baseline yet is no regression). */
export function regressions(key: string, row: Row): string[] {
  const base = readBaseline()[key];
  if (!base) return [];
  const why: string[] = [];
  if (row.fps < base.fps * 0.9) why.push(`fps ${row.fps} is more than 10% under the baseline ${base.fps}`);
  if (row.p95 > base.p95 * 1.1) why.push(`p95 ${row.p95} ms is more than 10% over the baseline ${base.p95} ms`);
  return why;
}
