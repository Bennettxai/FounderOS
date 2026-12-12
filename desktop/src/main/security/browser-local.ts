// The local browser view's session and preferences (S-E-01 to S-E-03, S §6,
// THREAT-MODEL.md §8 E1 to E3).
//
// `browser_local` is a WebContentsView on the owner's Mac (C-52 hosts it in
// desktop/src/main/browser-view/). It must never act as FounderOS: the app's
// default session holds the FounderOS session cookie and carries main's
// X-FOS-Operator injector (W01-SEC-07a), so a page there could ask main to
// put the operator secret on a request to the terminal routes. So the view
// lives on its own persistent partition, with:
// - sandbox, context isolation, no Node, no preload, web security on (E1);
// - permission request, check, device and display-media handlers that deny
//   everything (E1);
// - every request to the API origin, the web app's origin, or a FounderOS
//   port on this Mac cancelled, and any X-FOS-Operator header dropped (E2);
// - navigation http: and https: only; window.open loads in the same view or,
//   for anything else, goes through W01-SEC-05f's openExternalSafely; a
//   download is written only where the owner picks in the native save
//   dialog (E3).
// Cookies persist across restarts (Q-S-3); clearLocalBrowserData wipes them.
//
// No electron import, so the unit tests run under plain Node. The Electron
// glue (the session itself, the view, the IPC) is browser-local-main.ts.

export const LOCAL_BROWSER_PARTITION = "persist:fos-local-browser";

// The preferences every local browser view is created with. A fresh object
// each call, so no caller can loosen a shared one. There is deliberately no
// `preload` key: nothing of FounderOS runs inside a page.
export function localBrowserWebPreferences(): {
  partition: string;
  sandbox: true;
  contextIsolation: true;
  nodeIntegration: false;
  nodeIntegrationInWorker: false;
  nodeIntegrationInSubFrames: false;
  webSecurity: true;
  allowRunningInsecureContent: false;
  webviewTag: false;
  experimentalFeatures: false;
  navigateOnDragDrop: false;
  safeDialogs: true;
  spellcheck: false;
} {
  return {
    partition: LOCAL_BROWSER_PARTITION,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    experimentalFeatures: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    spellcheck: false,
  };
}

// ---- What a page may load ---------------------------------------------------

// A URL exactly as it will be loaded: a string, not padded, no control
// characters, at most 8 KB.
function cleanUrl(url: unknown): url is string {
  return typeof url === "string" && url.length > 0 && url.length <= 8192 && url === url.trim() && !/[\u0000-\u001f\u007f]/.test(url);
}

function protocolOf(url: string): string {
  try {
    return new URL(url).protocol;
  } catch {
    return "";
  }
}

// The top-level page: http: and https: only (E3). file:, javascript:, data:,
// blob:, app:, about: (other than the blank start page, which isn't a
// navigation) and every custom scheme are refused.
export function isAllowedTopLevelUrl(url: unknown): url is string {
  if (!cleanUrl(url)) return false;
  const p = protocolOf(url);
  return p === "http:" || p === "https:";
}

// A subframe may also be about:blank, about:srcdoc, data: or blob:, which
// pages use for their own frames, but never file:, javascript: or a scheme
// that would hand the URL to another app on the Mac.
const SUBFRAME_PROTOCOLS = new Set(["http:", "https:", "about:", "data:", "blob:"]);
export function isAllowedSubframeUrl(url: unknown): url is string {
  return cleanUrl(url) && SUBFRAME_PROTOCOLS.has(protocolOf(url));
}

// ---- What a page may reach (E2) ----------------------------------------------

// The FounderOS stack's default ports on this Mac: the Go API (8801), the
// web dev server (5300), the BusinessOS desktop (5273), OptimalEngine
// (4200), the dev Postgres (25432) and Redis (26379). Cancelled on any
// loopback host even when nothing listens there, so a page can't probe them.
export const FOUNDEROS_DEFAULT_PORTS: readonly number[] = [8801, 5300, 5273, 4200, 25432, 26379];

export interface FounderOSTargets {
  // Origins (scheme://host[:port]) a page must never reach: the API, the web
  // app, the desktop, the engine, Canopy. On any host, not only this Mac's.
  origins: string[];
  // Ports a page must never reach on a loopback host, whatever the scheme.
  ports: number[];
}

// Builds the targets from the URLs main knows (empty or unparsable ones are
// skipped) plus the default ports. Each URL's port joins `ports` when its
// host is loopback.
export function founderOSTargets(urls: Array<string | null | undefined>, extraPorts: number[] = []): FounderOSTargets {
  const origins = new Set<string>();
  const ports = new Set<number>([...FOUNDEROS_DEFAULT_PORTS, ...extraPorts.filter(validPort)]);
  for (const raw of urls) {
    if (!raw) continue;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (!u.host) continue;
    const proto = u.protocol;
    origins.add(`${proto}//${u.host}`);
    // The socket twin of an http origin: ws: for http:, wss: for https:.
    if (proto === "http:") origins.add(`ws://${u.host}`);
    if (proto === "https:") origins.add(`wss://${u.host}`);
    const port = effectivePort(u);
    if (port && isLoopbackHostname(u.hostname)) ports.add(port);
  }
  return { origins: [...origins], ports: [...ports] };
}

