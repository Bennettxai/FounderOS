// FounderOS W13 (D24, CR5): which of the desktop's apps are shown, and the
// /window deep links.
//
// FounderOS serves this desktop behind its route firewall, which unmounts
// most upstream routes. An app whose routes aren't mounted would open broken,
// so FounderOS reports, per app, whether every route it calls is mounted
// (GET /api/v1/fos/desktop/apps, read from the server's own route table) and
// the desktop hides the rest. If that answer can't be read, the desktop fails
// closed: it shows only itself (its settings, folders and notes) and the
// Terminal, never an app FounderOS hasn't vouched for.
//
// This file is FounderOS's own. The upstream files it touches each carry a
// "FounderOS W13" mark: routes/window/+page.svelte, components/desktop/Dock.svelte
// and components/desktop/spotlight/spotlightSearch.ts.

import { get, writable, type Readable } from "svelte/store";
import { MODULE_WINDOWS } from "$lib/components/window/moduleWindowRegistry";

export const DESKTOP_APPS_PATH = "/api/v1/fos/desktop/apps";

/** Desktop windows that are not routes in moduleWindowRegistry. */
export const SHELL_APP_IDS = [
  "terminal",
  "notes",
  "files",
  "finder",
  "trash",
  "desktop-settings",
  "osa-apps",
] as const;

/** Parts of the desktop itself: no upstream route, always shown. */
const ALWAYS_SHOWN = new Set<string>(["desktop-settings", "folder"]);

/** What the desktop shows when FounderOS's answer can't be read. */
export const FAIL_CLOSED_SHOWN: ReadonlySet<string> = new Set(["terminal", "notes"]);

/** Every app id the desktop knows: the registry's module ids and the shell apps. */
export function knownAppIds(): string[] {
  return [...new Set([...Object.keys(MODULE_WINDOWS), ...SHELL_APP_IDS])].sort();
}

export function isKnownAppId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(MODULE_WINDOWS, id) || (SHELL_APP_IDS as readonly string[]).includes(id);
}

/**
 * The app a window module belongs to. Windows with an instance suffix map to
 * their app: a canvas note to `notes`, a folder to `folder`, a workspace or
 * deployed app to `apps`.
 */
export function appIdForModule(module: string): string {
  if (module.startsWith("canvas-note")) return "notes";
  if (module.startsWith("folder-")) return "folder";
  if (module.startsWith("workspace-app-") || module.startsWith("web-app-preview-")) return "apps";
  if (module.startsWith("osa-app-")) return "osa-apps";
  return module;
}

/**
 * Curation is on in the desktop build FounderOS serves (VITE_FOS_SAME_ORIGIN=1).
 * Upstream's own dev server and builds keep every app, as upstream had it.
 */
export const CURATED_BUILD = import.meta.env.VITE_FOS_SAME_ORIGIN === "1";

export interface DesktopAppsState {
  /** False: show everything (not FounderOS's build). */
  curated: boolean;
  /** True once FounderOS answered (or failed and the desktop closed down). */
  ready: boolean;
  /** The app ids that are shown. */
  shown: ReadonlySet<string>;
  /** Why the desktop is showing only itself and the Terminal, when it is. */
  failedClosed: string | null;
}

const initial: DesktopAppsState = { curated: CURATED_BUILD, ready: !CURATED_BUILD, shown: FAIL_CLOSED_SHOWN, failedClosed: null };
const state = writable<DesktopAppsState>(initial);

/** The shown-apps state. Until it is ready, the fail-closed set applies. */
export const desktopApps: Readable<DesktopAppsState> = { subscribe: state.subscribe };

export function isModuleShown(s: DesktopAppsState, module: string): boolean {
  if (!s.curated) return true;
  const id = appIdForModule(module);
  return ALWAYS_SHOWN.has(id) || s.shown.has(id);
}

/** For non-reactive callers (the Spotlight filter, the open gate). */
export function moduleShownNow(module: string): boolean {
  return isModuleShown(get(state), module);
}

interface AppsResponse {
  available?: unknown;
  apps?: unknown;
}

/** Parses the route's answer into the shown set. Throws on a shape it doesn't know. */
export function parseDesktopApps(body: unknown): Set<string> {
  const apps = (body as AppsResponse | null)?.apps;
  if (!Array.isArray(apps)) throw new Error("The desktop app list came back in a shape the desktop does not know.");
  const shown = new Set<string>();
  for (const a of apps) {
    const item = a as { id?: unknown; shown?: unknown };
    if (typeof item?.id === "string" && item.shown === true) shown.add(item.id);
  }
  return shown;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Reads GET /api/v1/fos/desktop/apps (same origin, with the session cookie). */
export async function loadDesktopApps(fetchImpl: FetchLike = fetch): Promise<DesktopAppsState> {
  const current = get(state);
  if (!current.curated) return current;
  let next: DesktopAppsState;
  try {
    const res = await fetchImpl(DESKTOP_APPS_PATH, { credentials: "include", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`FounderOS answered ${res.status} for the desktop app list.`);
    next = { curated: true, ready: true, shown: parseDesktopApps(await res.json()), failedClosed: null };
  } catch (err) {
    next = {
      curated: true,
      ready: true,
      shown: FAIL_CLOSED_SHOWN,
      failedClosed: err instanceof Error ? err.message : "The desktop app list could not be read.",
    };
  }
  state.set(next);
  return next;
}

/** Test hook. */
export function resetDesktopApps(s: DesktopAppsState = initial): void {
  state.set(s);
}

interface OpenableStore {
  openWindow: (module: string, options?: never) => unknown;
}

const gated = new WeakSet<object>();

/**
 * Makes the window store refuse to open a hidden app, whoever asks (the
 * dock, Spotlight, an icon, a keyboard shortcut, a message). Idempotent.
 */
export function installOpenGate(store: OpenableStore): void {
  if (gated.has(store)) return;
  gated.add(store);
  const open = store.openWindow.bind(store) as (module: string, options?: unknown) => unknown;
  (store as { openWindow: (module: string, options?: unknown) => unknown }).openWindow = (module, options) => {
    if (typeof module !== "string" || !moduleShownNow(module)) return undefined;
    return open(module, options);
  };
}

export interface DeepLink {
  /** A known app id to open (terminal, notes, a registry module), or null. */
  open: string | null;
  /** A workspace app id to open (?app=<id>), or null. */
  app: string | null;
}

const APP_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * ?open=<app id>&app=<workspace app id>, read once on load. open must be a
 * known app id; app must look like an id (the page then checks it against
 * the workspace's own app list). Anything else is ignored.
 */
export function parseDeepLink(search: string): DeepLink {
  const q = new URLSearchParams(search);
  const open = q.get("open");
  const app = q.get("app");
  return {
    open: open && isKnownAppId(open) ? open : null,
    app: app && APP_ID.test(app) ? app : null,
  };
}
