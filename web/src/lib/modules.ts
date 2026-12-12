import { queryOptions, useQuery } from '@tanstack/react-query';
import { useWorkspaceId } from '@/api/workspace';
import { z } from 'zod';
import { NAV, type ModuleId, type NavItem, type NavLauncher, type NavSection } from '@/app/nav';
import { apiError } from './api-error';
import { pendingRequest } from './pending-api';

/**
 * Which modules are on (SPEC §7.3, M12 §5.2 `GET /api/v1/fos/settings/modules`).
 * Switched-off modules leave the sidebar and their routes answer Page not found.
 * Until M12's route lands (404), every module shows.
 *
 * `fos_modules.module` keys differ from nav ids in one place: Content Lab is
 * `contentlab`. Chat has its own switch, `chat` (M12).
 */
export const MODULES_PATH = '/api/v1/fos/settings/modules';
export const MODULES_KEY = ['settings', 'modules'] as const;

export const MODULE_KEY: Record<ModuleId, string> = {
  home: 'home',
  chat: 'chat',
  studio: 'studio',
  lab: 'contentlab',
  funnel: 'funnel',
  agents: 'agents',
  skills: 'skills',
  compute: 'compute',
  brain: 'brain',
  connections: 'connections',
  usage: 'usage',
  blueprint: 'blueprint',
  settings: 'settings',
};

const modulesSchema = z.object({
  items: z.array(z.object({ module: z.string(), enabled: z.boolean(), locked: z.boolean().optional() })),
});

/** module key to enabled. Null: M12 doesn't report modules yet, so all are on. */
export type ModuleStates = Record<string, boolean> | null;

export async function fetchModuleStates(): Promise<ModuleStates> {
  const res = await pendingRequest('GET', MODULES_PATH);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw apiError(res.status, res.body, `Loading the module switches failed (HTTP ${res.status}).`);
  const parsed = modulesSchema.safeParse(res.body);
  if (!parsed.success) throw apiError(res.status, null, 'The module switches came back in a shape the app does not know.');
  return Object.fromEntries(parsed.data.items.map((i) => [i.module, i.enabled]));
}

export const modulesQuery = queryOptions({ queryKey: MODULES_KEY, queryFn: fetchModuleStates, staleTime: 60_000, retry: false });

/** Waits for a workspace: the route is workspace-scoped, and right after sign-up
 * the shell mounts before onboarding has picked one (it answered 400 workspace_required). */
export function useModuleStates() {
  const workspaceId = useWorkspaceId();
  return useQuery({ ...modulesQuery, enabled: workspaceId !== null });
}

/** A launcher's switch (W13: `desktop`, `canopy`); anything M12 doesn't list is on. */
export function isLauncherOn(states: ModuleStates | undefined, l: Pick<NavLauncher, 'moduleKey'>): boolean {
  if (!states) return true;
  return states[l.moduleKey] !== false;
}

/** Home, Connections and Settings are always on; anything M12 doesn't list is on. */
export function isModuleOn(states: ModuleStates | undefined, item: Pick<NavItem, 'id' | 'switchable'>): boolean {
  if (!item.switchable || !states) return true;
  return states[MODULE_KEY[item.id]] !== false;
}

/** The sidebar with switched-off modules removed, and empty groups dropped. */
export function visibleNav(states: ModuleStates | undefined, nav: NavSection[] = NAV): NavSection[] {
  return nav
    .map((s) => (s.launchers ? { ...s, items: s.items.filter((i) => isModuleOn(states, i)), launchers: s.launchers.filter((l) => isLauncherOn(states, l)) } : { ...s, items: s.items.filter((i) => isModuleOn(states, i)) }))
    .filter((s) => s.items.length > 0 || (s.launchers?.length ?? 0) > 0);
}
