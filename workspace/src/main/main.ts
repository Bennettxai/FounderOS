/**
 * FounderOS desktop, main process: one window with three tabs (BUILD,
 * TERMINAL, APPS). Owns everything the page may not touch: terminal processes
 * (node-pty), the headless claude chat, reads from FounderOS on the mini,
 * the workspace data layer (Paradev's list, read-only git, files), and the
 * guard around the APPS webview.
 */
import { spawn as spawnChild } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { APPS_PARTITION } from '../shared/apps';
import { CH, type AppConfig, type ChatStatus, type MenuCommand } from '../shared/channels';
import type { CwdChoice } from '../shared/ipc-schemas';
import { DEFAULT_FOUNDEROS_URL, guestNavigation, isSafeExternalUrl, isTrustedRendererUrl, resolveBaseUrl } from '../shared/urls';
import { fetchOrg } from './backend';
import { contentHandler, contentTransport } from './content-os';
import { createCompanyMemory } from './company-memory';
import { createUsageReader } from './usage';
import { createParadevUsage } from './paradev-usage';
import { createHardwareReader, readSources } from './hardware/reader';
import { createMachines } from './machines/service';
import { smokeMachines } from './smoke-machines';
import { listBuildPlugins } from './build-plugins';
import { workloadRoots } from './hardware/roots';
import { ChatRunner, type SpawnChild } from './chat/runner';
import { chatProcess, smokeRecordingPath } from './chat/wiring';
import { createExec } from './exec';
import { createIpcHandlers, type Sender } from './ipc-handlers';
import { menuTemplate } from './menu';
import { cwdFor, defaultRepoPath, resolveChatCwd, resolveRepoPath } from './paths';
import { buildPtyEnv, stripRuntimeEnv } from './pty/env';
import { PtyManager } from './pty/manager';
import { createTerminalMedia } from './terminal-media';
import { candidateDirs, findBinary, parsePathProbe, pathProbeArgs } from './shell-path';
import { runSmoke, simulatedContent, smokeContent, type GuestLoad, type SmokeContext } from './smoke';
import { smokeDevices, smokeOptimalMap, smokeUsage } from './smoke-space';
import { parseSmokeDir } from './smoke-util';
import { checkWebviewAttach, lockDownWebPreferences } from './webview-guard';
import { locateTools } from './workspaces/list';
import { createWorkspaceData } from './workspaces/service';
import { MAIN_WINDOW, mainWindowOptions } from './window-options';
import { parseSavedWindow, restoreBounds, serializeWindow, type SavedWindow } from './window-state';

// ---------------------------------------------------------------- config

const SMOKE_DIR = parseSmokeDir(process.argv, process.cwd());
const SMOKE = SMOKE_DIR !== null;
const CONTENT_SMOKE = SMOKE && process.argv.includes('--content-only');
const DEV_SERVER_URL =
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== 'undefined' && MAIN_WINDOW_VITE_DEV_SERVER_URL
    ? MAIN_WINDOW_VITE_DEV_SERVER_URL
    : null;
const RENDERER_NAME = typeof MAIN_WINDOW_VITE_NAME !== 'undefined' && MAIN_WINDOW_VITE_NAME ? MAIN_WINDOW_VITE_NAME : 'main_window';
const RENDERER_FILE = path.join(__dirname, '..', 'renderer', RENDERER_NAME, 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const IS_DEV = DEV_SERVER_URL !== null || process.env.FOUNDEROS_WORKSPACE_DEVTOOLS === '1';
const IS_MAC = process.platform === 'darwin';

const HOME = os.homedir();
const BASE = resolveBaseUrl(process.env);
if (BASE.warning) console.warn(BASE.warning);

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isExecutable = (p: string) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

function userShell(): string {
  if (process.env.SHELL) return process.env.SHELL;
  try {
    const s = os.userInfo().shell;
    if (s) return s;
  } catch {
    // no passwd entry
  }
  return '/bin/zsh';
}

const SHELL = userShell();
const REPO_PATH = resolveRepoPath(process.env, HOME, isDir);
const CHAT_CWD = resolveChatCwd(process.env, REPO_PATH, HOME, isDir);

const isTrusted = (url: string) => isTrustedRendererUrl(url, { devServerUrl: DEV_SERVER_URL, rendererFile: RENDERER_FILE });

// A smoke run gets its own profile so it never touches the real one. It lives
// next to the PNGs and is wiped at the start of the next run (Chromium writes
// to it while shutting down, so it cannot be removed on the way out). Only a
// folder carrying the marker is ever deleted.
const SMOKE_PROFILE = SMOKE_DIR ? path.join(SMOKE_DIR, 'profile') : null;
if (SMOKE_PROFILE) {
  const marker = path.join(SMOKE_PROFILE, '.founderos-workspace-smoke');
  if (fs.existsSync(marker)) fs.rmSync(SMOKE_PROFILE, { recursive: true, force: true });
  fs.mkdirSync(SMOKE_PROFILE, { recursive: true });
  fs.writeFileSync(marker, '');
  app.setPath('userData', SMOKE_PROFILE);
}

let mainWindow: BrowserWindow | null = null;
let pageGeneration = 0;

function sendTo(owner: number, channel: string, ...args: unknown[]): void {
  const wc = webContents.fromId(owner);
  if (wc && !wc.isDestroyed()) wc.send(channel, ...args);
}

const signalGroup = (pid: number, sig: NodeJS.Signals) => process.kill(-pid, sig);

// ---------------------------------------------------------------- terminals

const smokeOutput = new Map<string, string>();
const terminalMedia = createTerminalMedia();

// node-pty is native. It loads on first use, so a build of it that does not
// match this Electron costs the terminals (each says why it could not start),
// not the whole app at launch.
let nodePty: typeof import('node-pty') | null = null;
function loadNodePty(): typeof import('node-pty') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  nodePty ??= require('node-pty') as typeof import('node-pty');
  return nodePty;
}

