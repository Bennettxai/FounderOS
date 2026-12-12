// The BusinessOS desktop window and the Canopy window (W13-08, W13 §4.1
// Open, §4.4 Open). One of each, opened or focused from FounderOS through
// window.fos.openDesktop and window.fos.openCanopy, in the default session,
// so the FounderOS sign-in carries over (same host, same cookies).
//
// - Desktop: the desktop preload (preload/desktop.ts: window.electron.terminal
//   only), sandboxed, navigation and redirects locked to the desktop origin,
//   links out only to https: in the system browser, and <webview> on for the
//   desktop's Browser app with each one hardened before it attaches.
// - Canopy: no preload, sandboxed, locked to <API origin>/canopy/, links out
//   only to https:. Its requests carry the operator header (operator.ts),
//   because /canopy is on the API origin.

import { BrowserWindow, shell, type WebContents } from "electron";
import path from "path";
import { openExternalSafely } from "./ipc/open-external";
import { installContentsGuards, webviewEmbedders } from "./window";
import {
  canopyUrl,
  canopyWindowOptions,
  desktopOrigin,
  desktopUrl,
  desktopWindowOptions,
  hardenWebview,
  isCanopyUrl,
  isDesktopUrl,
  isHttpsUrl,
  isSimpleId,
} from "./desktop-urls";
import type { TrustedIpc } from "./ipc/sender";
import type { DesktopSender } from "./ipc/sender";

export const DESKTOP_PRELOAD_PATH = path.join(__dirname, "../preload/desktop.js");

let desktopWindow: BrowserWindow | null = null;
let canopyWindow: BrowserWindow | null = null;

function reveal(win: BrowserWindow): void {
  if (process.env.FOS_HIDE_WINDOW === "1") return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openOutside(url: string): void {
  if (!isHttpsUrl(url)) {
    console.warn("[window] refused to open outside the app (https only):", url.slice(0, 200));
    return;
  }
  void openExternalSafely(url, (u) => shell.openExternal(u));
}

function lock(contents: WebContents, allowed: (url: string) => boolean, name: string): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (!allowed(url)) openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (allowed(url)) return;
    event.preventDefault();
    console.warn(`[window] ${name}: blocked navigation to`, url.slice(0, 200));
    openOutside(url);
  });
  contents.on("will-redirect", (event, url) => {
    if (allowed(url)) return;
    event.preventDefault();
    console.warn(`[window] ${name}: blocked redirect to`, url.slice(0, 200));
  });
}

// What each window was created with, for the Electron tests (main-process
// diagnostics; no page can read it).
const created: { desktop: { id: number; preload: string | null; sandbox: boolean } | null; canopy: { id: number; preload: string | null; sandbox: boolean } | null } = {
  desktop: null,
  canopy: null,
};
export function w13WindowOptions() {
  return { ...created };
}

export function getDesktopWindow(): BrowserWindow | null {
  return desktopWindow && !desktopWindow.isDestroyed() ? desktopWindow : null;
}

export function getCanopyWindow(): BrowserWindow | null {
  return canopyWindow && !canopyWindow.isDestroyed() ? canopyWindow : null;
}

// For the sender check's one allowance (ipc/sender.ts).
export const desktopSender: DesktopSender = {
  origin: () => desktopOrigin(),
  isDesktopContents: (sender) => {
    const w = getDesktopWindow();
    return !!w && sender === w.webContents;
  },
};

// Open the desktop on a module window, or focus it (and move it to that
// module when one is named).
export async function openDesktop(module?: unknown, app?: unknown): Promise<void> {
  const origin = desktopOrigin();
  const url = desktopUrl(origin, module, app);
  const named = isSimpleId(module) || isSimpleId(app);
  const existing = getDesktopWindow();
  if (existing) {
    if (named) await existing.loadURL(url);
    reveal(existing);
    return;
  }
  installContentsGuards();
  const options = desktopWindowOptions(DESKTOP_PRELOAD_PATH);
  const win = new BrowserWindow(options);
  desktopWindow = win;
  created.desktop = { id: win.id, preload: options.webPreferences.preload, sandbox: options.webPreferences.sandbox };
  webviewEmbedders.add(win.webContents);
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!hardenWebview(webPreferences as unknown as Record<string, unknown>, params)) {
      event.preventDefault();
      console.warn("[window] desktop: refused a <webview> that isn't https");
    }
  });
  lock(win.webContents, (u) => isDesktopUrl(origin, u), "desktop");
  win.once("ready-to-show", () => reveal(win));
  win.on("closed", () => {
    if (desktopWindow === win) desktopWindow = null;
  });
  try {
    await win.loadURL(url);
  } catch {
    win.destroy();
    throw new Error(`The desktop isn't answering at ${origin}. Build it with make fos-desktop; the FounderOS server serves it.`);
  }
}

// Open Canopy for a workspace, or focus it.
export async function openCanopy(apiOrigin: string, workspaceId: unknown): Promise<void> {
  const url = canopyUrl(apiOrigin, String(workspaceId ?? ""));
  const existing = getCanopyWindow();
  if (existing) {
    if (!existing.webContents.getURL().includes(`ws=${String(workspaceId).toLowerCase()}`)) await existing.loadURL(url);
    reveal(existing);
    return;
  }
  installContentsGuards();
  const options = canopyWindowOptions();
  const win = new BrowserWindow(options);
  canopyWindow = win;
  created.canopy = { id: win.id, preload: (options.webPreferences as { preload?: string }).preload ?? null, sandbox: options.webPreferences.sandbox };
  lock(win.webContents, (u) => isCanopyUrl(apiOrigin, u), "canopy");
  win.once("ready-to-show", () => reveal(win));
  win.on("closed", () => {
    if (canopyWindow === win) canopyWindow = null;
  });
  try {
    await win.loadURL(url);
  } catch {
    win.destroy();
    throw new Error("Canopy isn't answering on this Mac's FounderOS server.");
  }
}

export function setupDesktopWindowHandlers(ipc: TrustedIpc, apiOrigin: () => string): void {
  ipc.handle("fos:open-desktop", async (_event, raw) => {
    const p = (raw && typeof raw === "object" ? raw : {}) as { module?: unknown; app?: unknown };
    await openDesktop(p.module, p.app);
  });
  ipc.handle("fos:open-canopy", async (_event, raw) => {
    const p = (raw && typeof raw === "object" ? raw : {}) as { workspaceId?: unknown };
    await openCanopy(apiOrigin(), p.workspaceId);
  });
}
