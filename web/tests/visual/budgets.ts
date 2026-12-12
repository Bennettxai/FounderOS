import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** budgets.json, typed (W03 §5.3, §5.4). */
type Budgets = {
  defaults: { frostedAtRest: number; checkerboardFrames: number; idleFrames: number };
  routes: Record<string, Partial<{ frostedAtRest: number; checkerboardFrames: number; idleFrames: number }> & { by?: string; frostAllowed?: string[] }>;
  stages: Record<string, { selector: string | null; by: string } | string>;
  motion: Record<string, { passesPerFrame: number; dropped: number; rafMedianMs?: number; provisional?: boolean } | string>;
  resize: { passesPerFrame: number; dropped: number };
};

const here = path.dirname(fileURLToPath(import.meta.url));
export const BUDGETS = JSON.parse(readFileSync(path.join(here, 'budgets.json'), 'utf8')) as Budgets;

export function budget(route: string, key: keyof Budgets['defaults']): number {
  return BUDGETS.routes[route]?.[key] ?? BUDGETS.defaults[key];
}

/**
 * The route's own frost surfaces (W03-01's opt-in, named by its workstream): an
 * element that is, or sits inside, one of these may keep its frost. Empty for
 * most routes.
 */
export function frostAllowedOn(route: string): string[] {
  return BUDGETS.routes[route]?.frostAllowed ?? [];
}

/** The named stage on a route whose idle frames are budgeted, or null (W03 §5.4). */
export function stageOf(route: string): string | null {
  const s = BUDGETS.stages[route];
  return s && typeof s === 'object' ? s.selector : null;
}

export function motionBudget(name: string): { passesPerFrame: number; dropped: number; rafMedianMs?: number; provisional?: boolean } {
  const m = BUDGETS.motion[name];
  if (!m || typeof m === 'string') throw new Error(`no motion budget ${name}`);
  return m;
}