const ptys = new PtyManager({
  spawn: (file, args, opts) => loadNodePty().spawn(file, args, opts),
  signalGroup,
  onData: (owner, id, data) => {
    if (SMOKE) smokeOutput.set(id, ((smokeOutput.get(id) ?? '') + data).slice(-64_000));
    sendTo(owner, CH.ptyData, id, data);
  },
  onExit: (owner, id, info) => sendTo(owner, CH.ptyExit, id, info),
});

function terminalContextIn(cwd: string) {
  return {
    cwd,
    cwdLabel: cwd === HOME ? '~' : path.basename(cwd),
    shell: SHELL,
    env: buildPtyEnv(process.env, { shell: SHELL, cwd }),
  };
}

function terminalContext(choice: CwdChoice) {
  return terminalContextIn(cwdFor(choice, { home: HOME, repoPath: REPO_PATH }));
}

// ---------------------------------------------------------------- chat

// An app opened from Finder has a bare PATH, so ask the login shell once.
let loginPath: string | null = null;
let loginPathProbe: Promise<string | null> | null = null;

function probeLoginPath(): Promise<string | null> {
  loginPathProbe ??= new Promise<string | null>((resolve) => {
    let out = '';
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      loginPath = value;
      resolve(value);
    };
    const child = spawnChild(SHELL, pathProbeArgs(), {
      cwd: HOME,
      env: stripRuntimeEnv(process.env),
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // gone
      }
      finish(parsePathProbe(out));
    }, 5000);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      out = (out + chunk).slice(-200_000);
    });
    child.on('error', () => finish(null));
    child.on('close', () => finish(parsePathProbe(out)));
  });
  return loginPathProbe;
}

async function locateClaude(): Promise<{ path: string | null; searched: string[] }> {
  const pathValue = await probeLoginPath();
  const searched = candidateDirs(pathValue ?? process.env.PATH ?? '', HOME);
  return { path: findBinary('claude', searched, isExecutable), searched };
}

const spawnChat: SpawnChild = (file, args, opts) =>
  spawnChild(file, args, { cwd: opts.cwd, env: opts.env, stdio: 'pipe', detached: true });

// A smoke run never starts claude: its chat plays back a recorded run instead
// (a real one, captured with partial messages and scrubbed), read from the
// source tree the smoke run is started in; the packaged app carries no test
// data, so its smoke run names the file (smokeRecordingPath). chatProcess keeps
// the real spawn, PATH lookup and signals out of reach in that mode.
const SMOKE_CHAT_RECORDING = smokeRecordingPath(app.getAppPath(), process.env);

const chatOn = chatProcess({
  smoke: SMOKE,
  real: { spawn: spawnChat, locate: locateClaude, signalGroup },
  recording: () => fs.readFileSync(SMOKE_CHAT_RECORDING, 'utf8'),
});

const chat = new ChatRunner({
  spawn: chatOn.spawn,
  resolveClaude: async () => (await chatOn.locate()).path,
  env: () => ({ ...stripRuntimeEnv(process.env), ...(loginPath ? { PATH: loginPath } : {}) }),
  emit: (owner, runId, event) => sendTo(owner, CH.chatEvent, runId, event),
  signalGroup: chatOn.signalGroup,
});

