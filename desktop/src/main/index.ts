import "./utils/install-safe-console";
import "./utils/dev-user-data";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  protocol,
  net,
  session,
} from "electron";
import os from "os";
import path from "path";
import fs from "fs";
import {
  createMainWindow,
  getMainWatchdog,
  getMainWindow,
  getMainZoom,
  getWebTarget,
  creationBackgroundUsed,
  lastServerProblem,
  loadWebApp,
  reportServerFailure,
} from "./window";
import {
  setupIpcHandlers,
  initializeDatabaseSystem,
  startSync,
  stopSync,
  resolveFounderOSHomeDir,
} from "./ipc";
import { scaffoldFounderOSHome } from "./scaffold";
import { BackendManager } from "./backend/manager";
import { sidecarEnabled, sidecarWebEnv } from "./backend/sidecar";
import { EngineManager, shouldStartBundledEngine } from "./engine/manager";
import {
  setupAutoUpdater,
  checkForUpdatesInteractive,
} from "./updater/auto-update";
import {
  initializePopupSystem,
  cleanupPopupSystem,
  getRegisteredGlobalShortcuts,
  isQuickChatEnabled,
  setQuickChatEnabled,
} from "./popup/chat-popup";
import { QUICK_CHAT_ACCELERATOR } from "./popup/shortcuts";
import { closeDatabase } from "./database/sqlite";
import { killAllTerminals } from "./terminal/pty-manager";
import { setupTerminals, terminalsHandle } from "./terminals/setup";
import { createReadGuard } from "./security/read-guard";
import { isBypassFlag } from "./security/bypass-flags";
import { createAppProtocolHandler, rendererCsp } from "./app-protocol";
import { liftLoopbackConnectionLimit } from "./connection-limit";
import {
  APP_PROTOCOL_SCHEME,
  WEB_ROUTES,
  isConnectPageRequest,
  urlOrigin,
  webAppOrigin,
  webUrl,
} from "./web-target";
import { resolveApiUrl } from "./api-url";
import { installStoredServerAddress } from "./server-address";
import {
  developmentRelayPort,
  startDevelopmentOAuthRelay,
  type DevelopmentOAuthRelay,
} from "./auth/development-oauth-relay";
import {
  createSignInStore,
  decideAuthCallback,
  exchangeSignInCode,
} from "./auth/desktop-sign-in";
import { installPermissionHandlers } from "./permissions";
import { operatorSecretSource, setupW13 } from "./operator/setup";
import { w13WindowOptions } from "./desktop-window";
import { CanopyManager, canopyDatabaseUrl } from "./canopy/manager";
import { sidecarWorkDir } from "./backend/sidecar";
import { desktopOrigin } from "./desktop-urls";
import { founderOSTargets } from "./security/browser-local";
import { installLocalBrowserPartition, localBrowserDiagnostics } from "./security/browser-local-main";

// Handle Squirrel events for Windows installer (only on Windows)
if (process.platform === "win32") {
  try {
    if (require("electron-squirrel-startup")) {
      app.quit();
    }
  } catch {
    // electron-squirrel-startup not available, ignore on non-Windows
  }
}

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    // On Windows/Linux the deep link arrives as a launch argument here.
    const deepLink = argv.find((a) => a.startsWith("founderos://"));
    if (deepLink) {
      void handleDeepLink(deepLink);
      return;
    }
    // Otherwise just focus our window.
    const mainWindow = getMainWindow();
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// Global references
let backendManager: BackendManager | null = null;
let engineManager: EngineManager | null = null;
let developmentOAuthRelay: DevelopmentOAuthRelay | null = null;
let canopyManager: CanopyManager | null = null;

// The FounderOS API (Go backend). FOUNDEROS_API_URL, then the address saved
// from /connect (W15-08), then the dev-local backend http://127.0.0.1:8801.
// There is no cloud default. API_URL is the address at start-up; code on a
// request path calls resolveApiUrl(), which follows a newly saved address.
installStoredServerAddress({ userData: () => app.getPath("userData"), isPackaged: app.isPackaged });
const API_URL = resolveApiUrl();

