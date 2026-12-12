import type { Route } from '@playwright/test';

/**
 * The e2e stand-in for M12's routes (docs/founderos/openapi/settings.yaml):
 * a small stateful server for /api/v1/fos/settings/**, the two public invite
 * routes and the upstream notification preferences. Shapes match the
 * contract; mock-api.ts calls it before it gives up on a request.
 *
 * Pass `state` (from settingsState()) to share one server between two
 * browser contexts (invites, sessions).
 */
export type Role = 'owner' | 'admin' | 'manager' | 'member';
export type MockMember = { user_id: string; name: string; email: string; role: Role; status: string; joined_at: string; last_active_at: string };
export type MockDept = { id: string; name: string; slug: string; tagline: string | null; colour_token: string | null; position: number; refs: number };
export type MockInvite = { id: string; token: string; role: string; email: string | null; note: string | null; created_by_name: string; created_at: string; expires_at: string; state: 'open' | 'used' | 'expired' | 'revoked' };
export type MockSession = { id: string; user_id: string; current_for: string; device: string; browser: string; ip: string | null; created_at: string; last_active_at: string; expires_at: string };
export type BusinessProfile = {
  summary: string;
  industry: string;
  offers: string[];
  audience: string;
  tools_detected: string[];
  suggested_departments: string[];
  confidence: 'low' | 'medium' | 'high';
};

export type SettingsState = {
  workspace: { id: string; name: string; slug: string };
  profile: {
    tagline: string | null;
    description: string | null;
    website: string | null;
    timezone: string | null;
    logo_url: string | null;
    business_profile: BusinessProfile | null;
    profile_source: 'gmail' | 'manual' | null;
    profile_confirmed_at: string | null;
  };
  members: MockMember[];
  departments: MockDept[];
  modules: Record<string, boolean>;
  invites: MockInvite[];
  sessions: MockSession[];
  appearance: { ground: string; accent: string; transparency: string; motion: string } | null;
  models: { provider: string; agent: string | null; router: string | null; deep: string | null; cheap: string | null };
  onboarding: { step: string; skipped: string[]; scan_state: string; scan_error: string | null; profile_draft: BusinessProfile | null; completed_at: string | null };
  marks: Set<string>;
  checklist_completed_at: string | null;
  notifications: Record<string, unknown>;
  /** Connection states the checks read (llm, gmail, optimalengine...). */
  connections: Record<string, string>;
  deleted: boolean;
  seq: number;
};

export const MODULES = ['home', 'chat', 'studio', 'contentlab', 'funnel', 'agents', 'skills', 'compute', 'brain', 'connections', 'usage', 'blueprint', 'settings'];
const LOCKED = new Set(['home', 'settings', 'connections']);

export const GMAIL_DRAFT: BusinessProfile = {
  summary: 'Northwind sells espresso machines to cafes and supports them by email and Slack.',
  industry: 'Coffee equipment',
  offers: ['Espresso machines', 'Servicing'],
  audience: 'Independent cafes',
  tools_detected: ['Stripe', 'Slack'],
  suggested_departments: ['Sales', 'Support', 'Field service'],
  confidence: 'medium',
};

const NOW = '2026-11-22T10:00:00Z';

export function settingsState(over: { owner?: { id: string; name: string | null; email: string }; workspace?: { id: string; name: string; slug: string } } = {}): SettingsState {
  const owner = over.owner ?? { id: 'user-e2e', name: 'Ada Founder', email: 'ada@example.com' };
  return {
    workspace: over.workspace ?? { id: 'ws-e2e', name: 'Northwind', slug: 'northwind' },
    profile: { tagline: null, description: null, website: null, timezone: null, logo_url: null, business_profile: null, profile_source: null, profile_confirmed_at: null },
    members: [{ user_id: owner.id, name: owner.name ?? owner.email, email: owner.email, role: 'owner', status: 'active', joined_at: NOW, last_active_at: NOW }],
    departments: [],
    modules: Object.fromEntries(MODULES.map((m) => [m, true])),
    invites: [],
    sessions: [
      { id: 'sess-1', user_id: owner.id, current_for: 'sess-1', device: 'Mac', browser: 'Chrome', ip: '127.0.0.1', created_at: NOW, last_active_at: NOW, expires_at: '2026-11-29T10:00:00Z' },
    ],
    appearance: null,
    models: { provider: 'install', agent: null, router: null, deep: null, cheap: null },
    onboarding: { step: 'workspace', skipped: [], scan_state: 'idle', scan_error: null, profile_draft: null, completed_at: null },
    marks: new Set(),
    checklist_completed_at: null,
    notifications: { email_enabled: true, push_enabled: true, in_app_enabled: true, quiet_hours_enabled: false },
    connections: {},
    deleted: false,
    seq: 0,
  };
}

