// The browser_local host (C §3.10 tier 2, C-52): Electron only, local
// operator mode only, never shareable. Each canvas window gets its own
// WebContentsView from S's createLocalBrowserView (the persist:fos-local-
// browser partition, sandboxed, no preload, no node, http and https only,
// FounderOS's own origins cancelled, popups in the same view or the system
// browser). C decides only where it shows: one native view is live at a time,
// at the frame's bounds; every other is detached and its frame shows a
// capture taken at most every 2 s.

import type { BrowserWindow, WebContentsView } from "electron";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import { asFrameRect, captureDue, isWindowId, liveBounds } from "./bounds";

export const BROWSER_VIEW_CHANNELS = [
  "fos:browser-view:open",
  "fos:browser-view:bounds",
  "fos:browser-view:hide",
  "fos:browser-view:capture",
  "fos:browser-view:close",
] as const;

type Entry = { view: WebContentsView; lastCapture?: number; capture?: string };

export type HostDeps = {
  isOperator: (event: SenderEventLike, workspace: string | null) => Promise<boolean>;
  window: () => BrowserWindow | null;
  now?: () => number;
  /** S's createLocalBrowserView and navigateLocalBrowserView (security/browser-local-main.ts), passed in by operator/setup.ts. */
  create: () => WebContentsView;
  navigate: (view: WebContentsView, url: unknown) => boolean;
};

const OPERATOR_ONLY = "The local browser runs only in the desktop app on the owner's Mac.";
/** How long a yes from the operator check stands for the browser view's calls. */
export const OPERATOR_TTL_MS = 2000;

export function registerBrowserView(ipc: TrustedIpc, deps: HostDeps): { views: Map<string, Entry>; live: () => string | null } {
  const views = new Map<string, Entry>();
  let live: string | null = null;
  const now = deps.now ?? Date.now;
  const { create, navigate } = deps;

  const payload = (p: unknown) => (p && typeof p === "object" ? (p as Record<string, unknown>) : {});
  const ws = (p: Record<string, unknown>) => (typeof p.workspace === "string" ? p.workspace : null);
  // The page reports bounds every frame it changes: a yes is kept for OPERATOR_TTL_MS per workspace, so the
  // check doesn't ask Go dozens of times a second (which spends its per-IP burst and gets 429s). A no is never kept.
  const okUntil = new Map<string, number>();
  const operator = async (event: SenderEventLike, workspace: string | null) => {
    const key = workspace ?? "";
    if ((okUntil.get(key) ?? 0) > now()) return true;
    const ok = await deps.isOperator(event, workspace);
    if (ok) okUntil.set(key, now() + OPERATOR_TTL_MS);
    else okUntil.delete(key);
    return ok;
  };
  const gate = async (event: SenderEventLike, p: Record<string, unknown>) => {
    if (!(await operator(event, ws(p)))) throw new Error(OPERATOR_ONLY);
    if (!isWindowId(p.windowId)) throw new Error("A browser view needs its window id.");
    return p.windowId as string;
  };
  const snapshot = async (e: Entry) => {
    try {
      const img = await e.view.webContents.capturePage();
      if (!img.isEmpty()) {
        e.capture = img.toDataURL();
        e.lastCapture = now();
      }
    } catch {
      // A view that is closing has nothing to picture; the frame keeps its last capture.
    }
  };
  const detach = (id: string) => {
    const e = views.get(id);
    const win = deps.window();
    if (e && win && !win.isDestroyed()) win.contentView.removeChildView(e.view);
    if (live === id) live = null;
  };

  ipc.handle("fos:browser-view:open", async (event, raw) => {
    const p = payload(raw);
    const id = await gate(event, p);
    let e = views.get(id);
    if (!e) {
      e = { view: create() };
      views.set(id, e);
    }
    if (!navigate(e.view, p.url)) return { ok: false, reason: "refused" };
    return { ok: true };
  });

  ipc.handle("fos:browser-view:bounds", async (event, raw) => {
    const p = payload(raw);
    const id = await gate(event, p);
    const e = views.get(id);
    const win = deps.window();
    if (!e || !win || win.isDestroyed()) return { live: false };
    const [width, height] = win.getContentSize();
    const b = liveBounds({ rect: asFrameRect(p.rect), zoom: Number(p.zoom), focused: p.focused === true, dragging: p.dragging === true }, { width, height });
    if (!b) {
      // Leaving the screen: picture it first, while it is still attached (a detached view paints nothing).
      if (live === id) await snapshot(e);
      detach(id);
      return { live: false };
    }
    // One native view live at a time.
    if (live && live !== id) detach(live);
    if (live !== id) win.contentView.addChildView(e.view);
    e.view.setBounds(b);
    live = id;
    return { live: true, bounds: b };
  });

  ipc.handle("fos:browser-view:hide", async (event, raw) => {
    const id = await gate(event, payload(raw));
    const e = views.get(id);
    if (e && live === id) await snapshot(e);
    detach(id);
    return { live: false };
  });

  ipc.handle("fos:browser-view:capture", async (event, raw) => {
    const id = await gate(event, payload(raw));
    const e = views.get(id);
    if (!e) return null;
    // A fresh picture at most every 2 s, and only of a view on screen (a detached one paints nothing): a hidden
    // view keeps the picture taken as it left.
    if (live === id && captureDue(e.lastCapture, now())) await snapshot(e);
    if (!e.capture) return null;
    const size = e.view.getBounds();
    return { url: e.capture, w: size.width, h: size.height };
  });

  ipc.handle("fos:browser-view:close", async (event, raw) => {
    const id = await gate(event, payload(raw));
    const e = views.get(id);
    if (!e) return { ok: true };
    detach(id);
    views.delete(id);
    if (!e.view.webContents.isDestroyed()) e.view.webContents.close();
    return { ok: true };
  });

  return { views, live: () => live };
}
