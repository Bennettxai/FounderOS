import { contextBridge, ipcRenderer } from "electron";
import { apiUrlFromArgv } from "../main/api-url";
import { FOS_INVOKE_CHANNELS } from "../main/ipc/registry";
import type { FosLocalFs, FosLocalPty, FosTerm } from "./fos-types";

// The main window's preload (and the Quick Chat popup's). It runs sandboxed
// (webPreferences.sandbox, W01-SEC-05b), so it may use only contextBridge and
// ipcRenderer, and every module it imports is bundled into this one file.
//
// FounderOS 2.1 (W01-SEC-05a, CR3): upstream's `window.electron` bridge is
// gone. It handed any script in the page raw SQL, a shell with any binary and
// environment, openExternal and openPath with no checks, and more; the web app
// called none of it. The page gets `window.fos` only, and every channel it can
// reach is listed in ipc/registry.ts, where main checks the sender
// (ipc/sender.ts, W01-SEC-05e).

// window.fos.worker: install the FounderOS watcher on this Mac (M06 6.4 step 2,
// M06-U05). Exposed on macOS only, so the Add a Mac dialog shows its This Mac
// tab only where it can work. The token goes to the main process, which
// writes it to worker.json (0600); no method ever returns it, except
// registerLocal, once, for the dialog to show once.
export interface FosWorkerBridge {
  installLocal: (a: { token: string; apiUrl: string }) => Promise<{ installed: true; label: string; tokenHint: string }>;
  registerLocal: (a: { name: string; workspaceId: string; canGrade?: boolean }) => Promise<{
    installed: true;
    computerId: string;
    token: string;
    tokenHint: string;
    studioProfile: "created" | "exists" | "needs_admin";
  }>;
  status: () => Promise<{
    supported: boolean;
    installed: boolean;
    loaded: boolean;
    running: boolean;
    pid: number | null;
    apiUrl: string | null;
    tokenHint: string | null;
    watcherPresent: boolean;
    lastLog: string | null;
  }>;
  uninstall: () => Promise<{ removed: string[] }>;
}

// Only channels in the registry can be invoked from here.
function invoke(channel: (typeof FOS_INVOKE_CHANNELS)[number], ...args: unknown[]): Promise<never> {
  return ipcRenderer.invoke(channel, ...args) as Promise<never>;
}

// window.fos: FounderOS's own bridge. apiUrl is the shell's runtime
// FOUNDEROS_API_URL (web/src/api/config.ts uses it before its build value);
// worker is "This Mac" (M06-U05), macOS only.
let worker: FosWorkerBridge | undefined;
if (process.platform === "darwin") {
  worker = {
    installLocal: (a) => invoke("worker:install-local", { token: a?.token, apiUrl: a?.apiUrl }),
    registerLocal: (a) =>
      invoke("worker:register-local", { name: a?.name, workspaceId: a?.workspaceId, canGrade: a?.canGrade === true }),
    status: () => invoke("worker:status"),
    uninstall: () => invoke("worker:uninstall"),
  };
}

// The input watchdog (W02-24, main/input-watchdog.ts): count the input
// events the page receives, and answer main's probe with the count. Main
// sends its probe over IPC, which doesn't share the input pipe it checks.
let inputSeen = 0;
// desktop's tsconfig has no DOM lib; the preload runs in the page.
const page = globalThis as unknown as {
  addEventListener(type: string, listener: () => void, options: { capture: boolean; passive: boolean }): void;
};
for (const type of ["mousemove", "pointerdown", "keydown"]) {
  page.addEventListener(type, () => void inputSeen++, { capture: true, passive: true });
}
ipcRenderer.on("watchdog:probe", (_event, nonce: unknown) => {
  if (typeof nonce === "number") ipcRenderer.send("watchdog:ack", { nonce, count: inputSeen });
});

