import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId, useWorkspaceId } from '@/api/workspace';
import { apiError, reach } from './api-error';

/**
 * W13 (spec/v2/workstreams/W13-desktop-canopy.md §4.1, §4.4, §4.5): opening
 * BusinessOS's own desktop and Canopy from FounderOS, and This Mac's local
 * bridge. The Electron side is desktop/src/preload/fos-types.ts; the types
 * here mirror it, so web never imports from desktop/.
 *
 * - In Electron, main opens or focuses one window for each, in the same
 *   session, so the same sign-in carries over.
 * - In a browser, the desktop opens in a new tab on the desktop's own origin.
 *   Canopy never opens outside Electron: its terminals run as this Mac's user
 *   (D8, CR4), so the launcher explains instead.
 * - window.fos.local (This Mac's PTY and files) exists only in the FounderOS
 *   window, and main refuses every call unless local operator mode holds.
 */

type S = components['schemas'];
export type LocalOperator = S['LocalOperator'];
export type DesktopApps = S['DesktopApps'];
export type CanopyStatus = S['CanopyStatus'];
export type CanopyInstance = S['CanopyInstance'];

export interface FosLocalPty {
  available(): Promise<boolean>;
  create(o: { cols: number; rows: number; cwd?: string }): Promise<{ id: string }>;
  input(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  onData(cb: (e: { id: string; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; exitCode: number }) => void): () => void;
}

export interface FosLocalFsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

export type FosLocalRead = { text: string; etag: string; size: number } | { error: 'too_large' | 'binary'; size: number };
export type FosLocalWrite = { etag: string; size: number } | { error: 'file_changed'; currentEtag: string };

export interface FosLocalFs {
  root(): Promise<{ root: string; name: string }>;
  list(path: string): Promise<{ path: string; items: FosLocalFsEntry[] }>;
  read(path: string): Promise<FosLocalRead>;
  write(path: string, text: string, etag: string): Promise<FosLocalWrite>;
}

export interface FosLaunchBridge {
  openDesktop?: (module?: string, app?: string) => Promise<void>;
  openCanopy?: (workspaceId: string) => Promise<void>;
  local?: { pty: FosLocalPty; fs: FosLocalFs };
}

/** window.fos when the page runs in the FounderOS app, else null. */
export function fosBridge(): FosLaunchBridge | null {
  const b = (globalThis as { fos?: FosLaunchBridge }).fos;
  return b && typeof b === 'object' ? b : null;
}

/** True inside the FounderOS app (the preload's window.fos is there). */
export function inElectron(): boolean {
  return fosBridge() !== null;
}

/** This Mac's PTY and files, or null outside the FounderOS window. */
export function localBridge(): { pty: FosLocalPty; fs: FosLocalFs } | null {
  const l = fosBridge()?.local;
  return l && typeof l === 'object' && l.pty && l.fs ? l : null;
}

/** Below 600 px the launchers don't launch (W14 owns the phone, §4.5). */
export const PHONE_MAX = 599;
export function isPhoneWidth(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= PHONE_MAX;
}

/** Copy (W13 §4.4, §4.3). Exact strings; the tests read them. */
export const COPY = {
  canopyElsewhere: "Canopy runs on this Mac's own shell, so it opens in the FounderOS app on this Mac.",
  thisMacElsewhere: "This Mac's terminal opens in the FounderOS app on this Mac.",
  phone: 'Open this on a larger screen.',
  desktopTerminalElsewhere: "The desktop's Terminal opens in the FounderOS app on this Mac.",
} as const;

// ---- local operator ----

export const OPERATOR_PATH = '/api/v1/fos/local/operator';
export const OPERATOR_KEY = ['local', 'operator'] as const;

const NOT_OPERATOR: LocalOperator = { operator: false, reason: 'not_electron' };

/**
 * GET /fos/local/operator. Electron main adds X-FOS-Operator to this request
 * (page script never holds it), so a browser tab always reads false. A
 * failed or missing route reads false too: nothing local shows on a guess.
 */
export async function fetchOperator(): Promise<LocalOperator> {
  try {
    const { data, response } = await reach(() => api.GET('/api/v1/fos/local/operator', {}));
    if (!response.ok || !data || typeof data.operator !== 'boolean') return NOT_OPERATOR;
    return { operator: data.operator, reason: data.reason };
  } catch {
    return NOT_OPERATOR;
  }
}

export const operatorQuery = queryOptions({ queryKey: OPERATOR_KEY, queryFn: fetchOperator, retry: false, staleTime: 60_000 });

/**
 * Local operator mode for this window: only asked inside the FounderOS app
 * (a browser can never be the operator, so it sends nothing).
 */
export function useLocalOperator(): { operator: boolean; reason: LocalOperator['reason'] | null; pending: boolean } {
  const electron = inElectron();
  const q = useQuery({ ...operatorQuery, enabled: electron });
  if (!electron) return { operator: false, reason: 'not_electron', pending: false };
  return { operator: q.data?.operator === true && localBridge() !== null, reason: q.data?.reason ?? null, pending: q.isPending };
}

// ---- the desktop ----

export const DESKTOP_APPS_PATH = '/api/v1/fos/desktop/apps';
export const DESKTOP_APPS_KEY = ['desktop', 'apps'] as const;

export async function fetchDesktopApps(): Promise<DesktopApps> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/fos/desktop/apps', {}));
  if (!response.ok || !data) throw apiError(response.status, error, `Checking the desktop failed (HTTP ${response.status}).`);
  return data;
}

