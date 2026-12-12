import { BrowserWindow, app, nativeTheme, net, shell, type WebContents } from "electron";
import path from "path";
import { apiUrlArgument, resolveApiUrl } from "./api-url";
import {
  APP_PROTOCOL_ORIGIN,
  checkWebServer,
  connectUrl,
  isWebAppUrl,
  resolveWebTarget,
  webAppOrigin,
  webUrl,
  type ConnectReason,
  type WebTarget,
} from "./web-target";
import { mainWindowOptions } from "./window-options";
import { createBackgroundSetter, creationBackground } from "./window-background";
import { attachZoom, type ZoomControl } from "./zoom";
import type { RetryResult } from "./ipc/shell";
import { openExternalSafely } from "./ipc/open-external";
import { createInputWatchdog, type CheckResult, type WatchdogStats } from "./input-watchdog";
import type { TrustedIpc } from "./ipc/sender";

// Global reference to main window
let mainWindow: BrowserWindow | null = null;
let contentsGuardsInstalled = false;
let isQuitting = false;

app.on("before-quit", () => {
  isQuitting = true;
});

let webTarget: WebTarget | null = null;

/**
 * Where the web app loads from (dev server or app://). Resolved once; see
 * web-target.ts. The packaged copy of web/dist sits next to the main bundle.
 */
export function getWebTarget(): WebTarget {
  webTarget ??= resolveWebTarget({
    isPackaged: app.isPackaged,
    packagedRendererRoot: path.join(__dirname, "../renderer/main_window"),
  });
  return webTarget;
}

/**
 * W15-08: the server address changed (saved from /connect). The next
 * getWebTarget() resolves it again.
 */
export function resetWebTarget(): void {
  webTarget = null;
}

export const PRELOAD_PATH = path.join(__dirname, "../preload/index.js");

// The runtime FOUNDEROS_API_URL, read by the preload as window.fos.apiUrl.
export function rendererArguments(): string[] {
  return [apiUrlArgument(resolveApiUrl())];
}

function openOutside(url: string): void {
  void openExternalSafely(url, (u) => shell.openExternal(u));
}

/**
 * The navigation lock for a FounderOS window (main or Quick Chat): the page
 * stays on the web app's origin, a link to anywhere else opens outside the
 * app only when it is https: or mailto: (W01-SEC-05f), and new windows are
 * never created.
 */
export function lockNavigation(contents: WebContents, target: WebTarget, onInternalPopup?: (url: string) => void): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebAppUrl(target, url)) onInternalPopup?.(url);
    else openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isWebAppUrl(target, url)) return;
    event.preventDefault();
    console.warn("[window] blocked navigation outside FounderOS", url);
    openOutside(url);
  });
  contents.on("will-redirect", (event, url) => {
    if (isWebAppUrl(target, url)) return;
    event.preventDefault();
    console.warn("[window] blocked redirect outside FounderOS", url);
  });
}

/**
 * For every web contents the app ever creates (W01-SEC-05b): a <webview>
 * never attaches (webviewTag is off, and this is the backstop), and new
 * windows are refused unless a window's own lock says otherwise.
 */
// W13-08: the BusinessOS desktop window is the one embedder whose
// <webview>s may attach (its Browser app), each hardened by
// desktop-window.ts. Every other web contents keeps the rule below.
export const webviewEmbedders = new WeakSet<WebContents>();