// window.fos.server (W02-19, W15-08): the "can't reach your server" page.
// retry: main reruns the D9 check and loads the web app from the server when
// it passes; otherwise the page gets the new reason and error. get: the
// address in force and where it came from. test: main checks an address
// (/health, then the web app). set: main saves it (<userData>/server.json,
// 0600; https, or http on this Mac only) and opens the window on it, unless
// FOUNDEROS_API_URL is set. Only strings cross; main validates them.
export type FosServerRetry =
  | { ok: true }
  | { ok: false; reason: "unreachable" | "no_web" | "starting"; error: string; server: string };

// window.fos.openDesktop, openCanopy and local (W13, spec §6). Main checks
// the sender and local operator mode on every local call; there is no shell
// or env parameter to pass. Event listeners hand the page plain data only,
// never the IPC event.
type PtyData = { id: string; data: string };
type PtyExit = { id: string; exitCode: number };
const ptyDataListeners = new Set<(e: PtyData) => void>();
const ptyExitListeners = new Set<(e: PtyExit) => void>();
ipcRenderer.on("fos:local-pty:data", (_event, p: PtyData) => {
  if (!p || typeof p.id !== "string" || typeof p.data !== "string") return;
  for (const cb of ptyDataListeners) cb({ id: p.id, data: p.data });
});
ipcRenderer.on("fos:local-pty:exit", (_event, p: PtyExit) => {
  if (!p || typeof p.id !== "string") return;
  for (const cb of ptyExitListeners) cb({ id: p.id, exitCode: Number(p.exitCode) });
});
// The workspace this window is in (the web app's own key): main sends it with
// the operator check, so a demo workspace never opens a PTY or a local file
// (W12-29).
const windowWorkspace = (): string | null => {
  try {
    const store = (globalThis as unknown as { localStorage?: { getItem(key: string): string | null } }).localStorage;
    return store?.getItem("fos-workspace-id") ?? null;
  } catch {
    return null;
  }
};
const localPty: FosLocalPty = {
  available: () => invoke("fos:local-pty:available", { workspace: windowWorkspace() }),
  create: (o) => invoke("fos:local-pty:create", { cols: o?.cols, rows: o?.rows, cwd: o?.cwd, workspace: windowWorkspace() }),
  input: (id, data) => invoke("fos:local-pty:input", { id, data }),
  resize: (id, cols, rows) => invoke("fos:local-pty:resize", { id, cols, rows }),
  kill: (id) => invoke("fos:local-pty:kill", { id }),
  onData: (cb) => {
    ptyDataListeners.add(cb);
    return () => void ptyDataListeners.delete(cb);
  },
  onExit: (cb) => {
    ptyExitListeners.add(cb);
    return () => void ptyExitListeners.delete(cb);
  },
};
const localFs: FosLocalFs = {
  root: () => invoke("fos:local-fs:root", { workspace: windowWorkspace() }),
  list: (path) => invoke("fos:local-fs:list", { path, workspace: windowWorkspace() }),
  read: (path) => invoke("fos:local-fs:read", { path, workspace: windowWorkspace() }),
  write: (path, text, etag) => invoke("fos:local-fs:write", { path, text, etag, workspace: windowWorkspace() }),
};

// window.fos.browserLocal (S-E-01): the local browser view's own data.
// clearData wipes its cookies, storage and cache, never the app's session.
const browserLocal = {
  clearData: (): Promise<{ ok: true }> => invoke("fos:browser-local:clear-data", { workspace: windowWorkspace() }),
};

// window.fos.browserView (C-52): a browser_local canvas window's native view.
// The page sends its canvas window id, the URL and the frame's content rect;
// main decides whether it is live (focused, zoom 1, not dragging) and keeps
// one live at a time. Operator only, checked in main on every call.
type ViewRect = { x: number; y: number; w: number; h: number };
const browserView = {
  open: (windowId: string, url: string): Promise<{ ok: boolean; reason?: string }> => invoke("fos:browser-view:open", { windowId, url, workspace: windowWorkspace() }),
  bounds: (windowId: string, s: { rect: ViewRect | null; zoom: number; focused: boolean; dragging: boolean }): Promise<{ live: boolean }> =>
    invoke("fos:browser-view:bounds", { windowId, ...s, workspace: windowWorkspace() }),
  hide: (windowId: string): Promise<{ live: false }> => invoke("fos:browser-view:hide", { windowId, workspace: windowWorkspace() }),
  capture: (windowId: string): Promise<{ url: string; w: number; h: number } | null> => invoke("fos:browser-view:capture", { windowId, workspace: windowWorkspace() }),
  close: (windowId: string): Promise<{ ok: true }> => invoke("fos:browser-view:close", { windowId, workspace: windowWorkspace() }),
};

