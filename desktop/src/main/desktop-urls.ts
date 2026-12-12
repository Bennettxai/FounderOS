// Where the BusinessOS desktop window and the Canopy window load from, and
// which URLs each may stay on (W13-08). Plain data, no electron import, so
// the tests run under plain Node.
//
// - The desktop: http://127.0.0.1:<FOS_DESKTOP_PORT, default 5273>/window,
//   served by the Go server's second listener (desktophost). Deep links name
//   one module window (?open=) and one app (?app=), each a simple id; the
//   desktop checks them against its own registry and ignores anything else.
// - Canopy: <API origin>/canopy/?ws=<workspace uuid>, the Go proxy's SPA.

import { urlOrigin } from "./web-target";

export const DEFAULT_DESKTOP_PORT = 5273;
const SIMPLE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function desktopOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.FOS_DESKTOP_PORT?.trim();
  const port = raw && /^\d{1,5}$/.test(raw) && Number(raw) > 0 && Number(raw) < 65536 ? Number(raw) : DEFAULT_DESKTOP_PORT;
  return `http://127.0.0.1:${port}`;
}

export function isSimpleId(v: unknown): v is string {
  return typeof v === "string" && SIMPLE_ID.test(v);
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

// The desktop's deep link. A module or app that isn't a simple id is left
// out, not passed through.
export function desktopUrl(origin: string, module?: unknown, app?: unknown): string {
  const u = new URL("/window", origin);
  if (isSimpleId(module)) u.searchParams.set("open", module);
  if (isSimpleId(app)) u.searchParams.set("app", app);
  return u.href;
}

export function isDesktopUrl(origin: string, url: string): boolean {
  const o = urlOrigin(url);
  return o !== "" && o === origin;
}

export function canopyUrl(apiOrigin: string, workspaceId: string): string {
  if (!isUuid(workspaceId)) throw new Error("Canopy opens for one workspace: pass its id.");
  const u = new URL("/canopy/", apiOrigin);
  u.searchParams.set("ws", workspaceId.toLowerCase());
  return u.href;
}

// The Canopy window stays on <API origin>/canopy/ and below.
export function isCanopyUrl(apiOrigin: string, url: string): boolean {
  try {
    const u = new URL(url);
    if (`${u.protocol}//${u.host}` !== urlOrigin(apiOrigin)) return false;
    return u.pathname === "/canopy" || u.pathname.startsWith("/canopy/");
  } catch {
    return false;
  }
}

// Links leave either window only for https: (the system browser).
export function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

// The BrowserWindow options. Both are sandboxed with context isolation and
// no Node anywhere. The desktop window has the desktop preload (only
// window.electron.terminal) and <webview> on, for the desktop's Browser app
// (R04 §1.1); each <webview> attaches hardened (desktop-window.ts). The
// Canopy window has no preload and no <webview>.
export function desktopWindowOptions(preload: string) {
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "Desktop",
    show: false,
    backgroundColor: "#18191d",
    webPreferences: {
      preload,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
    },
  };
}

export function canopyWindowOptions() {
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "Canopy",
    show: false,
    backgroundColor: "#18191d",
    webPreferences: {
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
    },
  };
}

// What a <webview> in the desktop window attaches with: no preload, no
// Node, sandboxed, and only an https: page.
export function hardenWebview(webPreferences: Record<string, unknown>, params: { src?: string }): boolean {
  delete webPreferences.preload;
  delete webPreferences.preloadURL;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  return !params.src || params.src === "about:blank" || isHttpsUrl(params.src);
}