function validPort(p: number): boolean {
  return Number.isInteger(p) && p > 0 && p < 65536;
}

function effectivePort(u: URL): number {
  if (u.port) return Number(u.port);
  if (u.protocol === "http:" || u.protocol === "ws:") return 80;
  if (u.protocol === "https:" || u.protocol === "wss:") return 443;
  return 0;
}

// localhost, *.localhost, 127.0.0.0/8, ::1, the unspecified addresses
// (Chromium has routed 0.0.0.0 to this Mac), and IPv4-mapped loopback. The
// WHATWG parser has already turned decimal and hex forms (2130706433,
// 0x7f000001) into dotted quads by the time this runs.
export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (/^127(\.\d{1,3}){3}$/.test(h) || h === "0.0.0.0") return true;
  if (h === "::1" || h === "::" || h === "0:0:0:0:0:0:0:1" || h === "0:0:0:0:0:0:0:0") return true;
  // ::ffff:127.0.0.1 is serialised by the parser as ::ffff:7f00:1.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mapped) return (parseInt(mapped[1]!, 16) >> 8) === 127;
  return /^::ffff:127(\.\d{1,3}){3}$/.test(h);
}

// Schemes a request from a page may use at all. Anything else (file:,
// app:, chrome:, a custom scheme) is cancelled before it starts.
const REQUEST_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:", "data:", "blob:"]);

// Whether onBeforeRequest cancels a request from the local browser (E2).
export function shouldCancelRequest(url: string, targets: FounderOSTargets): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (!REQUEST_PROTOCOLS.has(u.protocol)) return true;
  if (u.protocol === "data:" || u.protocol === "blob:") return false;
  if (targets.origins.includes(`${u.protocol}//${u.host}`)) return true;
  return isLoopbackHostname(u.hostname) && targets.ports.includes(effectivePort(u));
}

// The header main's injector sets on the app's own session (W01-SEC-07a).
// The local browser never carries it, even if a page tries to send it.
export const OPERATOR_HEADER_NAME = "x-fos-operator";

export function withoutOperatorHeader(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== OPERATOR_HEADER_NAME) out[k] = v;
  return out;
}

// ---- What happens on a window.open (E3) -----------------------------------

export type OpenDecision = { action: "same-view"; url: string } | { action: "outside"; url: string } | { action: "refuse" };

// http: and https: load in the same view; anything else goes to
// openExternalSafely, which opens only https: and mailto: in another app and
// refuses the rest; unclean URLs are refused here.
export function decideWindowOpen(url: unknown): OpenDecision {
  if (!cleanUrl(url)) return { action: "refuse" };
  if (isAllowedTopLevelUrl(url)) return { action: "same-view", url };
  return { action: "outside", url };
}

// ---- Downloads (E3) ---------------------------------------------------------

export type DownloadDecision = "ask" | "cancel";

// A download is written only where the owner picks in the native save
// dialog: main never sets a save path itself. With no visible window to
// anchor that dialog (a hidden test run, FOS_HIDE_WINDOW=1, or a view whose
// window is gone) the download is cancelled, so nothing is ever written
// without a dialog.
export function decideDownload(ctx: { hostVisible: boolean; hidden: boolean }): DownloadDecision {
  return ctx.hostVisible && !ctx.hidden ? "ask" : "cancel";
}

// ---- Installers, on structural types so the tests run under plain Node ----

type Listener<A extends unknown[]> = (...args: A) => void;

export interface LocalBrowserSessionLike {
  setPermissionRequestHandler(handler: (wc: unknown, permission: string, callback: (granted: boolean) => void, details?: unknown) => void): void;
  setPermissionCheckHandler(handler: (wc: unknown, permission: string, origin?: string, details?: unknown) => boolean): void;
  setDevicePermissionHandler(handler: (details: unknown) => boolean): void;
  setDisplayMediaRequestHandler(handler: (request: unknown, callback: (streams: null) => void) => void): void;
  webRequest: {
    onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void): void;
    onBeforeSendHeaders(listener: (details: { url: string; requestHeaders: Record<string, string> }, callback: (response: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void) => void): void;
  };
  on(event: "will-download", listener: Listener<[event: { preventDefault(): void }, item: DownloadItemLike, wc: unknown]>): unknown;
}

export interface DownloadItemLike {
  getURL(): string;
  getFilename(): string;
  cancel(): void;
  setSaveDialogOptions(options: { title?: string; defaultPath?: string }): void;
}