// window.fos.term (T-13): Terminals on the PTY daemon. Main checks the
// sender and local operator mode on every call; listeners hand the page
// plain data only.
type Listeners<T> = Set<(e: T) => void>;
function subscribeTo<T>(set: Listeners<T>): (cb: (e: T) => void) => () => void {
  return (cb) => {
    set.add(cb);
    return () => void set.delete(cb);
  };
}
const isObj = (p: unknown): p is Record<string, unknown> => !!p && typeof p === "object";
type TermOutput = { id: string; seq: number; data: string };
type TermExit = { id: string; code: number | null; reason: "exit" | "daemon_stopped" | "killed" };
type TermStatusEvent = { id: string; status: "idle" | "working" | "needs_attention" | "finished" | "exited"; at: number };
type TermNotice = { id: string; notice: string };
const termOutputL: Listeners<TermOutput> = new Set();
const termExitL: Listeners<TermExit> = new Set();
const termStatusL: Listeners<TermStatusEvent> = new Set();
const termNoticeL: Listeners<TermNotice> = new Set();
const termPortsL: Listeners<never[]> = new Set();
ipcRenderer.on("fos:term:output", (_event, p: unknown) => {
  if (!isObj(p) || typeof p.id !== "string" || typeof p.data !== "string") return;
  for (const cb of termOutputL) cb({ id: p.id, seq: Number(p.seq), data: p.data });
});
ipcRenderer.on("fos:term:exit", (_event, p: unknown) => {
  if (!isObj(p) || typeof p.id !== "string") return;
  for (const cb of termExitL) cb({ id: p.id, code: typeof p.code === "number" ? p.code : null, reason: p.reason as TermExit["reason"] });
});
ipcRenderer.on("fos:term:status", (_event, p: unknown) => {
  if (!isObj(p) || typeof p.id !== "string" || typeof p.status !== "string") return;
  for (const cb of termStatusL) cb({ id: p.id, status: p.status as TermStatusEvent["status"], at: Number(p.at) });
});
ipcRenderer.on("fos:term:notice", (_event, p: unknown) => {
  if (!isObj(p) || typeof p.id !== "string" || typeof p.notice !== "string") return;
  for (const cb of termNoticeL) cb({ id: p.id, notice: p.notice });
});
ipcRenderer.on("fos:term:ports", (_event, p: unknown) => {
  if (!Array.isArray(p)) return;
  for (const cb of termPortsL) cb(p as never[]);
});
const ws = () => ({ workspace: windowWorkspace() });
const term: FosTerm = {
  available: () => invoke("fos:term:available", ws()),
  open: (o) => invoke("fos:term:open", { workspaceId: o?.workspaceId, cwd: o?.cwd, cols: o?.cols, rows: o?.rows, ...ws() }),
  attach: (id) => invoke("fos:term:attach", { id, ...ws() }),
  detach: (id) => invoke("fos:term:detach", { id, ...ws() }),
  input: (id, data) => invoke("fos:term:input", { id, data, ...ws() }),
  resize: (id, cols, rows) => invoke("fos:term:resize", { id, cols, rows, ...ws() }),
  focus: (id) => invoke("fos:term:focus", { id, ...ws() }),
  kill: (id) => invoke("fos:term:kill", { id, ...ws() }),
  list: () => invoke("fos:term:list", ws()),
  presets: () => invoke("fos:term:presets", ws()),
  launch: (o) =>
    invoke("fos:term:launch", { workspaceId: o?.workspaceId, presetId: o?.presetId, prompt: o?.prompt, cwd: o?.cwd, cols: o?.cols, rows: o?.rows, confirmBinary: o?.confirmBinary, ...ws() }),
  resume: (id) => invoke("fos:term:resume", { id, ...ws() }),
  fork: (id) => invoke("fos:term:fork", { id, ...ws() }),
  ports: {
    list: (workspaceId) => invoke("fos:term:ports-list", { workspaceId, ...ws() }),
    visible: (visible) => invoke("fos:term:ports-visible", { visible: visible === true, ...ws() }),
    kill: (pid) => invoke("fos:term:ports-kill", { pid, ...ws() }),
  },
  quitCompletely: () => invoke("fos:term:quit-completely", ws()),
  // T-24, T-25, T-27: projects, worktrees and scripts (main does the disk side).
  projects: {
    add: (o) => invoke("fos:projects:add", { path: o?.path, name: o?.name, ...ws() }),
  },
  worktrees: {
    create: (o) => invoke("fos:worktrees:create", { projectId: o?.projectId, kind: o?.kind, title: o?.title, base: o?.base, ...ws() }),
    archive: (id) => invoke("fos:worktrees:archive", { workspaceId: id, ...ws() }),
    restore: (id) => invoke("fos:worktrees:restore", { workspaceId: id, ...ws() }),
    remove: (id, confirmed) => invoke("fos:worktrees:remove", { workspaceId: id, confirmed: confirmed === true, ...ws() }),
    pending: (id) => invoke("fos:worktrees:pending", { workspaceId: id, ...ws() }),
    pull: (o) => invoke("fos:worktrees:pull", { projectId: o?.projectId, branch: o?.branch, into: o?.into, ...ws() }),
  },
  scripts: {
    preview: (projectId) => invoke("fos:scripts:preview", { projectId, ...ws() }),
    approve: (projectId, sha256) => invoke("fos:scripts:approve", { projectId, sha256, ...ws() }),
    run: (workspaceId, phase) => invoke("fos:scripts:run", { workspaceId, phase, ...ws() }),
  },
  // Q-T-8: register this Mac for Terminals (main keeps the id).
  registerMachine: () => invoke("fos:machine:ensure", ws()),
  // T-41: the import's preview and commit (row ids only; main keeps the records).
  import: {
    preview: () => invoke("fos:import:preview", ws()),
    commit: (rowIds) => invoke("fos:import:commit", { rowIds: Array.isArray(rowIds) ? rowIds.filter((x) => typeof x === "string") : [], ...ws() }),
  },
  onOutput: subscribeTo(termOutputL),
  onExit: subscribeTo(termExitL),
  onStatus: subscribeTo(termStatusL),
  onNotice: subscribeTo(termNoticeL),
  onPorts: subscribeTo(termPortsL),
};

contextBridge.exposeInMainWorld("fos", {
  apiUrl: apiUrlFromArgv(process.argv),
  // W02-06: index.html's pre-paint script sets <html data-shell="desktop-<platform>">.
  platform: process.platform,
  // W02-18: the page sends its ground's --g-bg; main accepts only #rrggbb.
  setWindowBackground: (colour: string) => invoke("shell:set-window-background", colour),
  server: {
    retry: (): Promise<FosServerRetry> => invoke("shell:server-retry"),
    get: () => invoke("shell:server-get"),
    set: (url: string) => invoke("shell:server-set", typeof url === "string" ? url : ""),
    test: (url: string) => invoke("shell:server-test", typeof url === "string" ? url : ""),
  },
  ...(worker ? { worker } : {}),
  openDesktop: (module?: string, app?: string): Promise<void> => invoke("fos:open-desktop", { module, app }),
  openCanopy: (workspaceId: string): Promise<void> => invoke("fos:open-canopy", { workspaceId }),
  local: { pty: localPty, fs: localFs },
  browserLocal,
  browserView,
  term,
});
