import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M12 Settings data (spec/modules/M12-settings.md §5), typed from
 * docs/founderos/openapi.yaml. Every query key starts with 'settings', so the
 * workspace event stream's `settings` topic refreshes all of them.
 */
type S = components['schemas'];
export type Profile = S['SettingsProfile'];
export type ProfileInput = S['SettingsProfileInput'];
export type BusinessProfile = S['SettingsBusinessProfile'];
export type Member = S['SettingsMember'];
export type ActivityRow = S['SettingsActivityRow'];
export type Invite = S['SettingsInvite'];
export type InviteInput = S['SettingsInviteInput'];
export type CreatedInvite = S['SettingsCreatedInvite'];
export type InvitePeek = S['SettingsInvitePeek'];
export type SessionRow = S['SettingsSession'];
export type Appearance = S['SettingsAppearance'];
export type ModuleSwitch = S['SettingsModuleSwitch'];
export type Department = S['SettingsDepartment'];
export type Models = S['SettingsModels'];
export type ModelsInput = S['SettingsModelsInput'];
export type Onboarding = S['SettingsOnboarding'];
export type Setup = S['SettingsSetup'];
export type SetupStep = S['SettingsStep'];
export type DeleteStatement = S['SettingsDeleteStatement'];
export type Matrix = S['SettingsPermissionMatrix'];
export type NotificationPrefs = S['UpstreamNotificationPreferences'];
export type NotificationPrefsInput = S['UpstreamNotificationPreferencesInput'];

/** A failed Settings call: status, the stable code, and the server's detail. */
export class SettingsError extends ApiError {
  readonly detail: unknown;
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: unknown, setup?: string) {
    super(message, status, code);
    this.name = 'SettingsError';
    this.detail = detail;
    this.setup = setup;
  }
}

export function isConfirmRequired(e: unknown): e is SettingsError {
  return e instanceof SettingsError && e.status === 412;
}

function toError(status: number, body: unknown, what: string): SettingsError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown } }).error : undefined;
  const detail = inner && typeof inner === 'object' ? inner.detail : undefined;
  const setup = inner && typeof inner === 'object' && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new SettingsError(message ?? `${what} failed (HTTP ${status}).`, status, code, detail, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Run a typed call; a non-2xx answer throws a SettingsError. */
async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toError(response.status, error, what);
  return data as T;
}

/** The X-Workspace-ID parameter the contract requires (the client middleware sends it too). */
export function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

const P = '/api/v1/fos/settings' as const;

export const keys = {
  all: ['settings'] as const,
  profile: ['settings', 'profile'] as const,
  members: ['settings', 'members'] as const,
  activity: (id: string) => ['settings', 'members', id, 'activity'] as const,
  matrix: ['settings', 'roles', 'matrix'] as const,
  invites: ['settings', 'invites'] as const,
  sessions: ['settings', 'security', 'sessions'] as const,
  appearance: ['settings', 'appearance'] as const,
  // The frame keeps ['settings', 'modules'] for its sidebar map; this is the list.
  modules: ['settings', 'modules', 'list'] as const,
  departments: ['settings', 'departments'] as const,
  models: ['settings', 'models'] as const,
  onboarding: ['settings', 'onboarding'] as const,
  setup: ['settings', 'setup'] as const,
  notifications: ['settings', 'notifications'] as const,
  push: ['settings', 'notifications', 'push'] as const,
};

// ---- profile ----

export const profileQuery = queryOptions({
  queryKey: keys.profile,
  queryFn: () => call('Loading the workspace profile', () => api.GET(`${P}/profile`, { params: { header: ws() } })),
});

export function putProfile(body: ProfileInput) {
  return call('Saving the profile', () => api.PUT(`${P}/profile`, { params: { header: ws() }, body }));
}

export async function uploadLogo(file: File): Promise<string> {
  const form = new FormData();
  form.set('file', file);
  const out = await call('Uploading the logo', () =>
    api.POST(`${P}/profile/logo`, { params: { header: ws() }, body: form as never, bodySerializer: (b: unknown) => b as FormData }),
  );
  return out.logo_url;
}

// ---- members ----

export const membersQuery = queryOptions({
  queryKey: keys.members,
  queryFn: async () => (await call('Loading members', () => api.GET(`${P}/members`, { params: { header: ws(), query: { limit: 200 } } }))).items,
});