export interface LocalBrowserEvent {
  kind: "request-cancelled" | "permission-denied" | "navigation-refused" | "open-same-view" | "open-outside" | "open-refused" | "download";
  detail: string;
}

export interface SessionPolicy {
  targets: () => FounderOSTargets;
  // Whether the download's web contents sits in a visible window right now.
  hostVisible: (wc: unknown) => boolean;
  hidden: () => boolean;
  record?: (e: LocalBrowserEvent) => void;
}

const installedSessions = new WeakSet<object>();

// Installs E1 to E3's session rules once per session object.
export function installLocalBrowserSession(ses: LocalBrowserSessionLike, policy: SessionPolicy): void {
  if (installedSessions.has(ses)) return;
  installedSessions.add(ses);
  const record = policy.record ?? (() => {});
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    record({ kind: "permission-denied", detail: permission });
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_req, callback) => callback(null));
  ses.webRequest.onBeforeRequest((details, callback) => {
    const cancel = shouldCancelRequest(details.url, policy.targets());
    if (cancel) record({ kind: "request-cancelled", detail: redactUrl(details.url) });
    callback(cancel ? { cancel: true } : {});
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({ requestHeaders: withoutOperatorHeader(details.requestHeaders) });
  });
  ses.on("will-download", (event, item, wc) => {
    const decision = decideDownload({ hostVisible: policy.hostVisible(wc), hidden: policy.hidden() });
    record({ kind: "download", detail: `${decision} ${item.getFilename()}` });
    if (decision === "cancel") {
      event.preventDefault();
      return;
    }
    // No setSavePath: Electron shows the native save dialog, and the file is
    // written only where the owner picks. Cancelling the dialog writes nothing.
    item.setSaveDialogOptions({ title: "Save download", defaultPath: item.getFilename() });
  });
}

export interface LocalBrowserContentsLike {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
  loadURL(url: string): Promise<void>;
  on(event: "will-navigate" | "will-redirect", listener: Listener<[event: { preventDefault(): void; url?: string }, url: string]>): unknown;
  on(event: "will-frame-navigate", listener: Listener<[event: { preventDefault(): void; url: string; isMainFrame: boolean }]>): unknown;
  on(event: "will-attach-webview", listener: Listener<[event: { preventDefault(): void }]>): unknown;
}

export interface ContentsPolicy {
  openOutside: (url: string) => void;
  record?: (e: LocalBrowserEvent) => void;
}

// Installs E3's navigation and window.open rules on one view's contents.
export function guardLocalBrowserContents(contents: LocalBrowserContentsLike, policy: ContentsPolicy): void {
  const record = policy.record ?? (() => {});
  contents.setWindowOpenHandler(({ url }) => {
    const d = decideWindowOpen(url);
    if (d.action === "same-view") {
      record({ kind: "open-same-view", detail: redactUrl(d.url) });
      contents.loadURL(d.url).catch(() => {});
    } else if (d.action === "outside") {
      record({ kind: "open-outside", detail: redactUrl(d.url) });
      policy.openOutside(d.url);
    } else {
      record({ kind: "open-refused", detail: "" });
    }
    return { action: "deny" };
  });
  const topLevel = (event: { preventDefault(): void }, url: string) => {
    if (isAllowedTopLevelUrl(url)) return;
    event.preventDefault();
    record({ kind: "navigation-refused", detail: redactUrl(url) });
  };
  contents.on("will-navigate", topLevel);
  contents.on("will-redirect", topLevel);
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame ? isAllowedTopLevelUrl(event.url) : isAllowedSubframeUrl(event.url)) return;
    event.preventDefault();
    record({ kind: "navigation-refused", detail: redactUrl(event.url) });
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

// Loads a URL the owner typed (C's address bar) only when it is http: or
// https:. Returns whether it started the load.
export function navigateLocalBrowser(contents: { loadURL(url: string): Promise<void> }, url: unknown): boolean {
  if (!isAllowedTopLevelUrl(url)) return false;
  contents.loadURL(url).catch(() => {});
  return true;
}

// For logs and test records: scheme, host and path only, never the query
// or fragment (they can carry tokens).
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:") return `${u.protocol}//${u.host}${u.pathname}`;
    return u.protocol;
  } catch {
    return "";
  }
}

// ---- Clear local browser data (Q-S-3) ---------------------------------------

export interface ClearableSessionLike {
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  clearAuthCache(): Promise<void>;
  clearHostResolverCache(): Promise<void>;
  cookies: { flushStore(): Promise<void> };
}

// Cookies, local storage, IndexedDB, service workers, cache, HTTP auth and
// the host cache of the local browser's partition. The app's own session is
// never touched.
export async function clearLocalBrowserData(ses: ClearableSessionLike): Promise<void> {
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  await ses.clearHostResolverCache();
  await ses.cookies.flushStore();
}