// Main-process diagnostics for the Electron tests (app.evaluate). They live on
// the main process's global object, which no page can reach: the renderer is
// sandboxed with context isolation and window.fos exposes none of this.
(globalThis as Record<string, unknown>).__fosMainDiagnostics = {
  backendStatus: () => backendManager?.getStatus() ?? null,
  mainWindowId: () => getMainWindow()?.id ?? null,
  globalShortcuts: () => getRegisteredGlobalShortcuts(),
  quickChatAccelerator: QUICK_CHAT_ACCELERATOR,
  pendingSignIns: () => signIns.size(),
  watchdog: {
    check: (reason: string) => getMainWatchdog()?.check(reason, true) ?? Promise.resolve("skipped"),
    stats: () => getMainWatchdog()?.stats() ?? null,
  },
  // W02-17: the View menu's zoom handlers, as the menu calls them.
  zoom: {
    in: () => getMainZoom()?.zoomIn() ?? null,
    out: () => getMainZoom()?.zoomOut() ?? null,
    reset: () => getMainZoom()?.reset() ?? null,
  },
  // W13-33: the packaged app's Canopy (never its secret).
  canopyStatus: () => canopyManager?.getStatus() ?? null,
  // W13-08: what the desktop and Canopy windows were created with.
  w13Windows: () => w13WindowOptions(),
  // W02-19: where the window loads from, and why it couldn't.
  webTarget: () => ({ kind: getWebTarget().kind, baseUrl: getWebTarget().baseUrl }),
  serverProblem: () => lastServerProblem(),
  // W02-18: the colour the window was created with.
  windowCreationBackground: () => creationBackgroundUsed(),
  // S-E-01 to S-E-03: the local browser view's partition, views made as C's
  // host makes them, and the redacted record of what its rules decided.
  localBrowser: localBrowserDiagnostics,
};

// Deep links that arrive before the main window exists (cold start) are buffered
// here and replayed once the window is ready.
let pendingDeepLink: string | null = null;

// Desktop sign-in callbacks (W01-SEC-05g): only a sign-in this process
// started, by its state, is ever exchanged for a session; nothing else
// touches the cookie jar. See auth/desktop-sign-in.ts.
const signIns = createSignInStore();

// Handle an auth callback's query, from a founderos://auth/callback deep link
// or the dev relay. Returns true when the server accepted the code.
async function handleAuthCallback(params: URLSearchParams, via: string): Promise<boolean> {
  const decision = decideAuthCallback(params, signIns);
  if (decision.kind === "drop") {
    console.warn(`[auth] ${via} callback dropped: ${decision.reason}`);
    return false;
  }
  const result = await exchangeSignInCode(resolveApiUrl(), decision.code, decision.verifier, (url, init) =>
    session.defaultSession.fetch(url, { ...init, credentials: "include" }),
  );
  if (!result.ok) {
    console.warn(`[auth] ${via} code exchange refused (${result.status})`);
    return false;
  }
  await session.defaultSession.cookies.flushStore();
  const win = getMainWindow();
  if (win) {
    reveal(win);
    // W01-SEC-06b: with two-step sign-in on, the web sign-in page asks for the code.
    const route = result.challenge ? `/login?challenge=${encodeURIComponent(result.challenge)}` : WEB_ROUTES.home;
    await win.loadURL(webUrl(getWebTarget(), route));
  }
  return true;
}

// Show and focus a window unless automated tests asked for it to stay hidden
// (FOS_HIDE_WINDOW=1, SPEC §6.15: never a visible window during tests).
function reveal(win: Electron.BrowserWindow): void {
  if (process.env.FOS_HIDE_WINDOW === "1") return;
  win.show();
  win.focus();
}

// The local server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1) could not start: say
// why, in a dialog on the main window. An external API that is down is shown
// by the web app itself ("FounderOS can't reach its server"). Test runs
// (FOS_HIDE_WINDOW=1) keep the reason in backend:get-status and the log only.
function reportLocalServerFailure(manager: BackendManager): void {
  const status = manager.getStatus();
  if (status.mode !== "sidecar" || status.state !== "failed") return;
  const win = getMainWindow();
  if (!win || process.env.FOS_HIDE_WINDOW === "1") return;
  void dialog.showMessageBox(win, {
    type: "warning",
    title: "FounderOS server",
    message: "The local FounderOS server did not start",
    detail: status.reason ?? "No reason was reported.",
    buttons: ["OK"],
  });
}