export function changeRole(userId: string, role: 'admin' | 'manager' | 'member') {
  return call('Changing the role', () => api.PATCH(`${P}/members/{userId}`, { params: { header: ws(), path: { userId } }, body: { role } }));
}

export function removeMember(userId: string, confirm: boolean) {
  return call('Removing the member', () => api.DELETE(`${P}/members/{userId}`, { params: { header: ws(), path: { userId } }, body: { confirm } }));
}

export function activityQuery(userId: string) {
  return queryOptions({
    queryKey: keys.activity(userId),
    queryFn: async () =>
      (await call('Loading activity', () => api.GET(`${P}/members/{userId}/activity`, { params: { header: ws(), path: { userId }, query: { limit: 100 } } }))).items,
  });
}

export const matrixQuery = queryOptions({
  queryKey: keys.matrix,
  queryFn: () => call('Loading the permission matrix', () => api.GET(`${P}/roles/matrix`, { params: { header: ws() } })),
  staleTime: 5 * 60_000,
});

// ---- invites ----

export const invitesQuery = queryOptions({
  queryKey: keys.invites,
  queryFn: async () => (await call('Loading invites', () => api.GET(`${P}/invites`, { params: { header: ws() } }))).items,
});

export function createInvite(body: InviteInput) {
  return call('Creating the invite', () => api.POST(`${P}/invites`, { params: { header: ws() }, body }));
}

export function revokeInvite(id: string) {
  return call('Revoking the invite', () => api.DELETE(`${P}/invites/{id}`, { params: { header: ws(), path: { id } } }));
}

export function peekInvite(token: string) {
  return call('Reading the invite', () => api.POST('/api/v1/fos/invites/peek', { body: { token } }));
}

export function redeemInvite(token: string) {
  return call('Joining', () => api.POST('/api/v1/fos/invites/redeem', { body: { token } }));
}

// ---- security ----

export const sessionsQuery = queryOptions({
  queryKey: keys.sessions,
  queryFn: async () => (await call('Loading sessions', () => api.GET(`${P}/security/sessions`, { params: { header: ws() } }))).items,
});

export function revokeSession(id: string) {
  return call('Revoking the session', () => api.DELETE(`${P}/security/sessions/{id}`, { params: { header: ws(), path: { id } } }));
}

export function revokeOtherSessions() {
  return call('Signing out other sessions', () => api.POST(`${P}/security/sessions/revoke-others`, { params: { header: ws() } }));
}

export function signOutEverywhere() {
  return call('Signing out everywhere', () => api.POST(`${P}/security/sign-out-everywhere`, { params: { header: ws() } }));
}

export function changePassword(current_password: string, new_password: string) {
  return call('Changing the password', () => api.POST(`${P}/security/password`, { params: { header: ws() }, body: { current_password, new_password } }));
}

export function forgotPassword(email: string) {
  return call('Sending the reset email', () => api.POST('/api/v1/auth/forget-password', { body: { email } }));
}

// ---- appearance ----

export function putAppearance(body: Appearance) {
  return call('Saving your appearance', () => api.PUT(`${P}/appearance`, { params: { header: ws() }, body }));
}

// ---- modules ----

export const modulesQuery = queryOptions({
  queryKey: keys.modules,
  queryFn: async () => (await call('Loading modules', () => api.GET(`${P}/modules`, { params: { header: ws() } }))).items,
});

export function setModule(module: ModuleSwitch['module'], enabled: boolean) {
  return call('Switching the module', () => api.PUT(`${P}/modules/{module}`, { params: { header: ws(), path: { module } }, body: { enabled } }));
}

// ---- departments ----

export const departmentsQuery = queryOptions({
  queryKey: keys.departments,
  queryFn: async () => (await call('Loading departments', () => api.GET(`${P}/departments`, { params: { header: ws() } }))).items,
});

export function createDepartment(body: { name: string; tagline?: string | null; colour_token: NonNullable<Department['colour_token']> }) {
  return call('Adding the department', () => api.POST(`${P}/departments`, { params: { header: ws() }, body }));
}

export function updateDepartment(id: string, body: { name?: string; tagline?: string | null; colour_token?: NonNullable<Department['colour_token']> }) {
  return call('Saving the department', () => api.PATCH(`${P}/departments/{id}`, { params: { header: ws(), path: { id } }, body }));
}

export function reorderDepartments(ids: string[]) {
  return call('Reordering departments', () => api.POST(`${P}/departments/reorder`, { params: { header: ws() }, body: { ids } }));
}