// ---------------------------------------------------------------- workspaces

// Paradev's workspace list, read-only git and the file tree, all behind the
// known-roots rule (src/main/workspaces/service.ts). git and the Paradev CLI
// are found on the login shell's PATH, like claude. A smoke run does not ask
// the login shell (it starts nothing interactive): it uses the PATH it has,
// plus the usual install places.
const workspaceData = createWorkspaceData({
  exec: createExec(),
  home: HOME,
  repoPath: REPO_PATH ?? defaultRepoPath(HOME),
  tools: async () =>
    locateTools({
      pathValue: SMOKE ? null : await probeLoginPath(),
      baseEnv: stripRuntimeEnv(process.env),
      home: HOME,
      isExecutable,
    }),
  isDir,
  reveal: (folder) => shell.showItemInFolder(folder),
  openUrl: (url) => shell.openExternal(url),
});

// ---------------------------------------------------------------- IPC

function appConfig(): AppConfig {
  return {
    baseUrl: BASE.url,
    baseUrlSource: BASE.source,
    baseUrlWarning: BASE.warning,
    home: HOME,
    repoPath: REPO_PATH,
    chatCwd: CHAT_CWD,
    platform: process.platform,
    smoke: SMOKE,
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
  };
}

function registerIpc(): void {
  const memory = createCompanyMemory({ home: HOME, repo: REPO_PATH ?? defaultRepoPath(HOME), baseUrl: BASE.url,
    fetcher: (url, init) => net.fetch(url, init), show: file => shell.showItemInFolder(file) });
  const paradevUsage = createParadevUsage(HOME, createExec());
  const hardware = createHardwareReader({
    home: HOME, exec: createExec(),
    roots: workloadRoots({
      list: async () => {
        if (SMOKE) return [];
        const data = await workspaceData.list();
        return data.ok ? data.projects.flatMap(p => p.workspaces) : [];
      },
      sessions: SMOKE ? async () => [] : paradevUsage.sessions,
      terminals: () => ptys.list(),
    }),
  });
  const handlers = createIpcHandlers({
    isTrusted,
    smoke: SMOKE,
    config: appConfig,
    org: () => fetchOrg((url, init) => net.fetch(url, init), BASE.url),
    optimalMap: SMOKE ? smokeOptimalMap : memory.read,
    revealMemory: memory.reveal,
    usage: createUsageReader({
      base: BASE.url,
      fetcher: SMOKE ? smokeUsage : (url, init) => net.fetch(url, { ...init, redirect: 'error' }),
      local: SMOKE ? undefined : { home: HOME, pathValue: probeLoginPath, isExecutable, exec: createExec() },
      paradevQuota: SMOKE ? undefined : paradevUsage.quota,
    }),
    usageHistory: paradevUsage.history,
    hardware: hardware.sample,
    hardwareSources: () => readSources(HOME, BASE.url),
    buildPlugins: SMOKE ? async () => ({ plugins: [
      { id: 'frontend-design@claude-plugins-official', name: 'frontend-design', agent: 'claude', installed: true, enabled: true, description: 'Design interfaces.' },
      { id: 'documents@openai', name: 'documents', agent: 'codex', installed: false, description: 'Read and create documents.' },
    ], unavailable: [] }) : listBuildPlugins,
    machines: SMOKE ? smokeMachines() : createMachines({
      exec: createExec(), home: HOME, pathValue: probeLoginPath, isExecutable, open: url => shell.openExternal(url),
      miniHost: async () => (await readSources(HOME, DEFAULT_FOUNDEROS_URL)).suggested,
      miniLink: path.join(app.getPath('userData'), 'mac-mini-vms'),
      idle: { file: path.join(app.getPath('userData'), 'miosa-idle-account'), hasConsole: key => ptys.hasConsole(key) },
    }),
    pty: ptys,
    saveMedia: terminalMedia.save,
    terminalContext,
    terminalContextIn,
    workspaces: SMOKE ? { ...workspaceData, ...smokeDevices } : workspaceData,
    chatCwd: (choice) => (choice === 'repo' ? CHAT_CWD : HOME),
    chat: {
      status: async (owner): Promise<ChatStatus> => {
        const found = await chatOn.locate();
        return {
          claudePath: found.path,
          searched: found.searched,
          cwds: { repo: CHAT_CWD, home: HOME },
          busy: chat.busy(owner),
        };
      },
      start: (owner, req) => chat.start(owner, req),
      cancel: (owner, runId) => chat.cancel(owner, runId),
    },
    openExternal: (url) => shell.openExternal(url),
  });

  const senderOf = (e: IpcMainEvent | IpcMainInvokeEvent): Sender => {
    const frame = e.senderFrame;
    const generation = pageGeneration;
    const wc = e.sender;
    return {
      owner: wc.id, url: frame?.url ?? '', topLevel: !!frame && frame.parent === null,
      current: () => !wc.isDestroyed() && generation === pageGeneration,
    };
  };
  for (const [channel, handle] of Object.entries(handlers.invoke)) {
    ipcMain.handle(channel, (e, payload: unknown) => handle(senderOf(e), payload));
  }
  for (const [channel, handle] of Object.entries(handlers.send)) {
    ipcMain.on(channel, (e, payload: unknown) => handle(senderOf(e), payload));
  }
}