// founderos://connections/<slug> (M10-U04): open Connections at that card.
const CONNECTION_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

// Route an incoming founderos:// deep link: Connections, the sign-in callback
// (state-checked, W01-SEC-05g), the integrations OAuth return, or an in-app
// navigation.
async function handleDeepLink(rawUrl: string): Promise<void> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "connections") {
      const slug = parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
      const win = getMainWindow();
      if (!win) return;
      const base = webUrl(getWebTarget(), WEB_ROUTES.connections);
      const target = CONNECTION_SLUG.test(slug) ? `${base}#${slug}` : base;
      console.log("[deeplink] connections ->", target);
      reveal(win);
      await win.loadURL(target);
      return;
    }
    // founderos://auth/callback: only ever accepted with a state this
    // process issued (W01-SEC-05g); never a token.
    if (parsed.hostname === "auth") {
      await handleAuthCallback(parsed.searchParams, "deep link");
      return;
    }
    // OAuth integration callback (Google Calendar/Gmail/etc). The consent
    // happens in the external browser, which cannot reach app://localhost, so
    // the backend bounces back through founderos://oauth?connected=<tool>.
    // Load Connections (preserving the connected marker) in-app.
    const isOAuthCallback =
      parsed.hostname === "oauth" || parsed.pathname.includes("oauth");
    if (isOAuthCallback) {
      const connected = parsed.searchParams.get("connected");
      const win = getMainWindow();
      if (win) {
        reveal(win);
        const connectionsUrl = webUrl(getWebTarget(), WEB_ROUTES.connections);
        const target = connected
          ? `${connectionsUrl}?connected=${encodeURIComponent(connected)}`
          : connectionsUrl;
        console.log("[oauth] integration connected, loading", target);
        await win.loadURL(target);
      }
      return;
    }

    // Generic deep link: navigate the renderer to the path.
    const win = getMainWindow();
    if (win) {
      win.webContents.send("navigate", parsed.pathname);
      reveal(win);
    }
  } catch (error) {
    console.error("Failed to handle deep link:", rawUrl, error);
  }
}

// App metadata
const isDev = !app.isPackaged;
const appPath = app.getAppPath();
const resourcesPath = isDev
  ? path.join(appPath, "resources")
  : process.resourcesPath;

// The windows' long-lived API streams must not fill Chromium's six
// connections per host and queue every other request (connection-limit.ts).
liftLoopbackConnectionLimit(app.commandLine);

// Register the app:// scheme that serves the packaged web app (web/dist), so
// the SPA runs on a standard, secure origin instead of file://.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

/**
 * Create the native application menu
 */