export type SettingsMockOptions = {
  /** Shared server state (two contexts). Default: a fresh one per page. */
  state?: SettingsState;
  /** The signed-in user (default the owner). */
  user?: { id: string; name: string | null; email: string };
  /** Which session this page is (default sess-1). */
  sessionId?: string;
  /** Live model list (makes Models show selects and PUT answer 422 for others). */
  availableModels?: string[] | null;
  /** Whether the profile scan can run. */
  needs?: { gmail: boolean; llm: boolean };
  /** Web push set up (VAPID). Default false. */
  push?: boolean;
  /** FOS_FAKES includes llm. */
  fakeLlm?: boolean;
  /** Whether this page is signed in (mock-api's state). */
  isSignedIn?: () => boolean;
  /** mock-api's forced connection state, for slugs the Settings state doesn't set. */
  connectionState?: string;
};

type Ctx = { method: string; url: URL; body: unknown; route: Route };

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

const reply = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json', ...headers }, body: body === undefined ? '' : JSON.stringify(body) });
const noContent = (route: Route) => route.fulfill({ status: 204, headers: cors(route), body: '' });
let refN = 0;
const fail = (route: Route, status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  reply(route, { error: { code, message, ref: `e2e_${++refN}`, ...extra } }, status);

const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };

function slugify(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const mask = (e: string) => `${e[0]}***${e.slice(e.lastIndexOf('@'))}`;

type StepDef = { id: string; phase: number; title: string; detail: string; kind: 'auto' | 'manual'; required: boolean; module: string; href: string | null; setup_slug: string | null; check: (s: SettingsState) => boolean };
const STEPS: StepDef[] = [
  { id: 'foundation.encryption', phase: 1, title: 'Encryption key works', detail: 'TOKEN_ENCRYPTION_KEY is set and a round trip passes.', kind: 'auto', required: true, module: 'settings', href: null, setup_slug: null, check: () => true },
  { id: 'foundation.storage', phase: 1, title: 'Media storage works', detail: 'A probe file can be written, read and deleted.', kind: 'auto', required: true, module: 'settings', href: null, setup_slug: null, check: () => true },
  { id: 'foundation.profile', phase: 1, title: 'Business profile confirmed', detail: 'Built from Gmail or written by hand.', kind: 'auto', required: true, module: 'settings', href: '/settings', setup_slug: null, check: (s) => !!s.profile.profile_confirmed_at },
  { id: 'foundation.departments', phase: 1, title: 'At least one department', detail: 'Name the parts of the business.', kind: 'auto', required: true, module: 'settings', href: '/settings', setup_slug: null, check: (s) => s.departments.length > 0 },
  { id: 'keys.llm', phase: 2, title: 'Model key is Live', detail: 'Key saved does not count.', kind: 'auto', required: true, module: 'connections', href: null, setup_slug: 'llm', check: (s) => s.connections.llm === 'live' },
  { id: 'team.second_member', phase: 3, title: 'A second person joined', detail: 'Invite someone from People.', kind: 'auto', required: false, module: 'settings', href: '/settings/people', setup_slug: null, check: (s) => s.members.length >= 2 },
  { id: 'manual.recovery', phase: 4, title: 'Encryption key stored safely', detail: 'TOKEN_ENCRYPTION_KEY is stored somewhere safe.', kind: 'manual', required: true, module: 'settings', href: null, setup_slug: null, check: () => false },
  { id: 'manual.backup', phase: 4, title: 'Backups are running', detail: 'Postgres data and FOS_STORAGE_DIR are backed up.', kind: 'manual', required: false, module: 'settings', href: null, setup_slug: null, check: () => false },
];
const PHASES: Record<number, string> = { 1: 'Foundation', 2: 'Keys and connectors', 3: 'Team', 4: 'Hands-on' };

function setupView(s: SettingsState) {
  const totals = { verified: 0, marked: 0, open: 0, total: 0, required_open: 0 };
  const phases: { n: number; title: string; steps: unknown[] }[] = [];
  for (const st of STEPS) {
    const status = st.kind === 'auto' ? (st.check(s) ? 'verified' : 'open') : s.marks.has(st.id) ? 'marked' : 'open';
    if (status === 'verified') totals.verified++;
    else if (status === 'marked') totals.marked++;
    else {
      totals.open++;
      if (st.required) totals.required_open++;
    }
    totals.total++;
    let p = phases.find((x) => x.n === st.phase);
    if (!p) phases.push((p = { n: st.phase, title: PHASES[st.phase]!, steps: [] }));
    p.steps.push({ id: st.id, title: st.title, detail: st.detail, why: '', kind: st.kind, status, required: st.required, module: st.module, href: st.href, setup_slug: st.setup_slug, check: null });
  }
  if (totals.required_open === 0 && !s.checklist_completed_at) s.checklist_completed_at = NOW;
  return { phases, totals, completed_at: s.checklist_completed_at, regressed: !!s.checklist_completed_at && totals.required_open > 0 };
}

/** Builds the Settings mock for one page. Returns null for paths it doesn't own. */
export function settingsMock(opts: SettingsMockOptions = {}) {
  const s = opts.state ?? settingsState(opts.user ? { owner: opts.user } : {});
  const me = opts.user ?? { id: s.members[0]!.user_id, name: s.members[0]!.name, email: s.members[0]!.email };
  const sessionId = opts.sessionId ?? 'sess-1';
  if (opts.connectionState) for (const slug of ['llm', 'gmail', 'optimalengine', 'miosa']) s.connections[slug] ??= opts.connectionState;
  const myRole = (): Role | null => s.members.find((m) => m.user_id === me.id)?.role ?? null;
  const need = (route: Route, min: Role) => {
    const r = myRole();
    if (!r) return fail(route, 404, 'not_found', 'Not found.');
    if (RANK[r] < RANK[min]) return fail(route, 403, 'role_required', `This needs the ${min} role or higher.`);
    return null;
  };
  const view = {
    member: (m: MockMember) => {
      const r = myRole();
      const out: Record<string, unknown> = { user_id: m.user_id, name: m.name, role: m.role, status: m.status, joined_at: m.joined_at };
      if (r && RANK[r] >= 2) out.email = m.email;
      if (r && RANK[r] >= 3) out.last_active_at = m.last_active_at;
      return out;
    },
    profile: () => ({ name: s.workspace.name, ...s.profile }),
    models: () => {
      const roles: Record<string, unknown> = {};
      const def: Record<string, string> = { agent: 'claude-sonnet-5-5', router: 'claude-haiku-5-5', deep: 'claude-opus-5-5', cheap: 'claude-haiku-5-5' };
      const price: Record<string, [number, number]> = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] };
      for (const r of ['agent', 'router', 'deep', 'cheap'] as const) {
        const ws = s.models[r];
        const eff = ws ?? def[r]!;
        const p = price[eff];
        roles[r] = { model: ws, effective: eff, source: ws ? 'workspace' : 'default', price_in: p ? p[0] : null, price_out: p ? p[1] : null };
      }
      const state = opts.fakeLlm ? 'key_saved' : (s.connections.llm ?? 'not_set_up');
      return {
        provider: { selected: s.models.provider, effective: s.models.provider === 'install' ? 'anthropic' : s.models.provider, source: s.models.provider === 'install' ? 'default' : 'workspace', state, fake: !!opts.fakeLlm },
        roles,
        available: state === 'live' && !opts.fakeLlm ? (opts.availableModels ?? null) : null,
      };
    },
    onboarding: () => ({ ...s.onboarding, needs: opts.needs ?? { gmail: false, llm: false } }),
  };

  const P = '/api/v1/fos/settings';
  return async function handle({ method, url, body, route }: Ctx): Promise<boolean> {
    const path = url.pathname;
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const id = (prefix: string) => (path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length).split('/')[0] ?? '') : '');
    const go = async (p: Promise<void> | null) => {
      if (p) await p;
      return true;
    };

    // Session (this page's): revoked elsewhere means signed out.
    if (method === 'GET' && path === '/api/v1/auth/session' && opts.sessionId && !s.sessions.some((x) => x.id === sessionId)) {
      return go(reply(route, { error: 'Not authenticated' }, 401));
    }
    // ---- public invite routes ----
    if (method === 'POST' && (path === '/api/v1/fos/invites/peek' || path === '/api/v1/fos/invites/redeem')) {
      const inv = s.invites.find((i) => i.token === b.token && i.state === 'open');
      if (!inv) return go(fail(route, 404, 'not_found', 'Not found.'));
      if (path.endsWith('/peek')) {
        return go(reply(route, { workspace_name: s.workspace.name, role: inv.role, invited_by_name: inv.created_by_name, expires_at: inv.expires_at, ...(inv.email ? { email_hint: mask(inv.email) } : {}) }));
      }
      if (opts.isSignedIn && !opts.isSignedIn()) return go(reply(route, { error: 'Not authenticated' }, 401));
      if (inv.email && inv.email !== me.email.toLowerCase()) return go(fail(route, 409, 'invite_email_mismatch', `This invite is for ${mask(inv.email)}. Sign in with that address.`, { detail: { email_hint: mask(inv.email) } }));
      if (s.members.some((m) => m.user_id === me.id)) return go(fail(route, 409, 'already_member', "You're already in this workspace."));
      inv.state = 'used';
      s.members.push({ user_id: me.id, name: me.name ?? me.email, email: me.email, role: inv.role as Role, status: 'active', joined_at: NOW, last_active_at: NOW });
      return go(reply(route, { workspace_id: s.workspace.id }));
    }
    // ---- upstream notification preferences ----
    if (path === '/api/v1/notifications/preferences') {
      if (method === 'GET') return go(reply(route, { user_id: me.id, ...s.notifications }));
      if (method === 'PUT') {
        Object.assign(s.notifications, b);
        return go(reply(route, { user_id: me.id, ...s.notifications }));
      }
    }
    if (method === 'GET' && path === '/api/v1/notifications/push/vapid-public-key') {
      return go(opts.push ? reply(route, { public_key: 'e2e-vapid' }) : reply(route, { error: 'page not found' }, 404));
    }
    if (!path.startsWith(P)) return false;
    if (opts.isSignedIn && !opts.isSignedIn()) return go(reply(route, { error: 'Not authenticated' }, 401));
    if (s.deleted) return go(fail(route, 404, 'not_found', 'Not found.'));
    const sub = path.slice(P.length);

    // ---- profile ----
    if (sub === '/profile' && method === 'GET') return go(need(route, 'member') ?? reply(route, view.profile()));
    if (sub === '/profile' && method === 'PUT') {
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      if (typeof b.website === 'string' && b.website && !b.website.startsWith('https://')) return go(fail(route, 400, 'invalid_website', 'The website must be an https:// address.'));
      if (typeof b.name === 'string') s.workspace.name = b.name;
      for (const k of ['tagline', 'description', 'website', 'timezone'] as const) if (k in b) s.profile[k] = (b[k] as string | null) ?? null;
      if ('business_profile' in b) {
        s.profile.business_profile = b.business_profile as BusinessProfile | null;
        s.profile.profile_source = b.business_profile ? 'manual' : null;
        s.profile.profile_confirmed_at = b.business_profile ? NOW : null;
      }
      return go(reply(route, view.profile()));
    }
    // ---- members ----
    if (sub === '/members' && method === 'GET') return go(need(route, 'member') ?? reply(route, { items: s.members.map(view.member), next_cursor: null }));
    if (sub.startsWith('/members/')) {
      const uid = id(`${P}/members/`);
      const target = s.members.find((m) => m.user_id === uid);
      if (sub.endsWith('/activity')) {
        return go(need(route, 'admin') ?? (target ? reply(route, { items: [{ id: 1, at: NOW, actor_kind: 'user', actor_id: uid, topic: 'settings', type: 'settings.profile_updated', subject_kind: 'workspace', subject_id: s.workspace.id, summary: 'Workspace profile updated' }], next_cursor: null }) : fail(route, 404, 'not_found', 'Not found.')));
      }
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      if (!target) return go(fail(route, 404, 'not_found', 'Not found.'));
      const owners = s.members.filter((m) => m.role === 'owner').length;
      if (method === 'PATCH') {
        if (b.role === 'owner') return go(fail(route, 409, 'owner_by_transfer', 'Ownership moves only by transfer. Use Transfer ownership in the Danger zone.'));
        if (target.role === 'owner' && owners <= 1) return go(fail(route, 409, 'last_owner', 'A workspace needs an owner. Transfer ownership first.'));
        target.role = b.role as Role;
        return go(reply(route, view.member(target)));
      }
      if (method === 'DELETE') {
        if (target.role === 'owner' && owners <= 1) return go(fail(route, 409, 'last_owner', 'A workspace needs an owner. Transfer ownership first.'));
        if (!b.confirm) return go(fail(route, 412, 'confirm_required', `Remove ${target.name}? They lose access to this workspace now. What they made stays.`));
        s.members = s.members.filter((m) => m !== target);
        return go(noContent(route));
      }
    }
    if (sub === '/roles/matrix' && method === 'GET') {
      return go(
        reply(route, {
          routes: [
            { perm: 'settings.profile.update', module: 'settings', method: 'PUT', path: `${P}/profile`, kind: 'session', min: 'admin', class: 'write' },
            { perm: 'settings.invites.create', module: 'settings', method: 'POST', path: `${P}/invites`, kind: 'session', min: 'manager', class: 'write' },
            { perm: 'settings.danger.delete_workspace', module: 'settings', method: 'POST', path: `${P}/danger/delete-workspace`, kind: 'session', min: 'owner', class: 'destroy' },
          ],
          tools: [{ tool: 'settings_get_profile', module: 'settings', class: 'read' }],
        }),
      );
    }
    // ---- invites ----
    if (sub === '/invites' && method === 'POST') {
      const denied = need(route, 'manager');
      if (denied) return go(denied);
      const r = myRole()!;
      if (RANK[b.role as Role] > RANK[r]) return go(fail(route, 403, 'role_above_own', `You can't invite someone with a role above your own (${r}).`));
      const n = ++s.seq;
      const token = `${s.workspace.id}.secret${n}${Math.random().toString(36).slice(2, 10)}`;
      const days = Number(b.expires_in_days ?? 7);
      const inv: MockInvite = { id: `inv-${n}`, token, role: String(b.role), email: (b.email as string | null) ?? null, note: (b.note as string | null) ?? null, created_by_name: me.name ?? me.email, created_at: NOW, expires_at: new Date(Date.parse(NOW) + days * 86400_000).toISOString(), state: 'open' };
      s.invites.unshift(inv);
      return go(reply(route, { id: inv.id, link: `founderos://join/${token}`, expires_at: inv.expires_at }, 201));
    }
    if (sub === '/invites' && method === 'GET') {
      return go(need(route, 'manager') ?? reply(route, { items: s.invites.map((i) => ({ id: i.id, role: i.role, email_masked: i.email ? mask(i.email) : null, note: i.note, created_by_name: i.created_by_name, created_at: i.created_at, expires_at: i.expires_at, state: i.state })), next_cursor: null }));
    }
    if (sub.startsWith('/invites/') && method === 'DELETE') {
      const inv = s.invites.find((i) => i.id === id(`${P}/invites/`));
      if (!inv) return go(fail(route, 404, 'not_found', 'Not found.'));
      if (inv.state === 'used') return go(fail(route, 409, 'invite_used', 'This invite was already used. Remove the member instead.'));
      inv.state = 'revoked';
      return go(noContent(route));
    }
    // ---- security ----
    const mine = () => s.sessions.filter((x) => x.user_id === me.id);
    if (sub === '/security/sessions' && method === 'GET') {
      return go(reply(route, { items: mine().map((x) => ({ id: x.id, current: x.id === sessionId, device: x.device, browser: x.browser, ip: x.ip, created_at: x.created_at, last_active_at: x.last_active_at, expires_at: x.expires_at })), next_cursor: null }));
    }
    if (sub.startsWith('/security/sessions/') && method === 'DELETE') {
      const sid = id(`${P}/security/sessions/`);
      if (sid === sessionId) return go(fail(route, 409, 'current_session', "This is the session you're using. Sign out instead."));
      const x = mine().find((y) => y.id === sid);
      if (!x) return go(fail(route, 404, 'not_found', 'Not found.'));
      s.sessions = s.sessions.filter((y) => y !== x);
      return go(noContent(route));
    }
    if (sub === '/security/sessions/revoke-others' && method === 'POST') {
      const before = s.sessions.length;
      s.sessions = s.sessions.filter((y) => y.user_id !== me.id || y.id === sessionId);
      return go(reply(route, { revoked: before - s.sessions.length }));
    }
    if (sub === '/security/sign-out-everywhere' && method === 'POST') {
      s.sessions = s.sessions.filter((y) => y.user_id !== me.id);
      return go(noContent(route));
    }
    if (sub === '/security/password' && method === 'POST') {
      if (b.current_password !== 'Correct-Horse-Battery') return go(fail(route, 401, 'wrong_password', 'The current password is wrong.'));
      return go(noContent(route));
    }
    // ---- appearance ----
    if (sub === '/appearance') {
      if (method === 'GET') {
        if (!s.appearance) {
          const c = route.request().headers()['cookie']?.match(/(?:^|; )fos-appearance=([^;]*)/);
          let fromCookie: SettingsState['appearance'];
          try {
            fromCookie = c?.[1] ? JSON.parse(decodeURIComponent(c[1])) : null;
          } catch {
            fromCookie = null;
          }
          const a = (fromCookie ?? {}) as Record<string, string>;
          s.appearance = { ground: a.ground === 'auto' ? 'system' : (a.ground ?? 'system'), accent: a.accent ?? 'ice', transparency: a.transparency ?? 'auto', motion: a.motion ?? 'auto' };
        }
        return go(reply(route, s.appearance));
      }
      if (method === 'PUT') {
        s.appearance = b as SettingsState['appearance'];
        return go(reply(route, s.appearance, 200, { 'set-cookie': `fos-appearance=${encodeURIComponent(JSON.stringify(b))}; Path=/; SameSite=Lax` }));
      }
    }
    // ---- modules ----
    if (sub === '/modules' && method === 'GET') return go(reply(route, { items: MODULES.map((m) => ({ module: m, enabled: LOCKED.has(m) || s.modules[m] !== false, locked: LOCKED.has(m) })) }));
    if (sub.startsWith('/modules/') && method === 'PUT') {
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      const m = id(`${P}/modules/`);
      if (!MODULES.includes(m)) return go(fail(route, 404, 'not_found', 'Not found.'));
      if (LOCKED.has(m)) return go(fail(route, 409, 'module_locked', 'Home, Settings and Connections are always on.'));
      s.modules[m] = !!b.enabled;
      return go(reply(route, { module: m, enabled: !!b.enabled, locked: false }));
    }
    // ---- departments ----
    if (sub === '/departments' && method === 'GET') return go(reply(route, { items: [...s.departments].sort((x, y) => x.position - y.position) }));
    if (sub === '/departments' && method === 'POST') {
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      const name = String(b.name ?? '').trim();
      const slug = slugify(name);
      if (s.departments.some((d) => d.slug === slug)) return go(fail(route, 409, 'slug_taken', `A department called "${name}" already exists.`));
      const d: MockDept = { id: `dept-${++s.seq}`, name, slug, tagline: (b.tagline as string | null) ?? null, colour_token: (b.colour_token as string) ?? null, position: s.departments.length, refs: 0 };
      s.departments.push(d);
      return go(reply(route, d, 201));
    }
    if (sub === '/departments/reorder' && method === 'POST') {
      const ids = (b.ids as string[]) ?? [];
      ids.forEach((x, i) => {
        const d = s.departments.find((y) => y.id === x);
        if (d) d.position = i;
      });
      return go(reply(route, { items: [...s.departments].sort((x, y) => x.position - y.position) }));
    }
    if (sub.startsWith('/departments/')) {
      const d = s.departments.find((y) => y.id === id(`${P}/departments/`));
      if (!d) return go(fail(route, 404, 'not_found', 'Not found.'));
      if (method === 'PATCH') {
        Object.assign(d, Object.fromEntries(Object.entries(b).filter(([k]) => ['name', 'tagline', 'colour_token'].includes(k))));
        return go(reply(route, d));
      }
      if (method === 'DELETE') {
        if (d.refs > 0) return go(fail(route, 409, 'department_referenced', `Move its ${d.refs} agents first.`));
        if (!b.confirm) return go(fail(route, 412, 'confirm_required', `Delete the ${d.name} department? This can't be undone.`));
        s.departments = s.departments.filter((y) => y !== d);
        return go(noContent(route));
      }
    }
    // ---- models ----
    if (sub === '/models' && method === 'GET') return go(reply(route, view.models()));
    if (sub === '/models' && method === 'PUT') {
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      const avail = view.models().available;
      for (const r of ['agent', 'router', 'deep', 'cheap'] as const) {
        const v = b[`model_${r}`] as string | null | undefined;
        if (avail && v && !avail.includes(v)) return go(fail(route, 422, 'model_unknown', `The provider doesn't offer ${v}. Pick one from its list.`, { detail: { role: r, available: avail } }));
      }
      s.models = { provider: String(b.provider ?? 'install'), agent: (b.model_agent as string) ?? null, router: (b.model_router as string) ?? null, deep: (b.model_deep as string) ?? null, cheap: (b.model_cheap as string) ?? null };
      return go(reply(route, view.models()));
    }
    // ---- onboarding ----
    const order = ['workspace', 'profile', 'departments', 'connections', 'team', 'done'];
    if (sub === '/onboarding' && method === 'GET') return go(reply(route, view.onboarding()));
    if (sub === '/onboarding/step' && method === 'POST') {
      const denied = need(route, 'owner');
      if (denied) return go(denied);
      const i = order.indexOf(String(b.step));
      const cur = order.indexOf(s.onboarding.step);
      if (i > cur) return go(fail(route, 409, 'onboarding_order', `Finish the ${s.onboarding.step} step first.`));
      if (i < cur) s.onboarding.step = String(b.step);
      else {
        s.onboarding.skipped = s.onboarding.skipped.filter((x) => x !== b.step);
        if (b.skip) s.onboarding.skipped.push(String(b.step));
        s.onboarding.step = order[i + 1]!;
      }
      return go(reply(route, view.onboarding()));
    }
    if (sub === '/onboarding/scan' && method === 'POST') {
      const needs = opts.needs ?? { gmail: false, llm: false };
      if (!needs.gmail) return go(fail(route, 503, 'not_configured', 'Gmail is not set up.', { setup: '/connections#gmail' }));
      if (!needs.llm) return go(fail(route, 503, 'not_configured', 'The model is not set up.', { setup: '/connections#llm' }));
      if (!b.confirm) return go(fail(route, 412, 'confirm_required', 'Reading your recent Gmail and building the profile costs about $0.01 in model spend.', { detail: { estimate_cents: 0.9 } }));
      s.onboarding.scan_state = 'running';
      return go(reply(route, { job_id: 'job-scan' }, 202));
    }
    if (sub === '/onboarding/scan/stream' && method === 'GET') {
      s.onboarding.scan_state = 'ready';
      s.onboarding.profile_draft = GMAIL_DRAFT;
      const events = [
        `event: scan.progress\ndata: ${JSON.stringify({ read: 0, total: null })}\n\n`,
        `event: scan.progress\ndata: ${JSON.stringify({ read: 214, total: 214 })}\n\n`,
        `event: scan.progress\ndata: ${JSON.stringify({ read: 214, total: 214, phase: 'Building your profile' })}\n\n`,
        `event: scan.profile_ready\ndata: ${JSON.stringify({ draft: GMAIL_DRAFT })}\n\n`,
      ].join('');
      await route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'text/event-stream' }, body: `retry: 3600000\n\n${events}` });
      return true;
    }
    if (sub === '/onboarding/profile' && method === 'PUT') {
      s.profile.business_profile = b.business_profile as BusinessProfile;
      s.profile.profile_source = s.onboarding.profile_draft ? 'gmail' : 'manual';
      s.profile.profile_confirmed_at = NOW;
      return go(reply(route, view.profile()));
    }
    if (sub === '/onboarding/complete' && method === 'POST') {
      s.onboarding.step = 'done';
      s.onboarding.completed_at = NOW;
      return go(noContent(route));
    }
    // ---- setup ----
    if (sub === '/setup' && method === 'GET') return go(reply(route, setupView(s)));
    if (sub.startsWith('/setup/steps/')) {
      const sid = id(`${P}/setup/steps/`);
      const st = STEPS.find((x) => x.id === sid);
      if (!st) return go(fail(route, 404, 'not_found', 'Not found.'));
      const denied = need(route, 'admin');
      if (denied) return go(denied);
      if (st.kind === 'auto') return go(fail(route, 409, 'auto_step', 'This step checks itself.'));
      if (method === 'POST') s.marks.add(sid);
      else s.marks.delete(sid);
      return go(noContent(route));
    }
    // ---- danger zone ----
    if (sub === '/danger/leave' && method === 'POST') {
      const owners = s.members.filter((m) => m.role === 'owner').length;
      if (myRole() === 'owner' && owners <= 1) return go(fail(route, 409, 'last_owner', 'A workspace needs an owner. Transfer ownership before you leave.'));
      if (!b.confirm) return go(fail(route, 412, 'confirm_required', `Leave ${s.workspace.name}? You lose access now and need a new invite to come back.`));
      s.members = s.members.filter((m) => m.user_id !== me.id);
      return go(noContent(route));
    }
    if (sub === '/danger/transfer-ownership' && method === 'POST') {
      const denied = need(route, 'owner');
      if (denied) return go(denied);
      const t = s.members.find((m) => m.user_id === b.user_id);
      if (!t) return go(fail(route, 404, 'not_found', 'Not found.'));
      if (!b.confirm) return go(fail(route, 412, 'confirm_required', `Make ${t.name} the owner? You become an admin and can't undo this yourself.`));
      t.role = 'owner';
      const mine2 = s.members.find((m) => m.user_id === me.id);
      if (mine2) mine2.role = 'admin';
      return go(noContent(route));
    }
    if (sub === '/danger/delete-workspace' && method === 'POST') {
      const denied = need(route, 'owner');
      if (denied) return go(denied);
      if (!b.confirm) {
        const detail = { counts: [{ noun: 'agents', count: 3 }, { noun: 'threads', count: 12 }, { noun: 'files', count: 41 }], external: ['the MIOSA computers tagged with this workspace', 'the OptimalEngine workspace'], slug: s.workspace.slug };
        return go(fail(route, 412, 'confirm_required', `Delete ${s.workspace.name} for everyone? This can't be undone. It deletes 3 agents, 12 threads, 41 files.`, { detail }));
      }
      if (b.confirm_slug !== s.workspace.slug) return go(fail(route, 400, 'confirm_mismatch', "Type the workspace's slug exactly to confirm."));
      s.deleted = true;
      return go(reply(route, { job_id: 'job-teardown' }, 202));
    }
    return false;
  };
}