// ---------------------------------------------------------------- embedded FounderOS pages (APPS, and page cards on the Space)

const guestLoads = new Map<number, GuestLoad>();
let lastGuest: WebContents | null = null;

/** Keep an embedded FounderOS page on FounderOS; everything else opens in the browser. */
function guardGuest(guest: WebContents): void {
  lastGuest = guest;
  guest.setWindowOpenHandler(({ url }) => {
    const where = guestNavigation(url, BASE.url);
    if (where === 'allow') void guest.loadURL(url);
    else if (where === 'external') void shell.openExternal(url);
    return { action: 'deny' };
  });
  const keepInside = (e: { preventDefault(): void }, url: string) => {
    const where = guestNavigation(url, BASE.url);
    if (where === 'allow') return;
    e.preventDefault();
    if (where === 'external') void shell.openExternal(url);
  };
  guest.on('will-navigate', (e) => keepInside(e, e.url));
  guest.on('will-redirect', (e) => {
    if (e.isMainFrame) keepInside(e, e.url);
  });
  // loadURL calls skip will-navigate; stop any that leave FounderOS anyway.
  guest.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument && guestNavigation(e.url, BASE.url) !== 'allow') guest.stop();
  });
  guest.on('did-navigate', (_e, url, code) => guestLoads.set(guest.id, { url, code, error: null }));
  guest.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) {
      guestLoads.set(guest.id, { url: validatedURL, code: null, error: `${errorDescription} (${errorCode})` });
    }
  });
  // Page cards on the Space come and go: forget a guest once its card is closed.
  const guestId = guest.id;
  guest.once('destroyed', () => {
    guestLoads.delete(guestId);
    if (lastGuest === guest) lastGuest = null;
  });
}

function hardenSessions(): void {
  const allow = new Set(['clipboard-sanitized-write', 'fullscreen']);
  session.fromPartition(APPS_PARTITION).setPermissionRequestHandler((_wc, permission, cb) => cb(allow.has(permission)));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
}

// ---------------------------------------------------------------- window

// The window reopens where it was left. A smoke run always uses the default
// size (its screenshots should not depend on the last session) and saves nothing.
const windowStateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadSavedWindow(): SavedWindow | null {
  if (SMOKE) return null;
  try {
    return parseSavedWindow(fs.readFileSync(windowStateFile(), 'utf8'));
  } catch {
    return null; // first launch
  }
}