export const desktopAppsQuery = queryOptions({ queryKey: DESKTOP_APPS_KEY, queryFn: fetchDesktopApps, retry: false, staleTime: 30_000 });

/** A desktop deep link: `/window?open=<module>&app=<id>` on the desktop's origin. */
export function desktopUrl(base: string, module?: string, app?: string): string {
  const u = new URL(base);
  if (module) u.searchParams.set('open', module);
  if (app) u.searchParams.set('app', app);
  return u.toString();
}

const ID = /^[a-z][a-z0-9_-]{0,63}$/;

export type LaunchResult = { ok: true } | { ok: false; reason: string };

/**
 * Open BusinessOS's desktop (optionally on one module window). Electron asks
 * main; a browser opens a new tab on the URL the server reports. Only the
 * desktop itself, Terminal and Notes are deep-linked from FounderOS (D24).
 */
export async function openDesktop(
  module?: string,
  app?: string,
  deps: { fetchApps?: () => Promise<DesktopApps>; open?: (url: string) => void } = {},
): Promise<LaunchResult> {
  if (isPhoneWidth()) return { ok: false, reason: COPY.phone };
  if ((module && !ID.test(module)) || (app && !ID.test(app))) return { ok: false, reason: 'That desktop window name is not one the desktop knows.' };
  const b = fosBridge();
  if (b?.openDesktop) {
    try {
      await b.openDesktop(module, app);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : 'The desktop did not open.' };
    }
  }
  let apps: DesktopApps;
  try {
    apps = await (deps.fetchApps ?? fetchDesktopApps)();
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'Checking the desktop failed.' };
  }
  if (!apps.available || !apps.url) return { ok: false, reason: apps.reason ?? 'The desktop is not running on this server.' };
  (deps.open ?? ((u: string) => void window.open(u, '_blank', 'noopener')))(desktopUrl(apps.url, module, app));
  return { ok: true };
}

// ---- Canopy ----

export const CANOPY_STATUS_PATH = '/api/v1/fos/canopy/status';
export const canopyKeys = { status: (ws: string | null) => ['canopy', 'status', ws] as const };

export async function fetchCanopyStatus(): Promise<CanopyStatus> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/fos/canopy/status', { params: { header: ws() } }));
  if (!response.ok || !data) throw apiError(response.status, error, `Checking Canopy failed (HTTP ${response.status}).`);
  return data;
}

export const canopyStatusQuery = (ws: string | null) =>
  queryOptions({ queryKey: canopyKeys.status(ws), queryFn: fetchCanopyStatus, retry: false, staleTime: 15_000 });

/** Canopy's state for this workspace; asked only inside the FounderOS app. */
export function useCanopyStatus(enabled = true) {
  const ws = useWorkspaceId();
  return useQuery({ ...canopyStatusQuery(ws), enabled: enabled && ws !== null && inElectron() });
}

/** The reason a Canopy that isn't ready shows (plain words when the server gave none). */
export function canopyReason(s: Pick<CanopyStatus, 'state' | 'reason'>): string {
  if (s.reason) return s.reason;
  switch (s.state) {
    case 'ready':
      return 'Canopy is ready.';
    case 'starting':
      return 'Canopy is starting.';
    case 'not_set_up':
      return 'Canopy is not set up in this workspace yet.';
    case 'not_installed':
      return 'Canopy is not installed on this Mac.';
    case 'other_workspace':
      return 'Another of your workspaces holds this Mac\'s Canopy.';
    case 'error':
      return 'Canopy reported an error.';
    default:
      return COPY.canopyElsewhere;
  }
}

/**
 * Open Canopy for workspaceId. Outside Electron, on a phone, or with a state
 * that isn't ready, it never opens and says why.
 */
export async function openCanopy(workspaceId: string | null, status: () => Promise<CanopyStatus> = fetchCanopyStatus): Promise<LaunchResult & { state?: CanopyStatus['state'] }> {
  if (isPhoneWidth()) return { ok: false, reason: COPY.phone };
  const b = fosBridge();
  if (!b?.openCanopy || !workspaceId) return { ok: false, reason: COPY.canopyElsewhere };
  let s: CanopyStatus;
  try {
    s = await status();
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'Checking Canopy failed.' };
  }
  if (s.state !== 'ready') return { ok: false, reason: canopyReason(s), state: s.state };
  try {
    await b.openCanopy(workspaceId);
    return { ok: true, state: s.state };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'Canopy did not open.', state: s.state };
  }
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

function idemKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** POST /fos/canopy/instance: attach this Mac's Canopy to this workspace (owner, operator). */
export async function attachCanopy(): Promise<CanopyInstance> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/fos/canopy/instance', { params: { header: { ...ws(), 'Idempotency-Key': idemKey() } } }));
  if (!response.ok || !data) throw apiError(response.status, error, `Setting up Canopy failed (HTTP ${response.status}).`);
  return data;
}

/** DELETE /fos/canopy/instance: detach (Canopy's own data stays). */
export async function detachCanopy(): Promise<void> {
  const { error, response } = await reach(() => api.DELETE('/api/v1/fos/canopy/instance', { params: { header: ws() } }));
  if (!response.ok) throw apiError(response.status, error, `Detaching Canopy failed (HTTP ${response.status}).`);
}
