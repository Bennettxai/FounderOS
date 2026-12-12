// The Electron side of the local browser view (S-E-01 to S-E-03). The rules
// themselves are browser-local.ts; this file applies them to the real
// partition and makes the views C's browser_local host (C-52,
// desktop/src/main/browser-view/) shows.
//
// What C calls:
// - createLocalBrowserView(): a WebContentsView on persist:fos-local-browser
//   with S's preferences and guards, never on the app's session. C sizes,
//   attaches, hides and captures it.
// - navigateLocalBrowserView(view, url): the address bar's load, http: and
//   https: only.
// - clearLocalBrowserPartition(): Settings' "Clear local browser data"
//   (also on IPC as fos:browser-local:clear-data, operator only).
//
// installLocalBrowserPartition runs once at start-up (index.ts), so the
// partition is hardened before any view exists.

import { BrowserWindow, WebContentsView, session, shell, type Session, type WebContents } from "electron";
import { openExternalSafely } from "../ipc/open-external";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import {
  LOCAL_BROWSER_PARTITION,
  clearLocalBrowserData,
  guardLocalBrowserContents,
  installLocalBrowserSession,
  localBrowserWebPreferences,
  navigateLocalBrowser,
  type FounderOSTargets,
  type LocalBrowserEvent,
  type LocalBrowserSessionLike,
} from "./browser-local";

// The last 200 decisions, for the Electron tests (through main's diagnostics
// global, which no page can reach). Redacted URLs only.
const events: LocalBrowserEvent[] = [];
function record(e: LocalBrowserEvent): void {
  events.push(e);
  if (events.length > 200) events.shift();
}

let installed = false;

export function localBrowserSession(): Session {
  return session.fromPartition(LOCAL_BROWSER_PARTITION);
}

function isVisibleHost(wc: unknown): boolean {
  const contents = wc as WebContents | null;
  if (!contents || contents.isDestroyed()) return false;
  // A WebContentsView's contents has no BrowserWindow of its own: find the
  // window whose content view holds it.
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    if (win.contentView.children.some((v) => (v as WebContentsView).webContents?.id === contents.id)) return true;
  }
  return false;
}

// Hardens the partition (idempotent). `targets` is read on every request,
// so it follows a server address saved at run time.
export function installLocalBrowserPartition(targets: () => FounderOSTargets): void {
  if (installed) return;
  installed = true;
  installLocalBrowserSession(localBrowserSession() as unknown as LocalBrowserSessionLike, {
    targets,
    hostVisible: isVisibleHost,
    hidden: () => process.env.FOS_HIDE_WINDOW === "1",
    record,
  });
}

// A new local browser view. Its contents are on the partition, with S's
// preferences and guards; C owns everything about where it is shown.
export function createLocalBrowserView(): WebContentsView {
  if (!installed) throw new Error("installLocalBrowserPartition must run before a local browser view is made");
  const view = new WebContentsView({ webPreferences: localBrowserWebPreferences() });
  if (view.webContents.session !== localBrowserSession()) {
    view.webContents.close();
    throw new Error("local browser view is not on its own partition");
  }
  guardLocalBrowserContents(view.webContents as never, {
    openOutside: (url) => void openExternalSafely(url, (u) => shell.openExternal(u)),
    record,
  });
  return view;
}

export function navigateLocalBrowserView(view: WebContentsView, url: unknown): boolean {
  const ok = navigateLocalBrowser(view.webContents, url);
  if (!ok) record({ kind: "navigation-refused", detail: typeof url === "string" ? url.split(":")[0] + ":" : "" });
  return ok;
}

export async function clearLocalBrowserPartition(): Promise<void> {
  await clearLocalBrowserData(localBrowserSession());
}

// window.fos.browserLocal.clearData() from Settings: the main frame of the
// FounderOS window (createTrustedIpc's sender check) and local operator
// mode, because the profile belongs to the owner's Mac.
export function registerLocalBrowserIpc(ipc: TrustedIpc, opts: { isOperator: (event: SenderEventLike, workspace: string | null) => Promise<boolean> }): void {
  ipc.handle("fos:browser-local:clear-data", async (event, payload) => {
    const workspace = typeof (payload as { workspace?: unknown } | null)?.workspace === "string" ? (payload as { workspace: string }).workspace : null;
    if (!(await opts.isOperator(event, workspace))) {
      throw new Error("The local browser belongs to the desktop app on the owner's Mac.");
    }
    await clearLocalBrowserPartition();
    return { ok: true };
  });
}

// Main-process test hooks (index.ts puts them on __fosMainDiagnostics).
const testViews = new Map<number, WebContentsView>();
export const localBrowserDiagnostics = {
  partition: LOCAL_BROWSER_PARTITION,
  events: (): LocalBrowserEvent[] => events.slice(),
  // A view as C would make it, loaded with `url` (not attached to a window).
  open: async (url: string): Promise<number> => {
    const view = createLocalBrowserView();
    testViews.set(view.webContents.id, view);
    if (!navigateLocalBrowserView(view, url)) throw new Error("refused");
    await new Promise<void>((resolve) => {
      if (!view.webContents.isLoading()) return resolve();
      view.webContents.once("did-stop-loading", () => resolve());
    });
    return view.webContents.id;
  },
  navigate: (id: number, url: string): boolean => {
    const view = testViews.get(id);
    return view ? navigateLocalBrowserView(view, url) : false;
  },
  close: (id: number): void => {
    testViews.get(id)?.webContents.close();
    testViews.delete(id);
  },
  clear: () => clearLocalBrowserPartition(),
};
