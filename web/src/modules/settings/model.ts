import { z } from 'zod';

/**
 * Settings rules the screens share (spec/modules/M12-settings.md): the tabs,
 * the role order and the reasons a control is off, the zod schemas that match
 * the contract, and the onboarding step rail. Pure, so vitest covers it.
 */

export type Role = 'owner' | 'admin' | 'manager' | 'member';
export const ROLES: readonly Role[] = ['owner', 'admin', 'manager', 'member'];
const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };

export function parseRole(r: string | null | undefined): Role | null {
  return r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
}

/** r meets min (owner > admin > manager > member). An unknown role meets nothing. */
export function atLeast(r: Role | null | undefined, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', manager: 'Manager', member: 'Member' };

/** Why a control is off for someone below min ("Admins change this"). */
export function reasonFor(min: Role, verb = 'change this'): string {
  const who: Record<Role, string> = { owner: 'Owners', admin: 'Admins', manager: 'Managers and admins', member: 'Members' };
  return `${who[min]} ${verb}`;
}

/** The roles someone may hand out: never owner (transfer only), never above their own. */
export function grantableRoles(viewer: Role | null): Exclude<Role, 'owner'>[] {
  return (['admin', 'manager', 'member'] as const).filter((r) => atLeast(viewer, r));
}

/** Whether the viewer may change this member's role (§5.1 rules; the server enforces them too). */
export function canManageMember(viewer: Role | null, target: Role | null, isSelf: boolean): { ok: boolean; reason?: string } {
  if (!atLeast(viewer, 'admin')) return { ok: false, reason: reasonFor('admin') };
  if (target === 'owner' && viewer !== 'owner') return { ok: false, reason: 'Only an owner can change an owner' };
  if (target && viewer && RANK[target] > RANK[viewer]) return { ok: false, reason: "You can't change someone above you" };
  if (isSelf && viewer === 'owner') return { ok: false, reason: 'Transfer ownership in the Danger zone' };
  return { ok: true };
}

// ---- tabs ----

export type TabId = 'workspace' | 'people' | 'models' | 'appearance' | 'notifications' | 'security' | 'setup' | 'danger';

export const TABS: readonly { id: TabId; label: string; href: string }[] = [
  { id: 'workspace', label: 'Workspace', href: '/settings' },
  { id: 'people', label: 'People', href: '/settings/people' },
  { id: 'models', label: 'Models', href: '/settings/models' },
  { id: 'appearance', label: 'Appearance', href: '/settings/appearance' },
  { id: 'notifications', label: 'Notifications', href: '/settings/notifications' },
  { id: 'security', label: 'Security', href: '/settings/security' },
  { id: 'setup', label: 'Setup', href: '/settings/setup' },
  { id: 'danger', label: 'Danger zone', href: '/settings/danger' },
];

export function tabForPath(pathname: string): TabId {
  const p = pathname.replace(/\/+$/, '');
  return TABS.find((t) => t.href !== '/settings' && (p === t.href || p.startsWith(`${t.href}/`)))?.id ?? 'workspace';
}

// ---- schemas (match docs/founderos/openapi/settings.yaml) ----

export const businessProfileSchema = z.object({
  summary: z.string().trim().min(1, 'Write a short summary').max(2000),
  industry: z.string().trim().max(120),
  offers: z.array(z.string().trim().min(1).max(200)).max(20),
  audience: z.string().trim().max(500),
  tools_detected: z.array(z.string().trim().min(1).max(80)).max(40),
  suggested_departments: z.array(z.string().trim().min(1).max(80)).max(8),
  confidence: z.enum(['low', 'medium', 'high']),
});
export type BusinessProfileValues = z.infer<typeof businessProfileSchema>;

export const profileFormSchema = z.object({
  name: z.string().trim().min(1, 'The workspace needs a name').max(255),
  tagline: z.string().trim().max(120, 'At most 120 characters'),
  description: z.string().trim().max(2000, 'At most 2,000 characters'),
  website: z
    .string()
    .trim()
    .max(200, 'At most 200 characters')
    .refine((v) => v === '' || /^https:\/\/[^\s/]+\.[^\s]+$/.test(v), 'Use an https:// address'),
  timezone: z.string(),
});
export type ProfileForm = z.infer<typeof profileFormSchema>;

export const inviteFormSchema = z.object({
  role: z.enum(['admin', 'manager', 'member']),
  email: z.union([z.literal(''), z.string().trim().email('That email address does not look right')]),
  expires_in_days: z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30)]),
  note: z.string().trim().max(200, 'At most 200 characters'),
});
export type InviteForm = z.infer<typeof inviteFormSchema>;

