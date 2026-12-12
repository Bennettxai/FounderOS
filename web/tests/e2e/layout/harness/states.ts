/**
 * Record states → module mocks. A record names a state as
 * `"<module>Mock:<state>"`; the owner of that module exports
 *
 *   export const layoutStates: Record<string, LayoutState> = {
 *     ready: { api: withFunnel({ ... }) },
 *     not_set_up: { api: { connections: 'not_set_up' } },
 *   };
 *
 * from web/tests/e2e/mocks/<module>.ts (W16 §2: owners add the states their
 * screens need; W16 never edits a module mock). Until then the spec runs on
 * the mock API's defaults and says so in its report.
 */
import type { Page } from '@playwright/test';
import type { MockApiOptions } from '../../mock-api';

export type LayoutState = {
  /** Options for mockApi (module mocks read their own keys, e.g. `funnel`). */
  api?: MockApiOptions & Record<string, unknown>;
  /** Steps after the page loads (open the history, click a tile). */
  setup?: (page: Page) => Promise<void>;
  /** A route other than the record's. */
  path?: string;
};

type MockModule = { layoutStates?: Record<string, LayoutState> };

const MOCKS: Record<string, () => Promise<unknown>> = {
  agents: () => import('../../mocks/agents'),
  blueprint: () => import('../../mocks/blueprint'),
  brain: () => import('../../mocks/brain'),
  compute: () => import('../../mocks/compute'),
  connections: () => import('../../mocks/connections'),
  funnel: () => import('../../mocks/funnel'),
  home: () => import('../../mocks/home'),
  lab: () => import('../../mocks/lab'),
  settings: () => import('../../mocks/settings'),
  skills: () => import('../../mocks/skills'),
  studio: () => import('../../mocks/studio'),
  studioCalendar: () => import('../../mocks/studio-calendar'),
  usage: () => import('../../mocks/usage'),
};

export type ResolvedState = LayoutState & { found: boolean; note: string };

export async function resolveState(mock: string): Promise<ResolvedState> {
  const m = /^([a-z][a-zA-Z0-9]*)Mock:([a-z0-9_]+)$/.exec(mock);
  if (!m) return { found: false, note: `${mock} is not "<module>Mock:<state>"` };
  const [, module, state] = m as unknown as [string, string, string];
  const load = MOCKS[module];
  if (!load) return { found: false, note: `no mock module mocks/${module}.ts` };
  const mod = (await load()) as MockModule;
  const def = mod.layoutStates?.[state];
  if (!def) return { found: false, note: `mocks/${module}.ts has no layoutStates.${state} yet; ran on the mock API's defaults` };
  return { ...def, found: true, note: `mocks/${module}.ts layoutStates.${state}` };
}
