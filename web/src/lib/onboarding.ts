import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId, setWorkspaceId } from '@/api/workspace';
import { apiError, reach } from './api-error';
import type { Session } from './session';
import { markWelcomeChecked, welcomeChecked } from './welcome-check';
import { pickWorkspace, switchWorkspace, workspacesQuery } from './workspaces';

/**
 * The first-run redirect (M12 §3.9): the workspace owner goes to /welcome
 * while `completed_at` is null, once per session. Status from M12's
 * `GET /api/v1/fos/settings/onboarding`.
 */
export type OnboardingStatus = components['schemas']['SettingsOnboarding'];

export const WELCOME_PATH = '/welcome';

/** Null on a 404 (no onboarding for this workspace, or the route isn't there). */
export async function fetchOnboarding(workspaceId: string): Promise<OnboardingStatus | null> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/fos/settings/onboarding', { params: { header: { 'X-Workspace-ID': workspaceId } } }));
  if (response.status === 404) return null;
  if (!response.ok || !data) throw apiError(response.status, error, `Loading onboarding failed (HTTP ${response.status}).`);
  return data;
}

export function isOnboardingUnfinished(status: Pick<OnboardingStatus, 'completed_at'> | null): boolean {
  return !!status && status.completed_at === null;
}

/**
 * Whether this navigation should go to /welcome. Runs the check at most once
 * per session; a user with no workspace yet isn't checked (the frame offers to
 * create one, and the check runs on the next navigation). Any failure means
 * no redirect: the welcome screen is a convenience, never a gate.
 */
export async function shouldShowWelcome(queryClient: QueryClient, session: Session): Promise<boolean> {
  const sid = session.session.id;
  if (welcomeChecked(sid)) return false;
  let workspaces;
  try {
    workspaces = await queryClient.fetchQuery(workspacesQuery);
  } catch {
    return false;
  }
  const stored = getWorkspaceId();
  const id = pickWorkspace(workspaces, stored);
  const workspace = workspaces.find((w) => w.id === id);
  if (!id || !workspace) return false;
  markWelcomeChecked(sid);
  if (workspace.owner_id !== session.user.id) return false;
  if (!stored) setWorkspaceId(id);
  else if (id !== stored) await switchWorkspace(queryClient, id);
  try {
    return isOnboardingUnfinished(await fetchOnboarding(id));
  } catch {
    return false;
  }
}