export const passwordFormSchema = z
  .object({
    current: z.string().min(1, 'Enter your current password'),
    next: z
      .string()
      .min(12, 'At least 12 characters')
      .max(128, 'At most 128 characters')
      .refine((v) => new TextEncoder().encode(v).length <= 72, 'At most 72 bytes'),
    confirm: z.string(),
  })
  .refine((v) => v.next === v.confirm, { message: "The two new passwords don't match", path: ['confirm'] });

export const DEPARTMENT_COLOURS = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const;
export type DepartmentColour = (typeof DEPARTMENT_COLOURS)[number];

export const departmentNameSchema = z.string().trim().min(1, 'Name the department').max(80, 'At most 80 characters');

/** The slug the server derives (lowercase ASCII, hyphens), for showing before it saves. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

// ---- onboarding ----

export type OnboardingStep = 'workspace' | 'profile' | 'departments' | 'connections' | 'team' | 'done';
export const ONBOARDING_STEPS: readonly { id: OnboardingStep; label: string }[] = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'profile', label: 'Learn the business' },
  { id: 'departments', label: 'Departments' },
  { id: 'connections', label: 'Connections' },
  { id: 'team', label: 'Team' },
  { id: 'done', label: 'Done' },
];

export type RailState = 'done' | 'current' | 'open' | 'skipped';

/** Each step's rail badge: done before the current one, Open when skipped or still ahead. */
export function railState(step: OnboardingStep, current: OnboardingStep, skipped: readonly string[]): RailState {
  const i = ONBOARDING_STEPS.findIndex((s) => s.id === step);
  const c = ONBOARDING_STEPS.findIndex((s) => s.id === current);
  if (i === c) return 'current';
  if (skipped.includes(step)) return 'skipped';
  return i < c ? 'done' : 'open';
}

export const RAIL_LABEL: Record<RailState, string> = { done: 'Done', current: 'Now', open: 'Open', skipped: 'Open' };

// ---- formatting ----

/** "2026-11-22", the absolute date the screens show. */
export function day(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/** USD per million tokens, or the honest absence. */
export function rate(v: number | null | undefined): string {
  return v === null || v === undefined ? 'Rate not given' : `$${v.toFixed(2)}`;
}

/** IANA timezones, from the runtime when it lists them. */
export function timezones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  const list = intl.supportedValuesOf?.('timeZone') ?? [];
  return list.includes('UTC') ? list : ['UTC', ...list];
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export const INVITE_STATE_TONE: Record<string, 'ok' | 'neutral' | 'warn' | 'err'> = { open: 'ok', used: 'neutral', expired: 'warn', revoked: 'err' };
export const INVITE_STATE_LABEL: Record<string, string> = { open: 'Open', used: 'Used', expired: 'Expired', revoked: 'Revoked' };

/** The module names a person reads (fos_modules ids). */
export const MODULE_LABEL: Record<string, string> = {
  home: 'Home', chat: 'Chat', studio: 'Studio', contentlab: 'Content Lab', funnel: 'Funnel', agents: 'Agents',
  skills: 'Skills', compute: 'Compute', brain: 'Brain', connections: 'Connections', usage: 'Usage', blueprint: 'Blueprint', settings: 'Settings',
  // W13 launchers: BusinessOS's own desktop and Canopy.
  desktop: 'Desktop', canopy: 'Canopy',
};