function createAppMenu(): void {
  const isMac = process.platform === "darwin";

  const template: Electron.MenuItemConstructorOptions[] = [
    // App menu (macOS only)
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              {
                label: "Check for Updates...",
                click: () => {
                  void checkForUpdatesInteractive();
                },
              },
              { type: "separator" as const },
              {
                // T-08: stop every terminal and the terminal service, then quit.
                label: "Quit Completely",
                click: () => {
                  void (terminalsHandle()?.engine.quitCompletely() ?? Promise.resolve()).finally(() => app.quit());
                },
              },
              { type: "separator" as const },
              {
                label: "Preferences...",
                accelerator: "CommandOrControl+,",
                click: () => {
                  const mainWindow = getMainWindow();
                  if (mainWindow) {
                    mainWindow.webContents.send(
                      "navigate",
                      WEB_ROUTES.settings,
                    );
                  }
                },
              },
              { type: "separator" as const },
              {
                // W02-23: the one global shortcut, on by default.
                label: "Quick Chat Shortcut (Shift+Command+Space)",
                type: "checkbox" as const,
                checked: isQuickChatEnabled(),
                click: (item: Electron.MenuItem) => {
                  setQuickChatEnabled(item.checked);
                },
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ] as Electron.MenuItemConstructorOptions[],
          },
        ]
      : []),
    // File menu
    {
      label: "File",
      submenu: [
        isMac ? { role: "close" } : { role: "quit" },
      ] as Electron.MenuItemConstructorOptions[],
    },
    // Edit menu
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac
          ? [
              { role: "pasteAndMatchStyle" as const },
              { role: "delete" as const },
              { role: "selectAll" as const },
            ]
          : [
              { role: "delete" as const },
              { type: "separator" as const },
              { role: "selectAll" as const },
            ]),
      ] as Electron.MenuItemConstructorOptions[],
    },
    // View menu
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        // W02-17: 100% to 150% in Chrome's steps (zoom.ts), not the roles'
        // unbounded half levels. Cmd+= is Zoom In's unshifted twin.
        { label: "Actual Size", accelerator: "CommandOrControl+0", click: () => getMainZoom()?.reset() },
        { label: "Zoom In", accelerator: "CommandOrControl+Plus", click: () => getMainZoom()?.zoomIn() },
        { label: "Zoom In", accelerator: "CommandOrControl+=", visible: false, acceleratorWorksWhenHidden: true, click: () => getMainZoom()?.zoomIn() },
        { label: "Zoom Out", accelerator: "CommandOrControl+-", click: () => getMainZoom()?.zoomOut() },
        { type: "separator" },
        { role: "togglefullscreen" },
      ] as Electron.MenuItemConstructorOptions[],
    },
    // Navigate menu: the FounderOS sidebar routes (SPEC §7.3).
    {
      label: "Navigate",
      submenu: (
        [
          ["Home", WEB_ROUTES.home],
          ["Chat", WEB_ROUTES.chat],
          ["Studio", WEB_ROUTES.studio],
          ["Agents", WEB_ROUTES.agents],
          ["Brain", WEB_ROUTES.brain],
          ["Connections", WEB_ROUTES.connections],
        ] as const
      ).map(([label, route], index) => ({
        label,
        accelerator: `CommandOrControl+${index + 1}`,
        click: () => {
          getMainWindow()?.webContents.send("navigate", route);
        },
      })),
    },
    // Window menu
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac
          ? [
              { type: "separator" as const },
              { role: "front" as const },
              { type: "separator" as const },
              { role: "window" as const },
            ]
          : [{ role: "close" as const }]),
      ] as Electron.MenuItemConstructorOptions[],
    },
    // Help menu
    {
      role: "help",
      submenu: [
        {
          label: "Check for Updates...",
          click: () => {
            void checkForUpdatesInteractive();
          },
        },
        { type: "separator" },
        {
          label: "About FounderOS",
          click: () => {
            const { dialog } = require("electron");
            dialog.showMessageBox({
              type: "info",
              title: "About FounderOS",
              message: "FounderOS",
              detail: `Version: ${app.getVersion()}\nElectron: ${process.versions.electron}\nChrome: ${process.versions.chrome}\nNode.js: ${process.versions.node}`,
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

/**
 * Initialize the application
 */
async function initialize(): Promise<void> {
  console.log("FounderOS starting...");
  console.log(`Environment: ${isDev ? "development" : "production"}`);
  console.log(`App path: ${appPath}`);
  console.log(`Resources path: ${resourcesPath}`);

  // Initialize local SQLite database and sync engine. Guarded: better-sqlite3 is
  // a native module and can fail to load in a dev Electron (ABI mismatch). If it
  // throws here unguarded, the whole initialize() aborts BEFORE IPC handlers are
  // registered - which left shell:open-external unregistered and broke "Sign in
  // with Google" (it could not open the system browser). A local-DB failure must
  // not take down IPC + the window.
  try {
    initializeDatabaseSystem();
    console.log("Local database initialized");
  } catch (e) {
    console.error("[init] local database init failed (continuing):", e);
  }

  // Serve the web app over app:// when the window loads it from there: always
  // when packaged, and in development when FOS_RENDERER_DIR is set.
  const webTarget = getWebTarget();
  if (webTarget.kind === "app-protocol") {
    protocol.handle(
      APP_PROTOCOL_SCHEME,
      createAppProtocolHandler({
        rendererRoot: webTarget.rendererRoot,
        fetchFile: (fileUrl) => net.fetch(fileUrl),
        // W01-SEC-05c: the CSP on every app:// response.
        csp: rendererCsp(webTarget.rendererRoot, API_URL),
      }),
    );
    console.log(`Registered app:// protocol handler for ${webTarget.rendererRoot}`);
  } else if (webTarget.kind === "server") {
    // D9 (W02-19): the page comes from the server; app:// serves only the
    // "can't reach your server" page from the package's own build.
    const connectPage = createAppProtocolHandler({
      rendererRoot: webTarget.rendererRoot,
      fetchFile: (fileUrl) => net.fetch(fileUrl),
      csp: rendererCsp(webTarget.rendererRoot, API_URL),
    });
    protocol.handle(APP_PROTOCOL_SCHEME, (request) =>
      isConnectPageRequest(request.url) ? connectPage(request) : Promise.resolve(new Response("Not found", { status: 404 })),
    );
    console.log(`Web app: ${webTarget.baseUrl} (app:// serves only /connect)`);
  } else {
    console.log(`Web app dev server: ${webTarget.baseUrl}`);
  }
  console.log(`FounderOS API: ${API_URL}`);

  // Construct the bundled OptimalEngine manager (started below, after the
  // window, only when something uses it: see shouldStartBundledEngine).
  engineManager = new EngineManager(resourcesPath);

  // Construct the backend object, but do NOT start it yet. The local server
  // (FOUNDEROS_ENABLE_LOCAL_BACKEND=1) gets the bundled engine's connection.
  const engine = engineManager;
  // W13: the local server gets this launch's operator secret (W01-SEC-07a)
  // and, when it is running, Canopy's address and shared secret (W13-33),
  // passed to that one process only.
  const ownServer = sidecarEnabled(process.env, app.isPackaged);
  const operatorSecrets = operatorSecretSource(ownServer);
  const canopy = new CanopyManager({
    resourcesPath,
    dataDir: path.join(app.getPath("userData"), "canopy"),
    localServer: () => ownServer,
    databaseUrl: () => canopyDatabaseUrl(process.env, sidecarWorkDir(app.getPath("userData"))),
  });
  canopyManager = canopy;
  // W02-19 (D9): the local server also serves the package's web build.
  backendManager = new BackendManager(resourcesPath, API_URL, () => {
    const target = getWebTarget();
    const desktopDir = path.join(resourcesPath, "desktop");
    return {
      ...engine.getBackendEnv(),
      ...sidecarWebEnv(process.env, target.kind === "server" ? target.rendererRoot : undefined, app.getPath("userData")),
      FOS_OPERATOR_SECRET: operatorSecrets.forSidecar(),
      ...(fs.existsSync(path.join(desktopDir, "index.html")) ? { FOS_DESKTOP_DIR: desktopDir } : {}),
      ...canopy.getBackendEnv(),
    };
  });

  // Register IPC handlers FIRST. shell:open-external (used by "Sign in with
  // Google" to open the system browser) and every other handler must be
  // registered regardless of whether the backend sidecar starts. Previously
  // these ran AFTER `await backendManager.start()`, so a slow/failed dev backend
  // left shell:open-external unregistered and the browser never opened.
  setupIpcHandlers();
  // W13: the desktop and Canopy windows, This Mac's terminal and files, and
  // the operator header. Their own sender checks and operator checks.
  setupW13({ apiUrl: API_URL, ownServer });
  // T (2.2): Terminals on the PTY daemon, fos:term:*, and This Mac's PTYs on
  // the same engine (D46).
  // S-I-01, S-H-04: the importer reads only through S's read guard, and the
  // one bypass list refuses loosening presets at import and save.
  setupTerminals({
    apiUrl: API_URL,
    ownServer,
    importGuard: () => createReadGuard({ home: os.homedir() }),
    isBypassFlag: () => isBypassFlag,
  });

  // Web permissions deny by default (W01-SEC-05d): only clipboard writes and
  // fullscreen, and only for the web app's own page.
  installPermissionHandlers(
    session.defaultSession,
    () => webAppOrigin(getWebTarget()),
    urlOrigin,
  );

  // The local browser view's own partition (S-E-01 to S-E-03): hardened
  // before any view exists. Its requests to every FounderOS origin and port
  // are cancelled; the list is read per request, so it follows a server
  // address saved at run time and the engine and Canopy once they start.
  installLocalBrowserPartition(() =>
    founderOSTargets(
      [
        resolveApiUrl(),
        webAppOrigin(getWebTarget()),
        desktopOrigin(),
        engineManager?.getUrl(),
        process.env.OPTIMAL_ENGINE_URL,
        canopyManager?.getStatus().url,
        developmentOAuthRelay?.url,
      ],
    ),
  );

  // Create the application menu
  createAppMenu();

  // The packaged app gets icon.icns from forge; an unpackaged run (make
  // fos-app) would show Electron's own icon in the Dock. Same path as the
  // tray icon (popup/chat-popup.ts).
  if (!app.isPackaged && process.platform === "darwin") {
    const dockIcon = path.join(__dirname, "../../resources/icons/icon.png");
    if (fs.existsSync(dockIcon)) app.dock?.setIcon(dockIcon);
  }

  // Create the main window (so the UI is up even if the backend is slow).
  // With the local server it opens on /connect's "starting" until the
  // server answers (W02-19).
  await createMainWindow({ serverStarting: sidecarEnabled(process.env, app.isPackaged) });

  if (!app.isPackaged) {
    // Non-fatal: a second dev instance (or anything else on the port) must not
    // abort the rest of initialize().
    try {
      developmentOAuthRelay = await startDevelopmentOAuthRelay(
        (params) => handleAuthCallback(params, "dev relay"),
        developmentRelayPort(),
      );
      console.log(
        `[auth] development OAuth relay listening at ${developmentOAuthRelay.url}`,
      );
    } catch (error) {
      console.warn("[auth] development OAuth relay not started:", error);
    }
  }

  // Start the bundled OptimalEngine BEFORE the local Go server, which gets
  // its URL and key (EngineManager.getBackendEnv). Packaged only, and only
  // with the local server or FOUNDEROS_BUNDLED_ENGINE=1: an external API
  // brings its own engine. Non-fatal; the reason is logged and in the status.
  if (shouldStartBundledEngine(process.env, app.isPackaged)) {
    try {
      const engineOk = await engineManager.start();
      if (engineOk && engineManager.getUrl()) {
        process.env.OPTIMAL_ENGINE_URL = engineManager.getUrl();
        console.log(`Bundled engine ready at ${engineManager.getUrl()}`);
      } else {
        console.warn(`Bundled engine not available: ${engineManager.getLastError()}`);
      }
    } catch (error) {
      console.error("Bundled engine failed to start (non-fatal):", error);
    }
  }

  // W13-33: Canopy beside the app's own local server, before that server
  // starts (it gets CANOPY_URL). Non-fatal; the reason is in its status.
  if (ownServer) {
    try {
      await canopy.start();
    } catch (error) {
      console.error("Canopy failed to start (non-fatal):", error);
    }
  }

  // Seed the user's FounderOS home folder with agent-onboarding docs + a live
  // status file, so when they open the terminal there any AI agent (Claude,
  // Codex, ...) immediately understands FounderOS, its engine, and its API.
  // Non-fatal.
  try {
    const home = await resolveFounderOSHomeDir();
    scaffoldFounderOSHome(home, {
      engineUrl:
        engineManager?.getUrl() || process.env.OPTIMAL_ENGINE_URL || "",
      apiUrl: API_URL,
      version: app.getVersion(),
      dataDir: path.join(app.getPath("userData"), "optimal-engine"),
    });
  } catch (error) {
    console.warn("FounderOS home scaffold skipped:", error);
  }

  // The FounderOS API runs as its own process (make fos-dev, or a hosted
  // server), so the app only checks it is reachable at API_URL; the web app
  // says so itself when it is not. A packaged build starts the bundled Go
  // server with FOUNDEROS_ENABLE_LOCAL_BACKEND=1; when that fails, the app
  // says why in a dialog (backend/sidecar.ts). Failures never crash the app.
  try {
    await backendManager.start();
    console.log(`FounderOS API reachable at ${API_URL}`);
    // The window opened while the local server was still starting; load
    // the web app from it now it answers (D9, W02-19).
    if (backendManager.getMode() === "sidecar") {
      if (getWebTarget().kind === "server") await loadWebApp();
      else getMainWindow()?.webContents.reload();
    }
  } catch (error) {
    console.error(`FounderOS API not reachable at ${API_URL} (app continues):`, error);
    reportLocalServerFailure(backendManager);
    const status = backendManager.getStatus();
    if (status.mode === "sidecar" && status.state === "failed") {
      await reportServerFailure(status.reason ?? String(error));
    }
  }

  // Initialize popup chat system (includes tray and global shortcuts)
  initializePopupSystem();

  // FounderOS 2.1: upstream's meeting recorder (desktopCapturer and its
  // meeting:* IPC) is no longer started; it served only window.electron
  // (W01-SEC-05a).

  // Set up auto-updater (production only)
  if (!isDev) {
    setupAutoUpdater();
  }

  // Start sync engine
  startSync();
  console.log("Sync engine started");

  // Replay a deep link that arrived during cold start (e.g. OAuth callback that
  // launched the app), plus any link passed as a launch argument on Win/Linux.
  const argvLink = process.argv.find((a) => a.startsWith("founderos://"));
  const coldLink = pendingDeepLink || argvLink;
  if (coldLink) {
    pendingDeepLink = null;
    void handleDeepLink(coldLink);
  }
}

// App lifecycle events
app.whenReady().then(initialize).catch(console.error);

// Periodically flush cookies to disk so the session survives even an abrupt
// termination (so "Remember me" actually keeps you signed in across restarts).
app.whenReady().then(() => {
  setInterval(() => {
    session.defaultSession.cookies.flushStore().catch(() => {});
  }, 30_000);
});

app.on("window-all-closed", () => {
  // On macOS, keep the app running in the background (tray)
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  // On macOS, re-create window when dock icon is clicked
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  } else {
    const mainWindow = getMainWindow();
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  }
});

// Shutdown. Electron does not wait for an async before-quit listener, so the
// first quit is held until cleanup finishes (at most SHUTDOWN_TIMEOUT), then
// quits again. Without this the bundled engine and the local server outlived
// the app as orphan processes.
const SHUTDOWN_TIMEOUT = 10_000;
let shutdownDone = false;
let shutdownStarted = false;

async function shutdown(): Promise<void> {
  console.log("FounderOS shutting down...");

  // Persist cookies (incl. session token) to disk so login survives restarts.
  try {
    await session.defaultSession.cookies.flushStore();
  } catch (e) {
    console.error("cookie flush failed", e);
  }

  if (developmentOAuthRelay) {
    await developmentOAuthRelay.close();
    developmentOAuthRelay = null;
  }

  // Stop sync engine
  stopSync();

  // End This Mac's PTYs (their windows are gone). Terminals keep running in
  // the PTY daemon (T-06); Quit Completely stops them.
  await (terminalsHandle()?.onQuit() ?? killAllTerminals());

  // Cleanup popup system (shortcuts, tray)
  cleanupPopupSystem();

  // Close SQLite database
  closeDatabase();

  // Stop the Go backend
  if (backendManager) {
    await backendManager.stop();
  }

  // Stop Canopy (W13-33)
  if (canopyManager) {
    await canopyManager.stop();
  }

  // Stop the bundled OptimalEngine
  if (engineManager) {
    await engineManager.stop();
  }
}

app.on("before-quit", (event) => {
  if (shutdownDone) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT));
  void Promise.race([shutdown(), timeout])
    .catch((error) => console.error("shutdown failed:", error))
    .finally(() => {
      shutdownDone = true;
      app.quit();
    });
});

// Handle deep links (founderos://) — macOS delivers them here.
app.on("open-url", (event, url) => {
  event.preventDefault();
  console.log("Deep link received:", url);

  // If the window isn't up yet (cold start launched by the link), buffer it and
  // replay once initialize() has created the window.
  if (!getMainWindow()) {
    pendingDeepLink = url;
    return;
  }
  void handleDeepLink(url);
});

// Register deep link protocol
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient("founderos", process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  }
} else {
  app.setAsDefaultProtocolClient("founderos");
}