export function installContentsGuards(): void {
  if (contentsGuardsInstalled) return;
  contentsGuardsInstalled = true;
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => {
      if (webviewEmbedders.has(contents)) return;
      event.preventDefault();
      console.warn("[window] refused to attach a <webview>");
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
}

// ---- The input watchdog (W02-24, input-watchdog.ts) -----------------------

/** loadURL rejected because a newer navigation took over (net::ERR_ABORTED), not because the load failed. */
export function supersededLoad(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null;
  return !!e && (e.code === "ERR_ABORTED" || e.errno === -3);
}

const ackWaiters = new Map<number, (count: number) => void>();
let ackSeq = 0;

// watchdog:ack from the preload, behind the sender check (registered by
// ipc/index.ts through the trusted registrar).
export function setupWatchdogIpc(ipc: TrustedIpc): void {
  ipc.on("watchdog:ack", (_event, payload) => {
    const p = payload as { nonce?: unknown; count?: unknown } | null;
    if (!p || typeof p.nonce !== "number" || typeof p.count !== "number") return;
    ackWaiters.get(p.nonce)?.(p.count);
  });
}

export interface WindowWatchdog {
  check(reason: string, force?: boolean): Promise<CheckResult>;
  stats(): WatchdogStats;
}

let mainWatchdog: WindowWatchdog | null = null;

export function getMainWatchdog(): WindowWatchdog | null {
  return mainWatchdog;
}

function attachInputWatchdog(win: BrowserWindow, target: WebTarget): WindowWatchdog {
  const contents = win.webContents;
  const ask = () =>
    new Promise<number | null>((resolve) => {
      if (contents.isDestroyed()) return resolve(null);
      const nonce = ++ackSeq;
      const timer = setTimeout(() => {
        ackWaiters.delete(nonce);
        resolve(null);
      }, 1000);
      ackWaiters.set(nonce, (count) => {
        clearTimeout(timer);
        ackWaiters.delete(nonce);
        resolve(count);
      });
      contents.send("watchdog:probe", nonce);
    });
  const dog = createInputWatchdog({
    ask,
    // A pointer move in the window's top-left corner (the traffic lights'
    // strip, where nothing reacts to hover), through the same input path as
    // a real click.
    nudge: () => {
      if (contents.isDestroyed()) return;
      contents.sendInputEvent({ type: "mouseMove", x: 2, y: 2 });
      contents.sendInputEvent({ type: "mouseMove", x: 1, y: 1 });
    },
    recover: () => {
      if (contents.isDestroyed()) return;
      const url = contents.getURL();
      const keep = isWebAppUrl(target, url) ? url : webUrl(target);
      console.warn(`[watchdog] replacing the renderer and reloading ${keep}`);
      // A new renderer process gets new input pipes; load once the old one is gone.
      let loaded = false;
      const load = () => {
        if (loaded || contents.isDestroyed()) return;
        loaded = true;
        contents.loadURL(keep).catch((err) => console.error("[watchdog] reload failed", err));
      };
      contents.once("render-process-gone", () => setTimeout(load, 0));
      setTimeout(load, 2000);
      contents.forcefullyCrashRenderer();
    },
    ready: () => !contents.isDestroyed() && !contents.isLoading() && !contents.isCrashed(),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: (m) => console.warn(m),
  });
  const later = (reason: string, force = false) => {
    setTimeout(() => void dog.check(reason, force), 300);
  };
  // The case Brody hit: a window move that ended.
  win.on("moved", () => later("a window move"));
  win.on("focus", () => later("focus"));
  contents.on("unresponsive", () => later("the page stopped responding", true));
  contents.on("input-event", (_event, input) => {
    if (input.type === "mouseDown") later("a click");
  });
  return dog;
}

/**
 * Get the main window instance
 */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

// ---- Zoom (W02-17) and the window background (W02-18) ---------------------

let mainZoom: ZoomControl | null = null;

/** The main window's bounded zoom, for the View menu (index.ts). */
export function getMainZoom(): ZoomControl | null {
  return mainZoom;
}

let backgroundSetter: ReturnType<typeof createBackgroundSetter> | null = null;
let createdWithBackground: string | null = null;

/** The colour the main window was created with (the Electron tests read it). */
export function creationBackgroundUsed(): string | null {
  return createdWithBackground;
}

/** shell:set-window-background (ipc/shell.ts). */
export function setWindowBackground(colour: unknown): string {
  backgroundSetter ??= createBackgroundSetter({ window: () => mainWindow, userData: app.getPath("userData") });
  return backgroundSetter.set(colour);
}

app.on("before-quit", () => backgroundSetter?.flush());

// ---- D9: loading the web app from the server (W02-19) ---------------------

// True while the window shows app://localhost/connect instead of the
// server's page. The sender check trusts that origin only then.
let showingConnect = false;
let lastProblem: Extract<RetryResult, { ok: false }> | null = null;

/** The origin the main window is meant to be on (the sender check reads it). */
export function currentWebOrigin(): string {
  return showingConnect ? APP_PROTOCOL_ORIGIN : webAppOrigin(getWebTarget());
}

/** The last reason the server couldn't be used, for the Electron tests. */
export function lastServerProblem(): Extract<RetryResult, { ok: false }> | null {
  return lastProblem;
}

export function serverFetch(url: string, init?: { signal?: AbortSignal }) {
  return net.fetch(url, { ...init, bypassCustomProtocolHandlers: true });
}

async function showConnect(win: BrowserWindow, reason: ConnectReason, server: string, error: string): Promise<void> {
  lastProblem = { ok: false, reason, error, server };
  showingConnect = true;
  console.warn(`[window] can't load the web app from ${server} (${reason}): ${error}`);
  await win.loadURL(connectUrl(reason, server, error));
}

let inFlight: Promise<RetryResult> | null = null;

/**
 * Check the server and load the web app from it, or show /connect with the
 * reason (W02-shell.md §5.5). `starting` names a local server that is still
 * coming up. Repeated calls while one runs share it.
 */
export function loadWebApp(opts: { starting?: boolean } = {}): Promise<RetryResult> {
  inFlight ??= (async (): Promise<RetryResult> => {
    const win = mainWindow;
    const target = getWebTarget();
    if (!win || win.isDestroyed()) return { ok: false, reason: "unreachable", error: "the window is closed", server: target.baseUrl };
    if (target.kind !== "server") {
      await win.loadURL(webUrl(target));
      return { ok: true };
    }
    const server = target.baseUrl.replace(/\/+$/, "");
    const check = await checkWebServer(target.baseUrl, serverFetch);
    if (!check.ok) {
      const reason: ConnectReason = opts.starting && check.reason === "unreachable" ? "starting" : check.reason;
      await showConnect(win, reason, server, check.error);
      return { ok: false, reason, error: check.error, server };
    }
    showingConnect = false;
    lastProblem = null;
    const startUrl = webUrl(target);
    console.log(`Loading web app from ${startUrl}`);
    await win.loadURL(startUrl);
    return { ok: true };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * W15-08: open the main window again on the address now in force (saved from
 * /connect), then close the old one. A new window, because the page's API
 * address reaches it once, through its preload's arguments.
 */
export async function reopenOnServer(): Promise<RetryResult> {
  resetWebTarget();
  const old = mainWindow;
  await createMainWindow();
  if (old && !old.isDestroyed()) old.destroy();
  return lastProblem ?? { ok: true };
}

/** The local server failed for good: say so on /connect. */
export async function reportServerFailure(error: string): Promise<void> {
  const win = mainWindow;
  const target = getWebTarget();
  if (!win || win.isDestroyed() || target.kind !== "server") return;
  await showConnect(win, "unreachable", target.baseUrl.replace(/\/+$/, ""), error);
}

/**
 * Create the main application window
 */
export async function createMainWindow(opts: { serverStarting?: boolean } = {}): Promise<BrowserWindow> {
  const target = getWebTarget();
  installContentsGuards();

  // W02-18: the last ground's colour, else the OS appearance's.
  createdWithBackground = creationBackground(app.getPath("userData"), nativeTheme.shouldUseDarkColors);
  mainWindow = new BrowserWindow(
    mainWindowOptions({
      platform: process.platform,
      preload: PRELOAD_PATH,
      additionalArguments: rendererArguments(),
      linuxIcon: path.join(process.resourcesPath, "icons", "icon.png"),
      backgroundColor: createdWithBackground,
    }),
  );
  // W02-17: zoom stays within 100% to 150%, and the lights follow it.
  mainZoom = attachZoom(mainWindow, { mac: process.platform === "darwin" });

  // Show window when ready (registered before loading so it is never missed)
  mainWindow.once("ready-to-show", () => {
    // FounderOS: automated test runs keep the window hidden (Brody's rule:
    // never drive a visible window for testing).
    if (process.env.FOS_HIDE_WINDOW === "1") return;
    mainWindow?.show();
    // DevTools can be opened manually via View menu (Cmd+Option+I)
  });

  // The navigation lock goes on before the first load.
  lockNavigation(mainWindow.webContents, target, (url) => {
    mainWindow?.loadURL(url).catch((err) => {
      console.error("[window] failed to load internal popup URL", url, err);
    });
  });

  // W02-24: the input watchdog is attached before the first load, so the
  // window has one whatever that load does. It was attached after the load,
  // and a navigation that started before the first load finished (a link, a
  // deep link, the e2e spec's goto) aborts that load: loadURL rejects with
  // ERR_ABORTED, this function threw, and the window ran with no watchdog
  // (every forced check answered "skipped"). Until the page has loaded, the
  // watchdog's ready() is false and its checks wait or skip.
  mainWatchdog = attachInputWatchdog(mainWindow, target);

  // Load the web app: packaged, from the server after the D9 check (else
  // /connect); in development, the dev server (or FOS_WEB_URL) or app://.
  if (target.kind === "server") {
    await loadWebApp({ starting: opts.serverStarting });
  } else {
    const startUrl = webUrl(target);
    console.log(`Loading web app from ${startUrl}`);
    try {
      await mainWindow.loadURL(startUrl);
    } catch (err) {
      if (supersededLoad(err)) {
        // A newer navigation replaced the first load; the window shows that one.
        console.warn(`[window] the first load of ${startUrl} gave way to a newer navigation`);
      } else {
        if (target.kind !== "dev-server") throw err;
        console.error("Failed to load the web dev server, retrying...", err);
        // Retry once after 2 seconds (the dev server may still be starting)
        await new Promise((r) => setTimeout(r, 2000));
        await mainWindow.loadURL(startUrl);
      }
    }
  }

  // Handle window close
  mainWindow.on("close", (event) => {
    // On macOS, hide the window instead of quitting
    if (process.platform === "darwin" && !isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  // Clean up reference when window is closed (only this window's: W15-08
  // replaces the window with one on the new server before closing the old).
  const created = mainWindow;
  mainWindow.on("closed", () => {
    if (mainWindow === created) mainWindow = null;
  });

  // Remember window state
  mainWindow.on("resize", saveWindowState);
  mainWindow.on("move", saveWindowState);

  // Restore window state
  restoreWindowState();

  return mainWindow;
}

/**
 * Save window state to localStorage (via IPC or electron-store)
 */
function saveWindowState(): void {
  if (!mainWindow) return;

  const bounds = mainWindow.getBounds();
  const state = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: mainWindow.isMaximized(),
    isFullScreen: mainWindow.isFullScreen(),
  };

  // Store state (could use electron-store for persistence)
  // For now, we'll send it to the renderer to store in localStorage
  mainWindow.webContents.send("window:save-state", state);
}

/**
 * Restore window state from storage
 */
function restoreWindowState(): void {
  // Request stored state from renderer
  // The renderer will respond via IPC if it has stored state
}

/**
 * Focus or create the main window
 */
export function focusMainWindow(): void {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  } else {
    createMainWindow();
  }
}

/**
 * Send a message to the main window
 */
export function sendToMainWindow(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}