export function deleteDepartment(id: string, confirm: boolean) {
  return call('Deleting the department', () => api.DELETE(`${P}/departments/{id}`, { params: { header: ws(), path: { id } }, body: { confirm } }));
}

// ---- models ----

export const modelsQuery = queryOptions({
  queryKey: keys.models,
  queryFn: () => call('Loading model settings', () => api.GET(`${P}/models`, { params: { header: ws() } })),
});

export function putModels(body: ModelsInput) {
  return call('Saving model settings', () => api.PUT(`${P}/models`, { params: { header: ws() }, body }));
}

// ---- onboarding ----

export const onboardingQuery = queryOptions({
  queryKey: keys.onboarding,
  queryFn: () => call('Loading onboarding', () => api.GET(`${P}/onboarding`, { params: { header: ws() } })),
});

export function onboardingStep(step: 'workspace' | 'profile' | 'departments' | 'connections' | 'team', skip = false) {
  return call('Moving on', () => api.POST(`${P}/onboarding/step`, { params: { header: ws() }, body: { step, skip } }));
}

export function startScan(confirm: boolean, idempotencyKey?: string) {
  return call('Starting the scan', () =>
    api.POST(`${P}/onboarding/scan`, { params: { header: { ...ws(), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) } }, body: { confirm } }),
  );
}

export function confirmProfile(business_profile: BusinessProfile) {
  return call('Saving the profile', () => api.PUT(`${P}/onboarding/profile`, { params: { header: ws() }, body: { business_profile } }));
}

export function completeOnboarding() {
  return call('Finishing onboarding', () => api.POST(`${P}/onboarding/complete`, { params: { header: ws() } }));
}

export const SCAN_STREAM_PATH = `${P}/onboarding/scan/stream`;

// ---- setup ----

export const setupQuery = queryOptions({
  queryKey: keys.setup,
  queryFn: () => call('Loading the checklist', () => api.GET(`${P}/setup`, { params: { header: ws() } })),
});

export function markStep(id: string, marked: boolean) {
  return marked
    ? call('Ticking the step', () => api.POST(`${P}/setup/steps/{id}/mark`, { params: { header: ws(), path: { id } } }))
    : call('Unticking the step', () => api.DELETE(`${P}/setup/steps/{id}/mark`, { params: { header: ws(), path: { id } } }));
}

// ---- danger zone ----

export function leaveWorkspace(confirm: boolean) {
  return call('Leaving', () => api.POST(`${P}/danger/leave`, { params: { header: ws() }, body: { confirm } }));
}

export function transferOwnership(user_id: string, confirm_name: string, confirm: boolean) {
  return call('Transferring ownership', () => api.POST(`${P}/danger/transfer-ownership`, { params: { header: ws() }, body: { user_id, confirm_name, confirm } }));
}

export function deleteWorkspace(confirm_slug: string, confirm: boolean) {
  return call('Deleting the workspace', () => api.POST(`${P}/danger/delete-workspace`, { params: { header: ws() }, body: { confirm_slug, confirm } }));
}

// ---- notifications (upstream) ----

export const notificationPrefsQuery = queryOptions({
  queryKey: keys.notifications,
  queryFn: () => call('Loading notification settings', () => api.GET('/api/v1/notifications/preferences')),
});

export function putNotificationPrefs(body: NotificationPrefsInput) {
  return call('Saving notification settings', () => api.PUT('/api/v1/notifications/preferences', { body }));
}

/** Web push is set up only when upstream serves its VAPID key (404 otherwise). */
export const pushQuery = queryOptions({
  queryKey: keys.push,
  queryFn: async () => {
    const { response } = await reach(() => api.GET('/api/v1/notifications/push/vapid-public-key'));
    if (response.status === 404) return false;
    if (!response.ok) throw new SettingsError(`Checking web push failed (HTTP ${response.status}).`, response.status);
    return true;
  },
  retry: false,
  staleTime: 5 * 60_000,
});

// ---- hooks ----

/** A mutation that refreshes Settings queries when it settles. */
export function useSettingsMutation<A, R>(fn: (args: A) => Promise<R>, invalidate: readonly (readonly unknown[])[] = [keys.all]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all(invalidate.map((k) => qc.invalidateQueries({ queryKey: k }))),
  });
}

export function useProfile() {
  return useQuery(profileQuery);
}
export function useMembers() {
  return useQuery(membersQuery);
}
export function useDepartments() {
  return useQuery(departmentsQuery);
}

export function refreshSettings(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: keys.all });
}