function saveWindow(win: BrowserWindow): void {
  if (SMOKE || win.isDestroyed()) return;
  try {
    fs.writeFileSync(windowStateFile(), serializeWindow({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    // only the remembered place is lost
  }
}

function createWindow(): BrowserWindow {
  const saved = loadSavedWindow();
  const bounds = restoreBounds(
    saved,
    screen.getAllDisplays().map((d) => d.workArea),
    { width: MAIN_WINDOW.minWidth, height: MAIN_WINDOW.minHeight },
  );
  const win = new BrowserWindow(mainWindowOptions({ platform: process.platform, preload: PRELOAD, smoke: SMOKE, bounds }));
  if (bounds && saved?.maximized) win.maximize();
  win.on('resized', () => saveWindow(win));
  win.on('moved', () => saveWindow(win));
  win.on('close', () => saveWindow(win));
  const wc = win.webContents;

  // The app page itself never navigates or opens windows.
  wc.on('will-navigate', (e) => {
    if (isTrusted(e.url)) return;
    e.preventDefault();
    if (isSafeExternalUrl(e.url)) void shell.openExternal(e.url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  wc.on('will-attach-webview', (e, prefs, params) => {
    lockDownWebPreferences(prefs as unknown as Record<string, unknown>);
    const check = checkWebviewAttach(params, BASE.url);
    if (!check.ok) {
      console.warn(`blocked a webview: ${check.reason}`);
      e.preventDefault();
    }
  });
  wc.on('did-attach-webview', (_e, guest) => guardGuest(guest));

  // A crashed or reloaded page has lost its terminals and chat; end them.
  const endPageSessions = () => {
    pageGeneration++;
    ptys.killOwner(wc.id);
    chat.cancelAll();
  };
  wc.on('render-process-gone', endPageSessions);
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) endPageSessions();
  });

  // A smoke run reports what the page complained about (CSP, React, IPC).
  if (SMOKE) {
    wc.on('console-message', (e) => {
      if (e.level === 'warning' || e.level === 'error') {
        console.log(`smoke: renderer ${e.level}: ${e.message} (${e.sourceId}:${e.lineNumber})`);
      }
    });
  }

  win.once('ready-to-show', () => {
    if (SMOKE) win.showInactive();
    else win.show();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const hash = process.argv.includes('--live-machines') ? 'live-machines'
    : process.argv.includes('--agent-memory') ? 'agent-memory' : '';
  if (DEV_SERVER_URL) void win.loadURL(DEV_SERVER_URL + (hash ? '#' + hash : ''));
  else void win.loadFile(RENDERER_FILE, {hash});
  return win;
}

function sendMenu(cmd: MenuCommand): void {
  mainWindow?.webContents.send(CH.menu, cmd);
}

// ---------------------------------------------------------------- lifecycle

let cleanedUp = false;

async function cleanup(): Promise<void> {
  chat.cancelAll();
  await ptys.killAll();
  await terminalMedia.cleanup().catch(() => console.warn('Could not remove temporary terminal media.'));
  cleanedUp = true;
}

async function smoke(win: BrowserWindow): Promise<void> {
  const watchdog = setTimeout(() => {
    console.error('smoke: gave up after 180 s');
    app.exit(2);
  }, 180_000);
  let ok = false;
  try {
    const context: SmokeContext = {
      win,
      dir: SMOKE_DIR!,
      baseUrl: BASE.url,
      versions: appConfig().versions,
      send: sendMenu,
      ptyOutput: (id) => smokeOutput.get(id) ?? '',
      guest: () => lastGuest,
      guestLoad: (id) => guestLoads.get(id) ?? null,
      log: (line) => console.log(line),
    };
    if (CONTENT_SMOKE) {
      await smokeContent(context);
      ok = true;
      console.log('smoke: PASS local Content OS');
    } else {
      const summary = await runSmoke(context);
      ok = summary.ok;
      console.log(`smoke: ${ok ? 'PASS' : 'FAIL'} in ${summary.durationMs} ms, summary in ${path.join(SMOKE_DIR!, 'summary.json')}`);
    }
  } catch (err) {
    console.error(`smoke: crashed: ${err instanceof Error ? err.stack : String(err)}`);
  }
  clearTimeout(watchdog);
  await cleanup();
  app.exit(ok ? 0 : 1);
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'founderos-content',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const gotLock = SMOKE || app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    if (SMOKE && IS_MAC) app.setActivationPolicy('accessory');
    if (IS_MAC && !SMOKE) {
      const dir = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'assets');
      const icon = nativeImage.createFromPath(path.join(dir, 'icon.png'));
      if (!icon.isEmpty()) app.dock?.setIcon(icon);
    }
    hardenSessions();
    const apps = session.fromPartition(APPS_PARTITION);
    if (!SMOKE || CONTENT_SMOKE) {
      const send = contentTransport(apps);
      const folder = path.join(CONTENT_SMOKE ? SMOKE_DIR! : app.getPath('userData'), 'content-os');
      apps.protocol.handle('founderos-content', contentHandler(folder, CONTENT_SMOKE ? await simulatedContent(send) : send));
    }
    registerIpc();
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(menuTemplate({ isMac: IS_MAC, isDev: IS_DEV, appName: app.name, send: sendMenu })),
    );
    mainWindow = createWindow();
    if (SMOKE) void smoke(mainWindow);
  });

  // One window; closing it ends its terminals, so quit with it.
  app.on('window-all-closed', () => app.quit());

  app.on('activate', () => {
    if (app.isReady() && !mainWindow) mainWindow = createWindow();
  });

  app.on('before-quit', (e) => {
    if (cleanedUp) return;
    e.preventDefault();
    void cleanup().finally(() => app.quit());
  });
}
